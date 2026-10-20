package httpapi

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func securityRegistrationBody(t *testing.T) string {
	t.Helper()
	body, err := json.Marshal(customerRegisterInput{Token: "registration-security-fixture", FirstName: "Audit", Phone: "+77009998877", Consent: true, TermsAccepted: true, LegalVersion: registrationLegalVersion, PIN: "8371"})
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func securityRegistrationDevice(t *testing.T, f *tenantGuestFixture) {
	t.Helper()
	f.exec(t, `INSERT INTO devices(company_id,branch_id,kind,name,token,is_active) VALUES($1,$2,'qr','Fixture','registration-security-fixture',true)`, f.companies[0], f.branches[0])
}

func assertNoSecurityRegistration(t *testing.T, f *tenantGuestFixture, w *httptest.ResponseRecorder) {
	t.Helper()
	tenantGuestStatus(t, w, 404)
	if len(w.Result().Cookies()) != 0 {
		t.Fatal("rejected registration issued cookies")
	}
	var customers, scans int
	if err := f.a.db.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM customers WHERE company_id=$1 AND phone='+77009998877'),scans_count FROM devices WHERE token='registration-security-fixture'`, f.companies[0]).Scan(&customers, &scans); err != nil {
		t.Fatal(err)
	}
	if customers != 0 || scans != 0 {
		t.Fatalf("registration wrote customers=%d scans=%d", customers, scans)
	}
}

func TestRegistrationSecurityCompanyState(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	for _, state := range []string{"blocked", "archived", "deleted", "inactive-device", "active"} {
		t.Run(state, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			securityRegistrationDevice(t, f)
			switch state {
			case "blocked", "archived":
				f.exec(t, `UPDATE companies SET status=$2 WHERE id=$1`, f.companies[0], state)
			case "deleted":
				f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, f.companies[0])
			case "inactive-device":
				f.exec(t, `UPDATE devices SET is_active=false WHERE company_id=$1`, f.companies[0])
			}
			w := f.call("POST", "/api/v1/customer/register", "", "", securityRegistrationBody(t))
			if state != "active" {
				assertNoSecurityRegistration(t, f, w)
				return
			}
			tenantGuestStatus(t, w, 201)
			var access string
			for _, c := range w.Result().Cookies() {
				if c.Name == "tappix_guest_access" {
					access = c.Value
				}
			}
			if access == "" {
				t.Fatal("active registration has no guest session")
			}
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", access, "", ""), 200)
		})
	}
}

func TestRegistrationSecurityConcurrentBlock(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	f := newTenantGuestFixture(t)
	securityRegistrationDevice(t, f)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	block, err := f.a.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer block.Rollback(context.Background())
	if _, err = block.Exec(ctx, `UPDATE companies SET status='blocked' WHERE id=$1`, f.companies[0]); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/v1/customer/register", strings.NewReader(securityRegistrationBody(t))).WithContext(ctx)
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() { w := httptest.NewRecorder(); f.h.ServeHTTP(w, r); result <- w }()
	for {
		select {
		case w := <-result:
			t.Fatalf("registration bypassed in-flight company block: %d", w.Code)
		default:
		}
		var waiting int
		if err = f.a.db.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err = block.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case w := <-result:
		assertNoSecurityRegistration(t, f, w)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}

func TestRegistrationSecurityGuestTokenIssuanceRechecksCompany(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, f.companies[0])
	access, refresh, err := f.a.issueTokens(httptest.NewRequest("POST", "/", nil), f.customers[0], f.companies[0], "customer")
	if err == nil || access != "" || refresh != "" {
		t.Fatal("issued a guest session for a blocked company")
	}
}
