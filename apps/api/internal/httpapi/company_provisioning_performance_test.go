package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type adminPlansQueryCounter struct {
	count atomic.Int64
}

func (c *adminPlansQueryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if strings.Contains(data.SQL, "plans_v2") || strings.Contains(data.SQL, "plan_entitlements") {
		c.count.Add(1)
	}
	return ctx
}

func (*adminPlansQueryCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestAdminPlansLoadsCatalogAndEntitlementsInOneQuery(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `INSERT INTO plans_v2(code,name,monthly_price) VALUES('bare','Bare',12345)`)
	counter := &adminPlansQueryCounter{}
	cfg := f.a.db.Config()
	cfg.ConnConfig.Tracer = counter
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)

	w := httptest.NewRecorder()
	(&api{db: db}).adminPlans(w, httptest.NewRequest(http.MethodGet, "/api/v1/admin/plans", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", w.Code, w.Body.String())
	}
	var body struct {
		Success bool `json:"success"`
		Data    []struct {
			Code         string `json:"code"`
			Entitlements map[string]struct {
				Enabled bool `json:"enabled"`
				Limit   *int `json:"limit"`
			} `json:"entitlements"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.Success || len(body.Data) < 4 {
		t.Fatalf("unexpected plan catalog: %s", w.Body.String())
	}
	var growthCustomers *int
	bareEntitlements := -1
	for _, plan := range body.Data {
		if plan.Code == "growth" {
			growthCustomers = plan.Entitlements["customers"].Limit
		}
		if plan.Code == "bare" {
			bareEntitlements = len(plan.Entitlements)
		}
	}
	if growthCustomers == nil || *growthCustomers != 5000 {
		t.Fatalf("growth customer entitlement = %v, want 5000", growthCustomers)
	}
	if bareEntitlements != 0 {
		t.Fatalf("plan without entitlements returned %d entries, want 0", bareEntitlements)
	}
	if got := counter.count.Load(); got != 1 {
		t.Fatalf("plan catalog used %d SQL queries, want 1", got)
	}
}
