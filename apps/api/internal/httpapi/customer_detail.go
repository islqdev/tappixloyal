package httpapi

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

type customerUpdateInput struct {
	FirstName string `json:"firstName"`
	LastName  string `json:"lastName"`
	Phone     string `json:"phone"`
	Email     string `json:"email"`
	Birthday  string `json:"birthday"`
	Level     string `json:"level"`
}
type bonusInput struct {
	Operation      string `json:"operation"`
	Amount         int    `json:"amount"`
	Description    string `json:"description"`
	BranchID       string `json:"branchId"`
	IdempotencyKey string `json:"idempotencyKey"`
}

func (a *api) updateCustomer(w http.ResponseWriter, r *http.Request) {
	var in customerUpdateInput
	if !decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.FirstName) == "" || len(strings.TrimSpace(in.Phone)) < 7 {
		fail(w, 422, "VALIDATION_ERROR", "Имя и телефон обязательны")
		return
	}
	if in.Email != "" && (!strings.Contains(in.Email, "@") || strings.ContainsAny(in.Email, "\r\n")) {
		fail(w, 422, "VALIDATION_ERROR", "Укажите корректный Email")
		return
	}
	var birthday any
	if in.Birthday != "" {
		parsed, err := time.Parse("2006-01-02", in.Birthday)
		if err != nil {
			fail(w, 422, "VALIDATION_ERROR", "Некорректная дата рождения")
			return
		}
		birthday = parsed
	}
	if in.Level == "" {
		in.Level = "basic"
	}
	tag, err := a.db.Exec(r.Context(), `UPDATE customers SET first_name=$3,last_name=$4,phone=$5,email=nullif($6,''),birthday=$7,level=$8,updated_at=now() WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL`, companyID(r), r.PathValue("id"), strings.TrimSpace(in.FirstName), strings.TrimSpace(in.LastName), strings.TrimSpace(in.Phone), strings.TrimSpace(in.Email), birthday, in.Level)
	if err != nil {
		if strings.Contains(err.Error(), "customers_company_phone_unique") {
			fail(w, 409, "PHONE_EXISTS", "Этот телефон уже используется")
			return
		}
		fail(w, 500, "DATABASE_ERROR", "Не удалось обновить клиента")
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, 404, "CUSTOMER_NOT_FOUND", "Клиент не найден")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"updated": true}})
}
func (a *api) deleteCustomer(w http.ResponseWriter, r *http.Request) {
	tag, err := a.db.Exec(r.Context(), `UPDATE customers SET deleted_at=now(),updated_at=now() WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL`, companyID(r), r.PathValue("id"))
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось архивировать клиента")
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, 404, "CUSTOMER_NOT_FOUND", "Клиент не найден")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"archived": true}})
}
func (a *api) customerAdminHistory(w http.ResponseWriter, r *http.Request) {
	tenant := companyID(r)
	customerID := r.PathValue("id")
	bonusRows, err := a.db.Query(r.Context(), `SELECT id,operation,amount,balance_after,description,created_at FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2 ORDER BY created_at DESC LIMIT 100`, tenant, customerID)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить историю")
		return
	}
	bonuses := []map[string]any{}
	for bonusRows.Next() {
		var id, operation, description string
		var amount, balance int
		var created time.Time
		if err := bonusRows.Scan(&id, &operation, &amount, &balance, &description, &created); err != nil {
			bonusRows.Close()
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить историю")
			return
		}
		bonuses = append(bonuses, map[string]any{"id": id, "operation": operation, "amount": amount, "balanceAfter": balance, "description": description, "createdAt": created})
	}
	bonusRows.Close()
	if bonusRows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить историю")
		return
	}
	visitRows, err := a.db.Query(r.Context(), `SELECT v.id,v.points_added,v.comment,v.created_at,b.name,coalesce(u.first_name,'System') FROM visits v JOIN branches b ON b.id=v.branch_id LEFT JOIN users u ON u.id=v.employee_id WHERE v.company_id=$1 AND v.customer_id=$2 ORDER BY v.created_at DESC LIMIT 100`, tenant, customerID)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
		return
	}
	defer visitRows.Close()
	visits := []map[string]any{}
	for visitRows.Next() {
		var id, comment, branch, employee string
		var points int
		var created time.Time
		if err := visitRows.Scan(&id, &points, &comment, &created, &branch, &employee); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
			return
		}
		visits = append(visits, map[string]any{"id": id, "pointsAdded": points, "comment": comment, "createdAt": created, "branch": branch, "employee": employee})
	}
	if visitRows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"bonuses": bonuses, "visits": visits}})
}
func (a *api) customerBonus(w http.ResponseWriter, r *http.Request) {
	var in bonusInput
	if !decode(w, r, &in) {
		return
	}
	if (in.Operation != "credit" && in.Operation != "debit") || in.Amount <= 0 {
		fail(w, 422, "VALIDATION_ERROR", "Укажите операцию и положительную сумму")
		return
	}
	if !validateSensitiveReason(w, &in.Description) {
		return
	}
	tenant := companyID(r)
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	if requiresManagerApproval(claims.Role, in.Operation, in.Amount) {
		a.requestBonusApproval(w, r, in)
		return
	}
	idempotency := strings.TrimSpace(in.IdempotencyKey)
	if idempotency != "" {
		// Namespace manual operations and fit arbitrary client keys in the ledger column.
		idempotency = fmt.Sprintf("manual-bonus:%x", sha256.Sum256([]byte(idempotency)))
	}
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось начать операцию")
		return
	}
	defer tx.Rollback(r.Context())
	eventBranch, branchErr := resolveEventBranch(r, tx, tenant, strings.TrimSpace(in.BranchID))
	if branchErr != nil {
		fail(w, 404, "BRANCH_NOT_FOUND", "Активный филиал не найден или недоступен сотруднику")
		return
	}
	var balance int
	err = tx.QueryRow(r.Context(), `SELECT total_points FROM customers WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, tenant, r.PathValue("id")).Scan(&balance)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "CUSTOMER_NOT_FOUND", "Клиент не найден")
		return
	}
	if err != nil {
		fail(w, 500, "BONUS_FAILED", "Не удалось загрузить баланс клиента")
		return
	}
	if idempotency != "" {
		var previousBalance, previousAmount int
		var matches bool
		err = tx.QueryRow(r.Context(), `SELECT l.balance_after,l.amount,
			l.customer_id=$3 AND l.created_by=$4 AND l.operation=$5 AND l.amount=$6 AND l.description=$7
			AND EXISTS(SELECT 1 FROM customer_events e WHERE e.company_id=l.company_id AND e.idempotency_key='bonus:'||l.id::text AND e.branch_id IS NOT DISTINCT FROM nullif($8,'')::uuid)
			FROM bonus_ledger l WHERE l.company_id=$1 AND l.idempotency_key=$2`, tenant, idempotency, r.PathValue("id"), claims.Subject, in.Operation, in.Amount, in.Description, eventBranch).Scan(&previousBalance, &previousAmount, &matches)
		if err == nil {
			if !matches {
				fail(w, 409, "IDEMPOTENCY_CONFLICT", "Ключ операции уже использован с другими параметрами")
				return
			}
			write(w, 201, envelope{Success: true, Data: map[string]any{"balance": previousBalance, "amount": previousAmount, "idempotentReplay": true}})
			return
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			fail(w, 500, "BONUS_FAILED", "Не удалось проверить предыдущую операцию")
			return
		}
	}
	var recent bool
	if err = tx.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2 AND created_by=$3 AND operation=$4 AND amount=$5 AND created_at>now()-interval '30 seconds')`, tenant, r.PathValue("id"), claims.Subject, in.Operation, in.Amount).Scan(&recent); err != nil {
		fail(w, 500, "BONUS_FAILED", "Не удалось проверить предыдущую операцию")
		return
	}
	if recent {
		_ = tx.Rollback(r.Context())
		a.recordRisk(r, r.PathValue("id"), "", "bonus."+in.Operation, "blocked", "Повтор ручной бонусной операции", map[string]any{"amount": in.Amount, "windowSeconds": 30})
		fail(w, 409, "DUPLICATE_BONUS_OPERATION", "Такая операция уже выполнена. Проверьте баланс перед повтором")
		return
	}
	next := balance + in.Amount
	if in.Operation == "debit" {
		next = balance - in.Amount
	}
	if next < 0 {
		fail(w, 409, "INSUFFICIENT_POINTS", "Недостаточно бонусов для списания")
		return
	}
	_, err = tx.Exec(r.Context(), `UPDATE customers SET total_points=$3,updated_at=now() WHERE company_id=$1 AND id=$2`, tenant, r.PathValue("id"), next)
	if err == nil {
		var ledgerID string
		err = tx.QueryRow(r.Context(), `INSERT INTO bonus_ledger(company_id,customer_id,created_by,operation,amount,balance_after,description,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,nullif($8,'')) RETURNING id`, tenant, r.PathValue("id"), claims.Subject, in.Operation, in.Amount, next, in.Description, idempotency).Scan(&ledgerID)
		var conflict *pgconn.PgError
		if errors.As(err, &conflict) && conflict.Code == "23505" && conflict.ConstraintName == "bonus_ledger_company_id_idempotency_key_key" {
			fail(w, 409, "IDEMPOTENCY_CONFLICT", "Ключ операции уже использован с другими параметрами")
			return
		}
		if err == nil && in.Operation == "credit" {
			err = posintegration.IssueBonusLot(r.Context(), tx, tenant, r.PathValue("id"), ledgerID, "", in.Amount)
		}
		if err == nil && in.Operation == "debit" {
			err = posintegration.ConsumeBonusLots(r.Context(), tx, tenant, r.PathValue("id"), ledgerID, "", in.Amount)
		}
		if err == nil {
			eventType := "bonus.earned"
			if in.Operation == "debit" {
				eventType = "bonus.spent"
			}
			err = appendCustomerEvent(r, tx, tenant, r.PathValue("id"), eventType, eventBranch, "bonus:"+ledgerID, map[string]any{"amount": in.Amount, "balanceAfter": next, "reason": in.Description, "manual": true})
		}
	}
	if err == nil {
		err = appendSensitiveAudit(r, tx, tenant, "loyalty.manual_bonus", "customer", r.PathValue("id"), in.Description, map[string]any{"balance": balance}, map[string]any{"operation": in.Operation, "amount": in.Amount, "balanceAfter": next})
	}
	if err != nil || tx.Commit(r.Context()) != nil {
		fail(w, 500, "BONUS_FAILED", "Не удалось выполнить бонусную операцию")
		return
	}
	write(w, 201, envelope{Success: true, Data: map[string]int{"balance": next, "amount": in.Amount}})
}

func requiresManagerApproval(role, operation string, amount int) bool {
	return role == "employee" && ((operation == "debit" && amount > 5000) || (operation == "credit" && amount > 10000))
}
func (a *api) listVisits(w http.ResponseWriter, r *http.Request) {
	customerID := r.URL.Query().Get("customerId")
	rows, err := a.db.Query(r.Context(), `SELECT v.id,v.customer_id,c.first_name,c.last_name,b.name,v.points_added,v.comment,v.created_at FROM visits v JOIN customers c ON c.id=v.customer_id JOIN branches b ON b.id=v.branch_id WHERE v.company_id=$1 AND ($2='' OR v.customer_id::text=$2) ORDER BY v.created_at DESC LIMIT 100`, companyID(r), customerID)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, cid, first, last, branch, comment string
		var points int
		var created time.Time
		if err := rows.Scan(&id, &cid, &first, &last, &branch, &points, &comment, &created); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
			return
		}
		items = append(items, map[string]any{"id": id, "customerId": cid, "customer": strings.TrimSpace(first + " " + last), "branch": branch, "pointsAdded": points, "comment": comment, "createdAt": created})
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
		return
	}
	write(w, 200, envelope{Success: true, Data: items})
}
