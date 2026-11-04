package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

type employeeInput struct {
	FirstName string `json:"firstName"`
	LastName  string `json:"lastName"`
	Email     string `json:"email"`
	Password  string `json:"password"`
	BranchID  string `json:"branchId"`
	Status    string `json:"status"`
}
type deviceInput struct {
	BranchID    string `json:"branchId"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Destination string `json:"destination"`
	Active      *bool  `json:"active"`
}

func (a *api) listEmployees(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.Query(r.Context(), `SELECT u.id,u.first_name,u.last_name,u.email,u.role,u.status,u.last_login_at,b.id,b.name FROM users u LEFT JOIN branches b ON b.id=u.branch_id AND b.company_id=u.company_id AND b.deleted_at IS NULL WHERE u.company_id=$1 AND u.deleted_at IS NULL ORDER BY u.created_at`, companyID(r))
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить сотрудников")
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, first, last, email, role, status string
		var login *time.Time
		var branchID, branch *string
		if err := rows.Scan(&id, &first, &last, &email, &role, &status, &login, &branchID, &branch); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить сотрудников")
			return
		}
		items = append(items, map[string]any{"id": id, "firstName": first, "lastName": last, "email": email, "role": role, "status": status, "lastLoginAt": login, "branchId": branchID, "branch": branch})
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить сотрудников")
		return
	}
	write(w, 200, envelope{Success: true, Data: items})
}
func (a *api) createEmployee(w http.ResponseWriter, r *http.Request) {
	var in employeeInput
	if !decode(w, r, &in) {
		return
	}
	if ok, limit := a.checkLimit(r.Context(), companyID(r), "staff"); !ok {
		fail(w, 409, "LIMIT_REACHED", fmt.Sprintf("Достигнут лимит сотрудников: %d", limit.Used))
		return
	}
	if strings.TrimSpace(in.FirstName) == "" || !strings.Contains(in.Email, "@") || len(in.Password) < 8 {
		fail(w, 422, "VALIDATION_ERROR", "Укажите имя, email и пароль от 8 символов")
		return
	}
	if in.BranchID != "" && !isUUID(in.BranchID) {
		fail(w, 422, "VALIDATION_ERROR", "Некорректный филиал")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 500, "PASSWORD_ERROR", "Не удалось обработать пароль")
		return
	}
	var branch any
	if in.BranchID != "" {
		branch = in.BranchID
	}
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось создать сотрудника")
		return
	}
	defer tx.Rollback(r.Context())
	if in.BranchID != "" {
		// Hold ownership and deletion state stable until the employee is saved.
		var branchID string
		err = tx.QueryRow(r.Context(), `SELECT id FROM branches WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL FOR SHARE`, companyID(r), in.BranchID).Scan(&branchID)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 404, "BRANCH_NOT_FOUND", "Филиал не найден")
			return
		}
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось проверить филиал")
			return
		}
	}
	var id string
	err = tx.QueryRow(r.Context(), `INSERT INTO users(company_id,branch_id,first_name,last_name,email,password_hash,role,status) VALUES($1,$2,$3,$4,$5,$6,'employee','active') RETURNING id`, companyID(r), branch, strings.TrimSpace(in.FirstName), strings.TrimSpace(in.LastName), strings.TrimSpace(in.Email), string(hash)).Scan(&id)
	if err != nil {
		fail(w, 409, "EMPLOYEE_EXISTS", "Сотрудник с таким email уже существует")
		return
	}
	if _, err = tx.Exec(r.Context(), `INSERT INTO company_memberships(company_id,user_id,role,status) VALUES($1,$2,'staff','active')`, companyID(r), id); err != nil {
		fail(w, 500, "MEMBERSHIP_ERROR", "Не удалось выдать сотруднику доступ")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось сохранить сотрудника")
		return
	}
	write(w, 201, envelope{Success: true, Data: map[string]string{"id": id}})
}

// Global identity changes must not grant one tenant control of another
// tenant's member. The user lock also serializes membership FK insertions.
func (a *api) employeeMutationTx(w http.ResponseWriter, r *http.Request) (pgx.Tx, bool) {
	if !isUUID(r.PathValue("id")) {
		fail(w, 404, "EMPLOYEE_NOT_FOUND", "Сотрудник не найден")
		return nil, false
	}
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось изменить сотрудника")
		return nil, false
	}
	var id string
	err = tx.QueryRow(r.Context(), `SELECT id FROM users WHERE company_id=$1 AND id=$2 AND role='employee' AND deleted_at IS NULL FOR UPDATE`, companyID(r), r.PathValue("id")).Scan(&id)
	if err != nil {
		_ = tx.Rollback(r.Context())
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 404, "EMPLOYEE_NOT_FOUND", "Сотрудник не найден")
		} else {
			fail(w, 500, "DATABASE_ERROR", "Не удалось проверить сотрудника")
		}
		return nil, false
	}
	var shared bool
	err = tx.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM company_memberships WHERE user_id=$1 AND company_id<>$2)`, id, companyID(r)).Scan(&shared)
	if err != nil || shared {
		_ = tx.Rollback(r.Context())
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось проверить сотрудника")
		} else {
			fail(w, 409, "SHARED_ACCOUNT_MANAGED_BY_USER", "Общий аккаунт нельзя изменять или удалять из кабинета компании")
		}
		return nil, false
	}
	return tx, true
}

func (a *api) updateEmployee(w http.ResponseWriter, r *http.Request) {
	var in employeeInput
	if !decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.FirstName) == "" || !strings.Contains(in.Email, "@") {
		fail(w, 422, "VALIDATION_ERROR", "Укажите имя и корректный email")
		return
	}
	if in.Status != "active" && in.Status != "blocked" {
		fail(w, 422, "VALIDATION_ERROR", "Статус должен быть active или blocked")
		return
	}
	var hash any
	if in.Password != "" {
		if len(in.Password) < 8 {
			fail(w, 422, "VALIDATION_ERROR", "Пароль должен содержать минимум 8 символов")
			return
		}
		encoded, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
		if err != nil {
			fail(w, 500, "PASSWORD_ERROR", "Не удалось обработать пароль")
			return
		}
		hash = string(encoded)
	}
	tx, ok := a.employeeMutationTx(w, r)
	if !ok {
		return
	}
	defer tx.Rollback(r.Context())
	var branch any
	if in.BranchID != "" {
		if !isUUID(in.BranchID) {
			fail(w, 422, "VALIDATION_ERROR", "Некорректный филиал")
			return
		}
		var id string
		if err := tx.QueryRow(r.Context(), `SELECT id FROM branches WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL FOR SHARE`, companyID(r), in.BranchID).Scan(&id); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				fail(w, 404, "BRANCH_NOT_FOUND", "Филиал не найден")
			} else {
				fail(w, 500, "DATABASE_ERROR", "Не удалось проверить филиал")
			}
			return
		}
		branch = id
	}
	tag, err := tx.Exec(r.Context(), `UPDATE users SET first_name=$3,last_name=$4,email=$5,branch_id=$6,status=$7::user_status,password_hash=coalesce($8,password_hash),auth_epoch=auth_epoch+CASE WHEN $7::user_status='blocked' AND status<>'blocked' THEN 1 ELSE 0 END,updated_at=now() WHERE company_id=$1 AND id=$2 AND role='employee' AND deleted_at IS NULL`, companyID(r), r.PathValue("id"), strings.TrimSpace(in.FirstName), strings.TrimSpace(in.LastName), strings.TrimSpace(in.Email), branch, in.Status, hash)
	if err != nil {
		fail(w, 409, "EMPLOYEE_EXISTS", "Сотрудник с таким email уже существует")
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, 404, "EMPLOYEE_NOT_FOUND", "Сотрудник не найден")
		return
	}
	membershipStatus := "active"
	if in.Status != "active" {
		membershipStatus = "suspended"
	}
	if _, err = tx.Exec(r.Context(), `UPDATE company_memberships SET status=$3,updated_at=now() WHERE company_id=$1 AND user_id=$2`, companyID(r), r.PathValue("id"), membershipStatus); err != nil {
		fail(w, 500, "MEMBERSHIP_ERROR", "Не удалось изменить доступ сотрудника")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось сохранить сотрудника")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"updated": true}})
}
func (a *api) deleteEmployee(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	if r.PathValue("id") == claims.Subject {
		fail(w, 409, "CANNOT_DELETE_SELF", "Нельзя удалить собственный аккаунт")
		return
	}
	tx, ok := a.employeeMutationTx(w, r)
	if !ok {
		return
	}
	defer tx.Rollback(r.Context())
	tag, err := tx.Exec(r.Context(), `UPDATE users SET deleted_at=now(),status='blocked',auth_epoch=auth_epoch+1 WHERE company_id=$1 AND id=$2 AND role='employee' AND deleted_at IS NULL`, companyID(r), r.PathValue("id"))
	if err != nil || tag.RowsAffected() == 0 {
		fail(w, 404, "EMPLOYEE_NOT_FOUND", "Сотрудник не найден")
		return
	}
	if _, err = tx.Exec(r.Context(), `UPDATE company_memberships SET status='suspended',updated_at=now() WHERE company_id=$1 AND user_id=$2`, companyID(r), r.PathValue("id")); err != nil {
		fail(w, 500, "MEMBERSHIP_ERROR", "Не удалось изменить доступ сотрудника")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось сохранить сотрудника")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"archived": true}})
}

func (a *api) getSubscription(w http.ResponseWriter, r *http.Request) {
	var id, plan, status, currency, period string
	var amount float64
	var start time.Time
	var end *time.Time
	err := a.db.QueryRow(r.Context(), `SELECT id,plan_code,status,amount,currency,billing_period,starts_at,current_period_ends_at FROM subscriptions WHERE company_id=$1 ORDER BY created_at DESC LIMIT 1`, companyID(r)).Scan(&id, &plan, &status, &amount, &currency, &period, &start, &end)
	if errors.Is(err, pgx.ErrNoRows) {
		write(w, 200, envelope{Success: true, Data: map[string]any{"plan": "Start", "tier": "starter", "status": "expired", "amount": 0, "currency": "KZT", "modules": []string{"core"}}})
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить подписку")
		return
	}
	status = effectiveSubscriptionReadStatus(status, end, time.Now())
	planCode := normalizeStoredPlanCode(plan)
	planName := plan
	_ = a.db.QueryRow(r.Context(), `SELECT name FROM plans_v2 WHERE code=$1`, planCode).Scan(&planName)
	modules := []string{}
	// An empty list reads as "nothing is enabled", so a failed query would hide
	// features the company pays for.
	rows, err := a.db.Query(r.Context(), `SELECT module_code FROM company_modules WHERE company_id=$1 AND enabled ORDER BY module_code`, companyID(r))
	if err != nil {
		fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить подключённые модули")
		return
	}
	if rows != nil {
		defer rows.Close()
		for rows.Next() {
			var code string
			if err := rows.Scan(&code); err != nil {
				fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить подключённые модули")
				return
			}
			modules = append(modules, code)
		}
		if rows.Err() != nil {
			fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить подключённые модули")
			return
		}
	}
	entitlements := map[string]any{}
	if planCode != "" {
		entitlementRows, err := a.db.Query(r.Context(), `SELECT code,enabled,limit_value FROM plan_entitlements WHERE plan_code=$1 ORDER BY code`, planCode)
		if err != nil {
			fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить лимиты тарифа")
			return
		}
		if entitlementRows != nil {
			defer entitlementRows.Close()
			for entitlementRows.Next() {
				var code string
				var enabled bool
				var limit *int
				if err := entitlementRows.Scan(&code, &enabled, &limit); err != nil {
					fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить лимиты тарифа")
					return
				}
				entitlements[code] = map[string]any{"enabled": enabled, "limit": limit}
			}
			if entitlementRows.Err() != nil {
				fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить лимиты тарифа")
				return
			}
		}
	}
	remainingDays := 0
	if end != nil && end.After(time.Now()) {
		remainingDays = int(time.Until(*end).Hours()/24) + 1
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"id": id, "plan": planName, "tier": planCode, "status": status, "amount": amount, "currency": currency, "billingPeriod": period, "startsAt": start, "currentPeriodEndsAt": end, "remainingDays": remainingDays, "modules": modules, "entitlements": entitlements}})
}

func (a *api) listDevices(w http.ResponseWriter, r *http.Request) {
	actor := identity(r)
	rows, err := a.db.Query(r.Context(), `SELECT d.id,d.branch_id,b.name,d.kind,d.name,d.token,d.destination,d.is_active,d.scans_count,d.last_scanned_at
		FROM devices d
		JOIN branches b ON b.id=d.branch_id AND b.company_id=d.company_id AND b.deleted_at IS NULL
		WHERE d.company_id=$1
		  AND ($2 <> 'employee' OR d.branch_id=(
			SELECT u.branch_id FROM users u
			WHERE u.id=$3 AND u.company_id=$1 AND u.status='active' AND u.deleted_at IS NULL
		  ))
		ORDER BY d.created_at DESC`, companyID(r), actor.Role, actor.Subject)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить устройства")
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, branchID, branch, kind, name, token, destination string
		var active bool
		var scans int64
		var last *time.Time
		if err := rows.Scan(&id, &branchID, &branch, &kind, &name, &token, &destination, &active, &scans, &last); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить устройства")
			return
		}
		publicURL := strings.TrimRight(envOr("APP_URL", "http://localhost:8088"), "/") + "/join/" + token
		items = append(items, map[string]any{"id": id, "branchId": branchID, "branch": branch, "kind": kind, "name": name, "token": token, "url": publicURL, "destination": destination, "active": active, "scans": scans, "lastScannedAt": last})
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить устройства")
		return
	}
	write(w, 200, envelope{Success: true, Data: items})
}
func (a *api) createDevice(w http.ResponseWriter, r *http.Request) {
	var in deviceInput
	if !decode(w, r, &in) {
		return
	}
	if ok, limit := a.checkLimit(r.Context(), companyID(r), "smart_links"); !ok {
		fail(w, 409, "LIMIT_REACHED", fmt.Sprintf("Достигнут лимит NFC/QR-точек: %d", limit.Used))
		return
	}
	if in.Kind != "nfc" && in.Kind != "qr" {
		fail(w, 422, "VALIDATION_ERROR", "Тип должен быть nfc или qr")
		return
	}
	if in.BranchID == "" || strings.TrimSpace(in.Name) == "" {
		fail(w, 422, "VALIDATION_ERROR", "Укажите филиал и название")
		return
	}
	if !validDestination(in.Destination) {
		fail(w, 422, "VALIDATION_ERROR", "Некорректное назначение устройства")
		return
	}
	destination := in.Destination
	if destination == "" {
		destination = "join"
	}
	var id, token string
	err := a.db.QueryRow(r.Context(), `INSERT INTO devices(company_id,branch_id,kind,name,destination) SELECT $1,b.id,$3,$4,$5 FROM branches b WHERE b.id=$2 AND b.company_id=$1 AND b.deleted_at IS NULL RETURNING id,token`, companyID(r), in.BranchID, in.Kind, strings.TrimSpace(in.Name), destination).Scan(&id, &token)
	if err != nil {
		fail(w, 404, "BRANCH_NOT_FOUND", "Филиал не найден")
		return
	}
	publicURL := strings.TrimRight(envOr("APP_URL", "http://localhost:8088"), "/") + "/join/" + token
	write(w, 201, envelope{Success: true, Data: map[string]string{"id": id, "token": token, "url": publicURL}})
}
func (a *api) updateDevice(w http.ResponseWriter, r *http.Request) {
	var in deviceInput
	if !decode(w, r, &in) {
		return
	}
	if in.Kind != "nfc" && in.Kind != "qr" || in.BranchID == "" || strings.TrimSpace(in.Name) == "" || in.Destination == "" || !validDestination(in.Destination) {
		fail(w, 422, "VALIDATION_ERROR", "Укажите тип, название, филиал и назначение")
		return
	}
	active := true
	if in.Active != nil {
		active = *in.Active
	}
	tag, err := a.db.Exec(r.Context(), `UPDATE devices d SET branch_id=b.id,kind=$4,name=$5,destination=$6,is_active=$7,updated_at=now() FROM branches b WHERE d.company_id=$1 AND d.id=$2 AND b.company_id=$1 AND b.id=$3 AND b.deleted_at IS NULL`, companyID(r), r.PathValue("id"), in.BranchID, in.Kind, strings.TrimSpace(in.Name), in.Destination, active)
	if err != nil || tag.RowsAffected() == 0 {
		fail(w, 404, "DEVICE_NOT_FOUND", "Устройство не найдено")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"updated": true}})
}
func validDestination(value string) bool {
	return value == "" || value == "join" || value == "reviews" || value == "website" || value == "booking"
}
func (a *api) deleteDevice(w http.ResponseWriter, r *http.Request) {
	tag, err := a.db.Exec(r.Context(), `DELETE FROM devices WHERE company_id=$1 AND id=$2`, companyID(r), r.PathValue("id"))
	if err != nil || tag.RowsAffected() == 0 {
		fail(w, 404, "DEVICE_NOT_FOUND", "Устройство не найдено")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"deleted": true}})
}
