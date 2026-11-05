package httpapi

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestEmployeeSecurityBranchOwnership(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	var deleted string
	f.row(t, `INSERT INTO branches(company_id,name,address,deleted_at) VALUES($1,'Deleted','Fixture',now()) RETURNING id`, &deleted, f.companies[0])
	for i, tc := range []struct {
		name, branch string
		status       int
	}{
		{"foreign", f.branches[1], 404},
		{"deleted", deleted, 404},
		{"missing", "00000000-0000-0000-0000-000000000000", 404},
		{"invalid", "not-a-uuid", 422},
		{"own", f.branches[0], 201},
		{"unassigned", "", 201},
	} {
		t.Run(tc.name, func(t *testing.T) {
			email := fmt.Sprintf("security-%d@example.test", i)
			body, _ := json.Marshal(employeeInput{FirstName: "Audit", Email: email, Password: "fixture-password-only", BranchID: tc.branch})
			w := f.call("POST", "/api/v1/employees", token, "", string(body))
			tenantGuestStatus(t, w, tc.status)
			var users, memberships int
			if err := f.a.db.QueryRow(t.Context(), `SELECT count(*),(SELECT count(*) FROM company_memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1) FROM users WHERE email=$1`, email).Scan(&users, &memberships); err != nil {
				t.Fatal(err)
			}
			want := 0
			if tc.status == 201 {
				want = 1
			}
			if users != want || memberships != want {
				t.Fatalf("users=%d memberships=%d want=%d", users, memberships, want)
			}
		})
	}
}

func TestEmployeeSecurityCannotReadOtherBranchDetailsOrDevices(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `UPDATE users SET branch_id=$2 WHERE id=$1`, f.staff[0], f.branches[0])
	var otherBranch, ownDevice, otherDevice string
	f.row(t, `INSERT INTO branches(company_id,name,address) VALUES($1,'Other branch','Fixture') RETURNING id`, &otherBranch, f.companies[0])
	f.row(t, `INSERT INTO devices(company_id,branch_id,kind,name,destination) VALUES($1,$2,'qr','Own device','join') RETURNING id`, &ownDevice, f.companies[0], f.branches[0])
	f.row(t, `INSERT INTO devices(company_id,branch_id,kind,name,destination) VALUES($1,$2,'qr','Other device','join') RETURNING id`, &otherDevice, f.companies[0], otherBranch)

	token := f.token(t, f.staff[0], f.companies[0], "employee", nil)
	tenantGuestStatus(t, f.call("GET", "/api/v1/branches/"+f.branches[0], token, "", ""), 200)
	tenantGuestStatus(t, f.call("GET", "/api/v1/branches/"+otherBranch, token, "", ""), 404)

	w := f.call("GET", "/api/v1/devices", token, "", "")
	tenantGuestStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), ownDevice) || strings.Contains(w.Body.String(), otherDevice) || strings.Contains(w.Body.String(), "Other branch") {
		t.Fatalf("employee device list crossed branch boundary: %s", w.Body.String())
	}

	owner := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	tenantGuestStatus(t, f.call("GET", "/api/v1/branches/"+otherBranch, owner, "", ""), 200)
	w = f.call("GET", "/api/v1/devices", owner, "", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), ownDevice) || !strings.Contains(w.Body.String(), otherDevice) {
		t.Fatalf("owner lost company-wide device access: %d %s", w.Code, w.Body.String())
	}
}

func TestEmployeeSecurityLegacyForeignBranchNotExposed(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `UPDATE users SET branch_id=$2 WHERE id=$1`, f.staff[0], f.branches[1])
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	w := f.call("GET", "/api/v1/employees", token, "", "")
	tenantGuestStatus(t, w, 200)
	if strings.Contains(w.Body.String(), "Branch 1") || strings.Contains(w.Body.String(), f.branches[1]) {
		t.Fatal("employee list exposes a legacy foreign branch")
	}
}

func TestEmployeeSecuritySharedIdentityCannotBeChangedByTenant(t *testing.T) {
	for _, status := range []string{"active", "suspended"} {
		t.Run(status, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			f.exec(t, `INSERT INTO company_memberships(company_id,user_id,role,status) VALUES($1,$2,'owner',$3)`, f.companies[1], f.staff[0], status)
			token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
			body := `{"firstName":"Changed","email":"takeover@example.test","password":"fixture-new-password","status":"active"}`
			tenantGuestStatus(t, f.call("PATCH", "/api/v1/employees/"+f.staff[0], token, "", body), 409)
			tenantGuestStatus(t, f.call("DELETE", "/api/v1/employees/"+f.staff[0], token, "", ""), 409)
			var unchanged bool
			if err := f.a.db.QueryRow(t.Context(), `SELECT email='staff-0@example.test' AND password_hash='synthetic-unused-hash' AND deleted_at IS NULL AND status='active' FROM users WHERE id=$1`, f.staff[0]).Scan(&unchanged); err != nil || !unchanged {
				t.Fatalf("shared identity changed: %v", err)
			}
		})
	}
}

func TestEmployeeSecurityReactivationDoesNotRestoreOldSession(t *testing.T) {
	f := newTenantGuestFixture(t)
	staff := f.token(t, f.staff[0], f.companies[0], "employee", nil)
	owner := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	for _, status := range []string{"blocked", "active"} {
		body := fmt.Sprintf(`{"firstName":"Fixture","email":"staff-0@example.test","status":%q}`, status)
		tenantGuestStatus(t, f.call("PATCH", "/api/v1/employees/"+f.staff[0], owner, "", body), 200)
		if code := authAccess(f.a, staff, "/api/v1/customers"); code != 401 {
			t.Fatalf("old staff session after %s: %d", status, code)
		}
	}
	if code := authAccess(f.a, f.token(t, f.staff[0], f.companies[0], "employee", nil), "/api/v1/customers"); code != 204 {
		t.Fatalf("new session: %d", code)
	}
}
