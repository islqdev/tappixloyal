package httpapi

import (
	"bytes"
	"context"
	"encoding/csv"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// A leading tab keeps formula-like text (including +phone numbers) textual in
// spreadsheet imports. encoding/csv quotes this leading whitespace for us.
func spreadsheetCSVText(value string) string {
	visible := strings.TrimLeftFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || unicode.In(r, unicode.Cf)
	})
	for _, first := range visible {
		if strings.ContainsRune("=+-@\uff1d\uff0b\uff0d\uff20", first) {
			return "\t" + value
		}
		break
	}
	return value
}

func (a *api) exportCustomers(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	tx, err := a.db.Begin(ctx)
	if err != nil {
		fail(w, 503, "EXPORT_UNAVAILABLE", "Экспорт временно недоступен")
		return
	}
	defer tx.Rollback(context.Background())
	// One export per tenant, at most two across all API replicas.
	var locked bool
	if err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(73119021,hashtext($1))`, companyID(r)).Scan(&locked); err != nil || !locked {
		fail(w, 429, "EXPORT_BUSY", "Экспорт уже выполняется. Повторите позже")
		return
	}
	for slot := 0; slot < 2; slot++ {
		err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(73119022,$1)`, slot).Scan(&locked)
		if err != nil || locked {
			break
		}
	}
	if err != nil || !locked {
		fail(w, 429, "EXPORT_BUSY", "Экспорт занят. Повторите позже")
		return
	}
	limit := min(configuredPositiveInt("EXPORT_MAX_ROWS", 10000), 100000)
	search := "%" + strings.TrimSpace(r.URL.Query().Get("search")) + "%"
	level := strings.TrimSpace(r.URL.Query().Get("level"))
	branch := strings.TrimSpace(r.URL.Query().Get("branch"))
	birthday := strings.TrimSpace(r.URL.Query().Get("birthday"))
	minPoints := clamp(parseInt(r.URL.Query().Get("minPoints"), 0), 0, 100000000)
	rows, err := tx.Query(ctx, `SELECT c.first_name,c.last_name,c.phone,coalesce(to_char(c.birthday,'YYYY-MM-DD'),''),c.total_visits,c.total_points,c.level,to_char(c.created_at,'YYYY-MM-DD HH24:MI') FROM customers c WHERE c.company_id=$1 AND c.deleted_at IS NULL AND (c.first_name ILIKE $2 OR c.last_name ILIKE $2 OR c.phone ILIKE $2) AND ($3='' OR c.level=$3) AND c.total_points >= $4 AND ($5='' OR EXISTS(SELECT 1 FROM visits v WHERE v.company_id=c.company_id AND v.customer_id=c.id AND v.branch_id=nullif($5,'')::uuid)) AND ($6='' OR ($6='today' AND extract(month from c.birthday)=extract(month from current_date) AND extract(day from c.birthday)=extract(day from current_date)) OR ($6='month' AND extract(month from c.birthday)=extract(month from current_date))) ORDER BY c.created_at DESC LIMIT $7`, companyID(r), search, level, minPoints, branch, birthday, limit+1)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось подготовить экспорт")
		return
	}
	defer rows.Close()
	var output bytes.Buffer
	output.Write([]byte{0xEF, 0xBB, 0xBF})
	writer := csv.NewWriter(&output)
	_ = writer.Write([]string{"Имя", "Фамилия", "Телефон", "Дата рождения", "Посещения", "Бонусы", "Уровень", "Регистрация"})
	count := 0
	for rows.Next() {
		count++
		if count > limit || output.Len() > 16<<20 {
			fail(w, 413, "EXPORT_TOO_LARGE", "Слишком большой экспорт. Уточните фильтры")
			return
		}
		var first, last, phone, birthday, levelName, created string
		var visits, points int
		if err := rows.Scan(&first, &last, &phone, &birthday, &visits, &points, &levelName, &created); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось подготовить экспорт")
			return
		}
		_ = writer.Write([]string{spreadsheetCSVText(first), spreadsheetCSVText(last), spreadsheetCSVText(phone), birthday, strconv.Itoa(visits), strconv.Itoa(points), spreadsheetCSVText(levelName), created})
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось подготовить экспорт")
		return
	}
	writer.Flush()
	if writer.Error() != nil || output.Len() > 16<<20 {
		fail(w, 413, "EXPORT_TOO_LARGE", "Слишком большой экспорт. Уточните фильтры")
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="tappix-customers.csv"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(output.Bytes())
}
