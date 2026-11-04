package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestProvisioningQAPeriodAndExplicitLimits(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("PAID_EGRESS_ENABLED", "false")
	create := func(slug, subscription string) *httptest.ResponseRecorder {
		t.Helper()
		body := fmt.Sprintf(`{"company":{"name":"QA cafe","slug":%q,"category":"cafe","currency":"USD"},"owner":{"firstName":"Owner","email":%q,"temporaryPassword":"fixture-password-only"},"subscription":%s,"modules":["loyalty"]}`, slug, slug+"@example.test", subscription)
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Subject: f.owners[0], Role: "super_admin"}))
		w := httptest.NewRecorder()
		f.a.adminProvisionCompany(w, r)
		return w
	}
	t.Run("paid month does not inherit hidden trial days", func(t *testing.T) {
		w := create("qa-paid-month", `{"plan":"growth","status":"active","startDate":"2030-04-01","trialDays":7}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("create: %d %s", w.Code, w.Body.String())
		}
		var end time.Time
		if err := f.a.db.QueryRow(t.Context(), `SELECT current_period_ends_at FROM subscriptions WHERE company_id=(SELECT id FROM companies WHERE slug='qa-paid-month')`).Scan(&end); err != nil {
			t.Fatal(err)
		}
		if want := time.Date(2030, 5, 1, 0, 0, 0, 0, time.UTC); !end.Equal(want) {
			t.Fatalf("paid period ends %v, want %v", end, want)
		}
	})
	t.Run("subscription price keeps catalog currency", func(t *testing.T) {
		w := create("qa-plan-currency", `{"plan":"growth","status":"active"}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("create: %d %s", w.Code, w.Body.String())
		}
		var companyCurrency, subscriptionCurrency, catalogCurrency string
		var amount, catalogAmount float64
		if err := f.a.db.QueryRow(t.Context(), `SELECT c.currency,s.currency,p.currency,s.amount,p.monthly_price FROM companies c JOIN subscriptions s ON s.company_id=c.id JOIN plans_v2 p ON p.code=s.plan_code WHERE c.slug='qa-plan-currency'`).Scan(&companyCurrency, &subscriptionCurrency, &catalogCurrency, &amount, &catalogAmount); err != nil {
			t.Fatal(err)
		}
		if companyCurrency != "USD" || subscriptionCurrency != catalogCurrency || amount != catalogAmount {
			t.Fatalf("company=%s subscription=%s %v catalog=%s %v", companyCurrency, subscriptionCurrency, amount, catalogCurrency, catalogAmount)
		}
	})
	t.Run("omitted limits inherit catalog", func(t *testing.T) {
		w := create("qa-inherited-limits", `{"plan":"growth","status":"trial"}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("create: %d %s", w.Code, w.Body.String())
		}
		var count int
		if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM subscription_overrides WHERE company_id=(SELECT id FROM companies WHERE slug='qa-inherited-limits')`).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Fatalf("unexpected overrides: %d", count)
		}
	})
	t.Run("explicit zero messages disables quota", func(t *testing.T) {
		w := create("qa-custom-limits", `{"plan":"growth","status":"trial","customerLimit":123,"messageLimit":0}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("create: %d %s", w.Code, w.Body.String())
		}
		var enabled bool
		var limit int
		if err := f.a.db.QueryRow(t.Context(), `SELECT enabled,limit_value FROM subscription_overrides WHERE company_id=(SELECT id FROM companies WHERE slug='qa-custom-limits') AND entitlement_code='messages_monthly'`).Scan(&enabled, &limit); err != nil {
			t.Fatal(err)
		}
		if enabled || limit != 0 {
			t.Fatalf("zero quota: enabled=%v limit=%d", enabled, limit)
		}
		if err := f.a.db.QueryRow(t.Context(), `SELECT limit_value FROM subscription_overrides WHERE company_id=(SELECT id FROM companies WHERE slug='qa-custom-limits') AND entitlement_code='customers'`).Scan(&limit); err != nil {
			t.Fatal(err)
		}
		if limit != 123 {
			t.Fatalf("custom customer limit = %d", limit)
		}
	})
	for i, subscription := range []string{
		`{"plan":"growth","customerLimit":0}`, `{"plan":"growth","staffLimit":-1}`,
		`{"plan":"growth","smartLinkLimit":0}`, `{"plan":"growth","messageLimit":-1}`,
	} {
		t.Run(fmt.Sprintf("reject invalid custom limit %d", i), func(t *testing.T) {
			slug := fmt.Sprintf("qa-invalid-limit-%d", i)
			w := create(slug, subscription)
			if w.Code != http.StatusUnprocessableEntity {
				t.Fatalf("invalid limit: %d", w.Code)
			}
			var count int
			if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM companies WHERE slug=$1`, slug).Scan(&count); err != nil {
				t.Fatal(err)
			}
			if count != 0 {
				t.Fatal("invalid provisioning created a company")
			}
		})
	}
}
