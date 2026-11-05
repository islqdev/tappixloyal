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

type workspaceContextQueryCounter struct {
	selects atomic.Int64
}

func (c *workspaceContextQueryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if strings.HasPrefix(strings.TrimSpace(strings.ToUpper(data.SQL)), "SELECT") {
		c.selects.Add(1)
	}
	return ctx
}

func (*workspaceContextQueryCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {
}

func TestWorkspaceContextLoadsIdentityAndWorkspacesInOneQuery(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `INSERT INTO company_memberships(company_id,user_id,role) VALUES($1,$2,'owner')`, f.companies[1], f.owners[0])
	if unauthenticated := f.call(http.MethodGet, "/api/v1/session/context", "", "", ""); unauthenticated.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d, want 401", unauthenticated.Code)
	}
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	if routed := f.call(http.MethodGet, "/api/v1/session/context", token, "", ""); routed.Code != http.StatusOK {
		t.Fatalf("routed status = %d, want 200: %s", routed.Code, routed.Body.String())
	}
	counter := &workspaceContextQueryCounter{}
	cfg := f.a.db.Config()
	cfg.ConnConfig.Tracer = counter
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)

	r := httptest.NewRequest(http.MethodGet, "/api/v1/session/context", nil)
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{
		Subject:   f.owners[0],
		CompanyID: f.companies[0],
		Role:      "company_owner",
		Audience:  "business",
	}))
	w := httptest.NewRecorder()
	(&api{db: db}).workspaceContext(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", w.Code, w.Body.String())
	}
	var body struct {
		Success bool `json:"success"`
		Data    struct {
			Identity struct {
				CompanyID string `json:"companyId"`
				Role      string `json:"role"`
				FirstName string `json:"firstName"`
			} `json:"identity"`
			Workspaces []struct {
				ID      string `json:"id"`
				Current bool   `json:"current"`
			} `json:"workspaces"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.Success || body.Data.Identity.CompanyID != f.companies[0] || body.Data.Identity.Role != "company_owner" || body.Data.Identity.FirstName != "Fixture" {
		t.Fatalf("unexpected identity: %s", w.Body.String())
	}
	if len(body.Data.Workspaces) != 2 {
		t.Fatalf("workspaces = %d, want 2: %s", len(body.Data.Workspaces), w.Body.String())
	}
	current := 0
	for _, workspace := range body.Data.Workspaces {
		if workspace.Current {
			current++
			if workspace.ID != f.companies[0] {
				t.Fatalf("current workspace = %s, want %s", workspace.ID, f.companies[0])
			}
		}
	}
	if current != 1 {
		t.Fatalf("current workspace markers = %d, want 1", current)
	}
	if got := counter.selects.Load(); got != 1 {
		t.Fatalf("session context used %d SELECT queries, want 1", got)
	}
}

func TestWorkspaceContextUsesSupportSessionCompanyInsteadOfActorMemberships(t *testing.T) {
	f := newTenantGuestFixture(t)
	counter := &workspaceContextQueryCounter{}
	cfg := f.a.db.Config()
	cfg.ConnConfig.Tracer = counter
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)

	r := httptest.NewRequest(http.MethodGet, "/api/v1/session/context", nil)
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{
		Subject:          f.owners[1],
		CompanyID:        f.companies[0],
		Role:             "company_owner",
		Audience:         "support",
		SupportSessionID: "support-session",
	}))
	w := httptest.NewRecorder()
	(&api{db: db}).workspaceContext(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", w.Code, w.Body.String())
	}
	var body struct {
		Data struct {
			Identity struct {
				CompanyID string `json:"companyId"`
				Audience  string `json:"aud"`
			} `json:"identity"`
			Workspaces []struct {
				ID      string `json:"id"`
				Role    string `json:"role"`
				Current bool   `json:"current"`
			} `json:"workspaces"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Data.Identity.CompanyID != f.companies[0] || body.Data.Identity.Audience != "support" {
		t.Fatalf("unexpected support identity: %s", w.Body.String())
	}
	if len(body.Data.Workspaces) != 1 || body.Data.Workspaces[0].ID != f.companies[0] || !body.Data.Workspaces[0].Current || body.Data.Workspaces[0].Role != "company_owner" {
		t.Fatalf("unexpected support workspace: %s", w.Body.String())
	}
	if got := counter.selects.Load(); got != 1 {
		t.Fatalf("support session context used %d SELECT queries, want 1", got)
	}
}
