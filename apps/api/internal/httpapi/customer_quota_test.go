package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

func quotaOverride(t *testing.T, f *tenantGuestFixture, limit int) {
	t.Helper()
	f.exec(t, `INSERT INTO subscription_overrides(company_id,entitlement_code,enabled,limit_value,reason) VALUES($1,'customers',true,$2,'synthetic quota test')`, f.companies[0], limit)
}
func quotaConnection(t *testing.T, f *tenantGuestFixture) string {
	t.Helper()
	var id string
	f.row(t, `INSERT INTO integration_connections(company_id,provider,name,status) VALUES($1,'poster','Synthetic quota test','active') RETURNING id`, &id, f.companies[0])
	return id
}
func quotaDevice(t *testing.T, f *tenantGuestFixture) string {
	t.Helper()
	var token string
	f.row(t, `INSERT INTO devices(company_id,branch_id,kind,name) VALUES($1,$2,'qr','Synthetic quota test') RETURNING token`, &token, f.companies[0], f.branches[0])
	return token
}
func quotaCreate(f *tenantGuestFixture, ctx context.Context, kind, phone, device, connection string) (int, error) {
	if kind == "poster" {
		body, _ := json.Marshal(map[string]any{"response": []map[string]string{{"client_id": phone, "firstname": "Synthetic", "phone": phone}}})
		client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) { return posterJobResponse(r, 200, string(body)), nil })}
		_, err := importPosterCustomers(ctx, f.a.db, posintegration.NewPosterAdapter(client, "https://poster.invalid/api"), posintegration.Connection{CompanyID: f.companies[0], ID: connection, Credentials: map[string]string{"accessToken": "synthetic"}})
		if err != nil {
			return 0, err
		}
		return 201, nil
	}
	body := map[string]any{"firstName": "Synthetic", "phone": phone}
	if kind == "guest" {
		body["token"] = device
		body["pin"] = "9382"
		body["consent"] = true
		body["termsAccepted"] = true
		body["legalVersion"] = registrationLegalVersion
	}
	data, _ := json.Marshal(body)
	r := httptest.NewRequest("POST", "/", strings.NewReader(string(data))).WithContext(context.WithValue(ctx, identityKey, tokenClaims{CompanyID: f.companies[0]}))
	w := httptest.NewRecorder()
	if kind == "guest" {
		f.a.customerRegister(w, r)
	} else {
		f.a.createCustomer(w, r)
	}
	return w.Code, nil
}
func quotaUsage(t *testing.T, f *tenantGuestFixture) int {
	t.Helper()
	s, err := readEntitlement(t.Context(), f.a.db, f.companies[0], "customers")
	if err != nil {
		t.Fatal(err)
	}
	return s.Used
}

func TestCustomerQuotaPosterExistingAndNewAtCapacity(t *testing.T) {
	f := newTenantGuestFixture(t)
	quotaOverride(t, f, 1)
	connection := quotaConnection(t, f)
	if code, err := quotaCreate(f, t.Context(), "poster", "+77001110000", "", connection); code != 201 || err != nil {
		t.Fatalf("existing match denied at capacity: status=%d err=%v", code, err)
	}
	if used := quotaUsage(t, f); used != 1 {
		t.Fatalf("existing match consumed capacity: %d", used)
	}
	if code, err := quotaCreate(f, t.Context(), "poster", "+77007770002", "", connection); err == nil {
		t.Fatalf("Poster exceeded quota: status=%d used=%d", code, quotaUsage(t, f))
	}
	if used := quotaUsage(t, f); used != 1 {
		t.Fatalf("rejected import left a customer: %d", used)
	}
	var links int
	if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM integration_customer_links WHERE connection_id=$1`, connection).Scan(&links); err != nil || links != 1 {
		t.Fatalf("rejected import left a link: count=%d err=%v", links, err)
	}
	var name string
	f.row(t, `SELECT first_name FROM customers WHERE id=$1`, &name, f.customers[0])
	if name != "Guest 0" {
		t.Fatal("match overwrote existing customer")
	}
}

func TestCustomerQuotaConcurrentCreation(t *testing.T) {
	for _, pair := range [][2]string{{"api", "api"}, {"guest", "guest"}, {"api", "guest"}, {"api", "poster"}, {"guest", "poster"}, {"poster", "poster"}} {
		t.Run(pair[0]+"_"+pair[1], func(t *testing.T) {
			f := newTenantGuestFixture(t)
			quotaOverride(t, f, 2)
			connection := quotaConnection(t, f)
			devices := [2]string{}
			for i, kind := range pair {
				if kind == "guest" {
					devices[i] = quotaDevice(t, f)
				}
			}
			// Test-only scheduling barrier holds the first INSERT after its real quota
			// check. A correct second creator waits on the quota lock, not this trigger.
			f.exec(t, `CREATE FUNCTION quota_test_gate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(88301); RETURN NEW; END $$; CREATE TRIGGER quota_test_gate BEFORE INSERT ON customers FOR EACH ROW EXECUTE FUNCTION quota_test_gate()`)
			gate, err := f.a.db.Acquire(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer gate.Release()
			if _, err = gate.Exec(t.Context(), `SELECT pg_advisory_lock(88301)`); err != nil {
				t.Fatal(err)
			}
			defer gate.Exec(context.Background(), `SELECT pg_advisory_unlock(88301)`)
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			type result struct {
				code int
				err  error
			}
			results := make(chan result, 2)
			for i, kind := range pair {
				go func(i int, kind string) {
					code, err := quotaCreate(f, ctx, kind, fmt.Sprintf("+7700777010%d", i), devices[i], connection)
					results <- result{code, err}
				}(i, kind)
			}
			deadline := time.Now().Add(5 * time.Second)
			waiting := 0
			for time.Now().Before(deadline) {
				if err = f.a.db.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory'`).Scan(&waiting); err != nil {
					t.Fatal(err)
				}
				if waiting == 2 {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			if waiting != 2 {
				t.Fatalf("creators failed to reach serialization barrier: waiting=%d", waiting)
			}
			if _, err = gate.Exec(ctx, `SELECT pg_advisory_unlock(88301)`); err != nil {
				t.Fatal(err)
			}
			accepted, rejected := 0, 0
			for range 2 {
				r := <-results
				if r.code == 201 && r.err == nil {
					accepted++
				} else if r.code == 409 || errors.Is(r.err, errCustomerQuotaReached) {
					rejected++
				} else {
					t.Fatalf("unexpected status=%d err=%v", r.code, r.err)
				}
			}
			if used := quotaUsage(t, f); accepted != 1 || rejected != 1 || used != 2 {
				t.Fatalf("quota not atomic: accepted=%d rejected=%d used=%d limit=2", accepted, rejected, used)
			}
		})
	}
}

func TestCustomerQuotaEntitlementPolicies(t *testing.T) {
	for _, kind := range []string{"api", "guest", "poster"} {
		for _, policy := range []string{"custom-full", "custom-room", "disabled", "expired-subscription", "expired-override", "unlimited", "inherit-plan"} {
			t.Run(kind+"/"+policy, func(t *testing.T) {
				f := newTenantGuestFixture(t)
				connection := quotaConnection(t, f)
				device := quotaDevice(t, f)
				allowed := false
				switch policy {
				case "custom-full":
					quotaOverride(t, f, 1)
				case "custom-room":
					quotaOverride(t, f, 2)
					allowed = true
				case "disabled":
					f.exec(t, `INSERT INTO subscription_overrides(company_id,entitlement_code,enabled,reason) VALUES($1,'customers',false,'synthetic')`, f.companies[0])
				case "expired-subscription":
					f.exec(t, `UPDATE subscriptions SET current_period_ends_at=now()-interval '1 hour' WHERE company_id=$1`, f.companies[0])
				case "expired-override":
					quotaOverride(t, f, 1)
					f.exec(t, `UPDATE subscription_overrides SET valid_until=now()-interval '1 hour' WHERE company_id=$1`, f.companies[0])
					allowed = true
				case "unlimited":
					f.exec(t, `UPDATE plan_entitlements SET limit_value=NULL WHERE plan_code='pro' AND code='customers'`)
					allowed = true
				case "inherit-plan":
					f.exec(t, `INSERT INTO subscription_overrides(company_id,entitlement_code,reason) VALUES($1,'customers','synthetic inherited fields')`, f.companies[0])
					allowed = true
				}
				code, err := quotaCreate(f, t.Context(), kind, "+77007770200", device, connection)
				if allowed {
					if code != 201 || err != nil {
						t.Fatalf("valid entitlement denied: status=%d err=%v", code, err)
					}
				} else {
					if kind == "poster" {
						if err == nil {
							t.Fatalf("invalid entitlement accepted by Poster: %d", code)
						}
					} else if code != 409 {
						t.Fatalf("invalid entitlement status=%d err=%v", code, err)
					}
				}
				want := 1
				if allowed {
					want = 2
				}
				if used := quotaUsage(t, f); used != want {
					t.Fatalf("usage=%d want=%d", used, want)
				}
			})
		}
	}
}

func TestCustomerQuotaRegistrationWelcomeInt32Fallback(t *testing.T) {
	f := newTenantGuestFixture(t)
	device := quotaDevice(t, f)
	f.exec(t, `DELETE FROM loyalty_rules WHERE company_id=$1 AND event_type='customer_registered'`, f.companies[0])
	f.exec(t, `INSERT INTO loyalty_rules(company_id,name,event_type,actions) VALUES($1,'Synthetic overflow','customer_registered','{"type":"credit_points","amount":2147483648}')`, f.companies[0])
	if old := f.a.pointsForEvent(t.Context(), f.companies[0], "customer_registered", 0); old != 0 {
		t.Fatalf("legacy overflow fallback=%d want=0", old)
	}
	code, err := quotaCreate(f, t.Context(), "guest", "+77007770300", device, "")
	if err != nil || code != 201 {
		t.Fatalf("overflow must retain zero-point registration: status=%d err=%v", code, err)
	}
	var correct bool
	if err = f.a.db.QueryRow(t.Context(), `SELECT c.total_points=0
		AND NOT EXISTS(SELECT 1 FROM bonus_ledger l WHERE l.customer_id=c.id AND l.company_id=c.company_id)
		AND EXISTS(SELECT 1 FROM customer_events e WHERE e.customer_id=c.id AND e.company_id=c.company_id AND e.event_type='customer.registered' AND e.properties->>'termsAccepted'='true')
		FROM customers c WHERE c.company_id=$1 AND c.phone='+77007770300'`, f.companies[0]).Scan(&correct); err != nil || !correct {
		t.Fatalf("zero-point registration/consent not preserved: correct=%v err=%v", correct, err)
	}
}
