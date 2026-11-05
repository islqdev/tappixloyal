package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type listModulesQueryCounter struct{ selects atomic.Int64 }

func (c *listModulesQueryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if strings.HasPrefix(strings.ToUpper(strings.TrimSpace(data.SQL)), "SELECT") {
		c.selects.Add(1)
	}
	return ctx
}

func (*listModulesQueryCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestListModulesQueryCountStaysConstant(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `UPDATE company_modules SET enabled=false WHERE company_id=$1 AND module_code IN('core','crm','email')`, f.companies[0])
	counter := &listModulesQueryCounter{}
	cfg := f.a.db.Config()
	cfg.ConnConfig.Tracer = counter
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	var originalCount int
	if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM modules`).Scan(&originalCount); err != nil {
		t.Fatal(err)
	}

	for _, extra := range []int{0, 20} {
		if extra > 0 {
			f.exec(t, `INSERT INTO modules(code,name) SELECT 'perf_module_'||n,'Performance module '||n FROM generate_series(1,$1::int) n`, extra)
			f.exec(t, `INSERT INTO company_modules(company_id,module_code,enabled) SELECT $1,code,true FROM modules WHERE code LIKE 'perf_module_%'`, f.companies[0])
		}
		for _, tc := range []struct {
			name, plan, status string
			premium, api       bool
		}{
			{"starter", "starter", "active", false, false},
			{"growth_trial", "growth", "trial", true, false},
			{"pro_past_due", "pro", "past_due", true, true},
			{"legacy_business", "BUSINESS", "active", true, false},
			{"legacy_enterprise", "ENTERPRISE", "active", true, true},
			{"expired", "pro", "expired", false, false},
			{"unknown_plan", "unknown", "active", false, false},
			{"no_subscription", "", "", false, false},
		} {
			t.Run(fmt.Sprintf("%s/extra_%d", tc.name, extra), func(t *testing.T) {
				f.exec(t, `DELETE FROM subscriptions WHERE company_id=$1`, f.companies[0])
				if tc.plan != "" {
					f.exec(t, `INSERT INTO subscriptions(company_id,plan_code,status,amount) VALUES($1,$2,$3,0)`, f.companies[0], tc.plan, tc.status)
				}
				r := httptest.NewRequest(http.MethodGet, "/api/v1/modules", nil)
				r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0]}))
				w := httptest.NewRecorder()
				counter.selects.Store(0)
				(&api{db: db}).listModules(w, r)
				if w.Code != http.StatusOK {
					t.Fatalf("status = %d, want 200: %s", w.Code, w.Body.String())
				}
				var body struct {
					Success bool `json:"success"`
					Data    []struct {
						Code, Name, RequiredPlan string
						Core, Enabled, Available bool
					} `json:"data"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				if !body.Success || len(body.Data) != originalCount+extra {
					t.Fatalf("unexpected catalog: %s", w.Body.String())
				}
				for _, module := range body.Data {
					available, requiredPlan := tc.premium, "Growth"
					switch module.Code {
					case "core", "crm", "loyalty", "reviews":
						available, requiredPlan = true, "Starter"
					case "api":
						available, requiredPlan = tc.api, "Pro"
					}
					enabled := available && module.Code != "crm" && module.Code != "email"
					if module.Available != available || module.Enabled != enabled || module.RequiredPlan != requiredPlan || module.Core != (module.Code == "core") {
						t.Errorf("module %s: got available=%t enabled=%t requiredPlan=%s core=%t; want %t %t %s %t", module.Code, module.Available, module.Enabled, module.RequiredPlan, module.Core, available, enabled, requiredPlan, module.Code == "core")
					}
					if module.Code == "analytics" && module.Name != "Расширенная аналитика" {
						t.Errorf("analytics name = %q", module.Name)
					}
				}
				if got := counter.selects.Load(); got != 2 {
					t.Fatalf("%d modules used %d SELECT queries, want constant 2", len(body.Data), got)
				}
				t.Logf("%d modules: %d SELECT queries", len(body.Data), counter.selects.Load())
			})
		}
	}
}
