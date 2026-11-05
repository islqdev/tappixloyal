package httpapi

import (
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

func (a *api) branchDetail(w http.ResponseWriter, r *http.Request) {
	tenant, id := companyID(r), r.PathValue("id")
	actor := identity(r)
	tx, err := a.db.BeginTx(r.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	defer tx.Rollback(r.Context())
	var name, address, phone string
	var active bool
	if err := tx.QueryRow(r.Context(), `SELECT b.name,b.address,coalesce(b.phone,''),b.is_active
		FROM branches b
		WHERE b.company_id=$1 AND b.id=$2 AND b.deleted_at IS NULL
		  AND ($3 <> 'employee' OR b.id=(
			SELECT u.branch_id FROM users u
			WHERE u.id=$4 AND u.company_id=$1 AND u.status='active' AND u.deleted_at IS NULL
		  ))`, tenant, id, actor.Role, actor.Subject).Scan(&name, &address, &phone, &active); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 404, "BRANCH_NOT_FOUND", "Филиал не найден")
		} else {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		}
		return
	}
	var visits, customers, points int
	if err := tx.QueryRow(r.Context(), `SELECT count(*),count(distinct customer_id),coalesce(sum(points_added),0) FROM visits WHERE company_id=$1 AND branch_id=$2 AND created_at >= now()-interval '30 days'`, tenant, id).Scan(&visits, &customers, &points); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	employees := []map[string]any{}
	rows, err := tx.Query(r.Context(), `SELECT id,first_name,last_name,email,status,last_login_at FROM users WHERE company_id=$1 AND branch_id=$2 AND role='employee' AND deleted_at IS NULL ORDER BY first_name,last_name`, tenant, id)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var employeeID, first, last, email, status string
		var lastLogin *time.Time
		if err := rows.Scan(&employeeID, &first, &last, &email, &status, &lastLogin); err != nil {
			rows.Close()
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
			return
		}
		employees = append(employees, map[string]any{"id": employeeID, "firstName": first, "lastName": last, "email": email, "status": status, "lastLoginAt": lastLogin})
	}
	rows.Close()
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	devices := []map[string]any{}
	deviceRows, err := tx.Query(r.Context(), `SELECT id,kind,name,token,destination,is_active,scans_count,last_scanned_at FROM devices WHERE company_id=$1 AND branch_id=$2 ORDER BY created_at DESC`, tenant, id)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	defer deviceRows.Close()
	for deviceRows.Next() {
		var deviceID, kind, deviceName, token, destination string
		var enabled bool
		var scans int64
		var lastScan *time.Time
		if err := deviceRows.Scan(&deviceID, &kind, &deviceName, &token, &destination, &enabled, &scans, &lastScan); err != nil {
			deviceRows.Close()
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
			return
		}
		devices = append(devices, map[string]any{"id": deviceID, "kind": kind, "name": deviceName, "token": token, "destination": destination, "active": enabled, "scans": scans, "lastScannedAt": lastScan})
	}
	if deviceRows.Err() != nil {
		deviceRows.Close()
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	deviceRows.Close()
	if err := tx.Commit(r.Context()); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить филиал")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"id": id, "name": name, "address": address, "phone": phone, "active": active, "stats": map[string]int{"visits30Days": visits, "uniqueCustomers30Days": customers, "points30Days": points}, "employees": employees, "devices": devices}})
}
