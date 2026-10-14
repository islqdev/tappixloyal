package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
)

const adminActivityZone = "Asia/Almaty"

type adminActivityFilter struct {
	Company, Customer, Search string
	Start, End, AsOf          time.Time
	Limit, Offset             int
}

func parseAdminActivityFilter(r *http.Request, now time.Time) (adminActivityFilter, error) {
	q := r.URL.Query()
	f := adminActivityFilter{Company: q.Get("companyId"), Customer: q.Get("customerId"), Search: strings.TrimSpace(q.Get("q")), Limit: 25, AsOf: now}
	for _, value := range []string{f.Company, f.Customer} {
		var id pgtype.UUID
		if value != "" && (len(value) != 36 || id.Scan(value) != nil) {
			return f, fmt.Errorf("invalid id")
		}
	}
	if len(f.Search) > 160 {
		return f, fmt.Errorf("search too long")
	}
	for key, target := range map[string]*int{"limit": &f.Limit, "offset": &f.Offset} {
		if q.Has(key) {
			value, err := strconv.Atoi(q.Get(key))
			if err != nil {
				return f, err
			}
			*target = value
		}
	}
	if f.Limit < 1 || f.Limit > 100 || f.Offset < 0 || f.Offset > 1000000 {
		return f, fmt.Errorf("invalid page")
	}
	days := 1
	switch q.Get("period") {
	case "", "today":
	case "7d":
		days = 7
	case "30d":
		days = 30
	default:
		return f, fmt.Errorf("invalid period")
	}
	loc, err := time.LoadLocation(adminActivityZone)
	if err != nil {
		return f, err
	}
	local := now.In(loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	f.Start, f.End = today.AddDate(0, 0, 1-days), today.AddDate(0, 0, 1)
	return f, nil
}

// Each response is one statement/snapshot. Aggregate child tables separately:
// joining every guest to every visit inflates results and work per company.
const adminStaffMemberships = `SELECT m.company_id,m.user_id,m.role,
 CASE WHEN u.status='blocked' OR m.status='suspended' THEN 'blocked' WHEN u.status='invited' OR m.status='invited' THEN 'invited' ELSE 'active' END AS status
 FROM company_memberships m JOIN users u ON u.id=m.user_id WHERE u.deleted_at IS NULL
 UNION ALL
 SELECT u.company_id,u.id,u.role::text,u.status::text FROM users u WHERE u.deleted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM company_memberships m WHERE m.user_id=u.id AND m.company_id=u.company_id)`

const adminActivitySQL = `WITH staff_members AS (` + adminStaffMemberships + `), scope AS (
 SELECT id,name,slug,status FROM companies WHERE deleted_at IS NULL AND ($1::text='' OR id=nullif($1,'')::uuid)
), period_visits AS (
 SELECT v.* FROM visits v JOIN scope s ON s.id=v.company_id
 WHERE v.reversed_at IS NULL AND v.created_at >= $2 AND v.created_at < $3 AND v.created_at <= $4
), guest_counts AS (
 SELECT c.company_id,count(*) AS guests,count(*) FILTER(WHERE c.created_at >= $2 AND c.created_at < $3 AND c.created_at <= $4) AS registrations
 FROM customers c JOIN scope s ON s.id=c.company_id WHERE c.deleted_at IS NULL GROUP BY c.company_id
), staff_counts AS (
 SELECT u.company_id,count(*) AS staff FROM staff_members u JOIN scope s ON s.id=u.company_id GROUP BY u.company_id
), visit_counts AS (
 SELECT v.company_id,count(*) AS visits,count(DISTINCT v.customer_id) AS visitors,
 count(DISTINCT v.customer_id) FILTER(WHERE EXISTS(SELECT 1 FROM visits old WHERE old.company_id=v.company_id AND old.customer_id=v.customer_id AND old.reversed_at IS NULL AND old.created_at < $2)) AS "returning"
 FROM period_visits v GROUP BY v.company_id
), reward_counts AS (
 SELECT r.company_id,count(*) AS rewards FROM customer_rewards r JOIN scope s ON s.id=r.company_id
 WHERE r.status='redeemed' AND r.redeemed_at >= $2 AND r.redeemed_at < $3 AND r.redeemed_at <= $4 GROUP BY r.company_id
), breakdown AS (
 SELECT s.*,coalesce(g.guests,0) AS guests,coalesce(g.registrations,0) AS registrations,coalesce(u.staff,0) AS staff,
 coalesce(v.visits,0) AS visits,coalesce(v.visitors,0) AS visitors,coalesce(v."returning",0) AS "returning",coalesce(r.rewards,0) AS rewards
 FROM scope s LEFT JOIN guest_counts g ON g.company_id=s.id LEFT JOIN staff_counts u ON u.company_id=s.id
 LEFT JOIN visit_counts v ON v.company_id=s.id LEFT JOIN reward_counts r ON r.company_id=s.id
), days AS (
 SELECT day::date AS day FROM generate_series(($2::timestamptz AT TIME ZONE 'Asia/Almaty')::date,($3::timestamptz AT TIME ZONE 'Asia/Almaty')::date-1,interval '1 day') day
), daily AS (
 SELECT (created_at AT TIME ZONE 'Asia/Almaty')::date AS day,count(*) AS visits FROM period_visits GROUP BY 1
)
SELECT jsonb_build_object(
 'asOf',$4::timestamptz,'timezone','Asia/Almaty','from',$2::timestamptz,'toExclusive',$3::timestamptz,
 'metrics',(SELECT jsonb_build_object('companies',count(*),'guests',coalesce(sum(guests),0),'staff',coalesce(sum(staff),0),'visits',coalesce(sum(visits),0),'visitors',coalesce(sum(visitors),0),'registrations',coalesce(sum(registrations),0),'returning',coalesce(sum("returning"),0),'rewards',coalesce(sum(rewards),0)) FROM breakdown),
 'companies',coalesce((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.visits DESC,b.name,b.id) FROM breakdown b),'[]'::jsonb),
 'series',(SELECT jsonb_agg(jsonb_build_object('date',d.day,'visits',coalesce(v.visits,0)) ORDER BY d.day) FROM days d LEFT JOIN daily v USING(day))
)`

func (a *api) adminActivity(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	f, err := parseAdminActivityFilter(r, time.Now())
	if err != nil {
		fail(w, 422, "INVALID_FILTER", "Проверьте компанию, период и параметры страницы")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var result json.RawMessage
	if err = a.db.QueryRow(ctx, adminActivitySQL, f.Company, f.Start, f.End, f.AsOf).Scan(&result); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить активность платформы")
		return
	}
	write(w, 200, envelope{Success: true, Data: result})
}

const adminDirectoryScope = `WITH staff_members AS (` + adminStaffMemberships + `), scope AS (SELECT id,name FROM companies WHERE deleted_at IS NULL AND ($1::text='' OR id=nullif($1,'')::uuid)), records AS (`
const adminGuestRecords = `SELECT c.id,c.company_id AS "companyId",s.name AS company,c.first_name AS "firstName",c.last_name AS "lastName",c.phone,c.total_points AS points,c.created_at AS "createdAt"
 FROM customers c JOIN scope s ON s.id=c.company_id WHERE c.deleted_at IS NULL AND c.created_at <= $4
 AND ($5::text='' OR strpos(lower(concat_ws(' ',c.first_name,c.last_name,c.phone)),lower($5))>0)
 AND ($6::text='' OR c.id=nullif($6,'')::uuid)`
const adminStaffRecords = `SELECT concat(coalesce(m.company_id::text,'platform'),':',u.id) AS id,m.company_id AS "companyId",coalesce(s.name,'Tappix Platform') AS company,u.first_name AS "firstName",u.last_name AS "lastName",u.email,m.role,m.status,u.created_at AS "createdAt",u.last_login_at AS "lastLoginAt"
 FROM staff_members m JOIN users u ON u.id=m.user_id LEFT JOIN scope s ON s.id=m.company_id WHERE u.created_at <= $4
 AND (s.id IS NOT NULL OR ($1::text='' AND m.company_id IS NULL))
 AND ($5::text='' OR strpos(lower(concat_ws(' ',u.first_name,u.last_name,u.email)),lower($5))>0)`
const adminVisitRecords = `SELECT v.id,v.company_id AS "companyId",s.name AS company,v.customer_id AS "customerId",coalesce(c.first_name,'Удалённый гость') AS "firstName",coalesce(c.last_name,'') AS "lastName",v.created_at AS "createdAt",v.points_added AS points,coalesce(b.name,'Удалённый филиал') AS branch
 FROM visits v JOIN scope s ON s.id=v.company_id LEFT JOIN customers c ON c.id=v.customer_id AND c.company_id=v.company_id AND c.deleted_at IS NULL
 LEFT JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id AND b.deleted_at IS NULL
 WHERE v.reversed_at IS NULL AND v.created_at >= $2 AND v.created_at < $3 AND v.created_at <= $4
 AND ($5::text='' OR strpos(lower(concat_ws(' ',c.first_name,c.last_name)),lower($5))>0)
 AND ($6::text='' OR v.customer_id=nullif($6,'')::uuid)`

func (a *api) adminDirectory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	f, err := parseAdminActivityFilter(r, time.Now())
	if err != nil {
		fail(w, 422, "INVALID_FILTER", "Проверьте фильтры и параметры страницы")
		return
	}
	records := ""
	pageRecord := "to_jsonb(p)"
	switch r.URL.Query().Get("kind") {
	case "guests":
		records = adminGuestRecords
		// Enrich only the requested page, not every matching guest in the directory.
		pageRecord = `to_jsonb(p) || jsonb_build_object('visits',(SELECT count(*) FROM visits v WHERE v.company_id=p."companyId" AND v.customer_id=p.id AND v.reversed_at IS NULL AND v.created_at <= $4),'lastVisitAt',(SELECT max(created_at) FROM visits v WHERE v.company_id=p."companyId" AND v.customer_id=p.id AND v.reversed_at IS NULL AND v.created_at <= $4))`
	case "staff":
		records = adminStaffRecords
	case "visits":
		records = adminVisitRecords
	default:
		fail(w, 422, "INVALID_FILTER", "Выберите гостей, сотрудников или посещения")
		return
	}
	// Typed params keep one bounded contract even for directories without a date filter.
	sql := adminDirectoryScope + records + `), params AS (SELECT $2::timestamptz,$3::timestamptz,$6::text), page AS (SELECT * FROM records ORDER BY "createdAt" DESC,id LIMIT $7 OFFSET $8)
	 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(` + pageRecord + ` ORDER BY p."createdAt" DESC,p.id) FROM page p),'[]'::jsonb),'total',(SELECT count(*) FROM records),'limit',$7::int,'offset',$8::int)`
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var result json.RawMessage
	if err = a.db.QueryRow(ctx, sql, f.Company, f.Start, f.End, f.AsOf, f.Search, f.Customer, f.Limit, f.Offset).Scan(&result); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить список")
		return
	}
	write(w, 200, envelope{Success: true, Data: result})
}
