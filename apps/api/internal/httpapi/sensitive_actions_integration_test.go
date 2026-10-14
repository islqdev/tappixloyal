package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	sensitiveCompany       = "81000000-0000-0000-0000-000000000001"
	sensitiveOtherCompany  = "81000000-0000-0000-0000-000000000002"
	sensitiveActor         = "82000000-0000-0000-0000-000000000001"
	sensitiveEmployee      = "82000000-0000-0000-0000-000000000002"
	sensitiveAdmin         = "82000000-0000-0000-0000-000000000003"
	sensitiveCustomer      = "83000000-0000-0000-0000-000000000001"
	sensitiveOtherCustomer = "83000000-0000-0000-0000-000000000002"
	sensitiveBranch        = "84000000-0000-0000-0000-000000000001"
	sensitiveOtherBranch   = "84000000-0000-0000-0000-000000000002"
	sensitiveApproval      = "85000000-0000-0000-0000-000000000001"
)

// Every writable table is temporary and connection-local, including audit sequences.
func sensitiveFixture(t *testing.T) *api {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated migrated TEST_DATABASE_URL")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 1
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		for _, table := range []string{"companies", "users", "branches", "customers", "subscriptions", "company_modules", "plans_v2", "audit_logs", "bonus_ledger", "bonus_lots", "bonus_lot_redemptions", "company_settings", "customer_events", "integration_jobs", "operation_approvals", "operation_risk_flags"} {
			if _, err := conn.Exec(ctx, "CREATE TEMP TABLE "+table+" (LIKE public."+table+" INCLUDING ALL)"); err != nil {
				return err
			}
		}
		_, err := conn.Exec(ctx, `CREATE TEMP SEQUENCE sensitive_audit_ids;
			ALTER TABLE audit_logs ALTER COLUMN id SET DEFAULT nextval('pg_temp.sensitive_audit_ids');
			ALTER TABLE audit_logs ADD FOREIGN KEY(actor_id) REFERENCES users(id);
			ALTER TABLE audit_logs ADD FOREIGN KEY(company_id) REFERENCES companies(id);
			ALTER TABLE customers ALTER COLUMN customer_code SET DEFAULT '123456'`)
		return err
	}
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	a := &api{db: db}
	sensitiveExec(t, a, `INSERT INTO companies(id,name,slug) VALUES($1,'One','one'),($2,'Two','two')`, sensitiveCompany, sensitiveOtherCompany)
	sensitiveExec(t, a, `INSERT INTO branches(id,company_id,name,address) VALUES($1,$2,'One','Test'),($3,$4,'Two','Test')`, sensitiveBranch, sensitiveCompany, sensitiveOtherBranch, sensitiveOtherCompany)
	sensitiveExec(t, a, `INSERT INTO users(id,company_id,branch_id,first_name,email,password_hash,role) VALUES($1,$2,$3,'Owner','owner@example.test','test','company_owner'),($4,$2,$3,'Staff','staff@example.test','test','employee'),($5,NULL,NULL,'Admin','admin@example.test','test','super_admin')`, sensitiveActor, sensitiveCompany, sensitiveBranch, sensitiveEmployee, sensitiveAdmin)
	sensitiveExec(t, a, `INSERT INTO customers(id,company_id,first_name,phone,total_points) VALUES($1,$2,'One','+77000000001',100),($3,$4,'Two','+77000000002',100)`, sensitiveCustomer, sensitiveCompany, sensitiveOtherCustomer, sensitiveOtherCompany)
	sensitiveExec(t, a, `INSERT INTO plans_v2(code,name,monthly_price,annual_price) VALUES('starter','Start',100,1000)`)
	sensitiveExec(t, a, `INSERT INTO subscriptions(company_id,plan_code,status,amount) VALUES($1,'starter','active',100),($2,'starter','active',100)`, sensitiveCompany, sensitiveOtherCompany)
	sensitiveExec(t, a, `INSERT INTO company_modules(company_id,module_code,enabled) VALUES($1,'core',true),($1,'sms',true),($2,'sms',true)`, sensitiveCompany, sensitiveOtherCompany)
	sensitiveExec(t, a, `INSERT INTO bonus_ledger(id,company_id,customer_id,created_by,operation,amount,balance_after,description,created_at) VALUES('86000000-0000-0000-0000-000000000001',$1,$2,$3,'credit',100,100,'Initial balance',now()-interval '1 day')`, sensitiveCompany, sensitiveCustomer, sensitiveActor)
	sensitiveExec(t, a, `INSERT INTO bonus_lots(company_id,customer_id,source_ledger_id,issued_amount,remaining_amount,monetary_value,status) VALUES($1,$2,'86000000-0000-0000-0000-000000000001',100,100,100,'active')`, sensitiveCompany, sensitiveCustomer)
	sensitiveExec(t, a, `INSERT INTO operation_approvals(id,company_id,customer_id,requested_by,branch_id,operation,amount,reason) VALUES($1,$2,$3,$4,$5,'bonus.credit',20,'Original request')`, sensitiveApproval, sensitiveCompany, sensitiveCustomer, sensitiveEmployee, sensitiveBranch)
	return a
}

func sensitiveExec(t *testing.T, a *api, query string, args ...any) {
	t.Helper()
	if _, err := a.db.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func sensitiveCall(a *api, handler http.HandlerFunc, body map[string]any, id, role string) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(body)
	r := httptest.NewRequest("POST", "/api/v1/test", strings.NewReader(string(raw)))
	r.SetPathValue("id", id)
	r.SetPathValue("code", "starter")
	actor, company := sensitiveActor, sensitiveCompany
	if role == "employee" {
		actor = sensitiveEmployee
	}
	if role == "super_admin" {
		actor, company = sensitiveAdmin, ""
	}
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Subject: actor, CompanyID: company, Role: role}))
	r.Header.Set("X-Actor-ID", sensitiveEmployee)
	r.Header.Set("X-Company-ID", sensitiveOtherCompany)
	r.Header.Set("X-Request-ID", "sensitive-test")
	w := httptest.NewRecorder()
	handler(w, r)
	return w
}

type sensitiveCase struct {
	name, action, entity, id, role string
	status                         int
	body                           map[string]any
	handler                        func(*api) http.HandlerFunc
}

func sensitiveCases() []sensitiveCase {
	return []sensitiveCase{
		{"company status", "platform.company.status_changed", "company", sensitiveCompany, "super_admin", 200, map[string]any{"status": "blocked", "reason": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.adminUpdateCompanyStatus }},
		{"subscription", "platform.subscription.updated", "company", sensitiveCompany, "super_admin", 200, map[string]any{"plan": "Start", "status": "active", "modules": []string{"core", "loyalty"}, "reason": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.adminUpdateSubscription }},
		{"plan", "platform.plan.updated", "plan", "", "super_admin", 200, map[string]any{"name": "New Start", "monthlyPrice": 250, "status": "archived", "reason": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.adminUpdatePlan }},
		{"credit", "loyalty.manual_bonus", "customer", sensitiveCustomer, "company_owner", 201, map[string]any{"operation": "credit", "amount": 10, "description": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.customerBonus }},
		{"debit", "loyalty.manual_bonus", "customer", sensitiveCustomer, "company_owner", 201, map[string]any{"operation": "debit", "amount": 10, "description": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.customerBonus }},
		{"request approval", "loyalty.approval.requested", "operation_approval", sensitiveCustomer, "employee", 202, map[string]any{"operation": "credit", "amount": 10001, "description": "  Valid reason  ", "branchId": sensitiveBranch, "idempotencyKey": "test-request"}, func(a *api) http.HandlerFunc { return a.customerBonus }},
		{"approve", "loyalty.approval.approved", "operation_approval", sensitiveApproval, "company_owner", 200, map[string]any{"decision": "approved", "reason": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.decideOperationApproval }},
		{"reject", "loyalty.approval.rejected", "operation_approval", sensitiveApproval, "company_owner", 200, map[string]any{"decision": "rejected", "reason": "  Valid reason  "}, func(a *api) http.HandlerFunc { return a.decideOperationApproval }},
	}
}

func TestSensitiveActionsPostgresAudit(t *testing.T) {
	for _, tc := range sensitiveCases() {
		t.Run(tc.name, func(t *testing.T) {
			a := sensitiveFixture(t)
			w := sensitiveCall(a, tc.handler(a), tc.body, tc.id, tc.role)
			if w.Code != tc.status {
				t.Fatalf("got %d %s", w.Code, w.Body.String())
			}
			var actor, company, entity, id, requestID string
			var before, after map[string]any
			err := a.db.QueryRow(t.Context(), `SELECT actor_id::text,coalesce(company_id::text,''),entity_type,coalesce(entity_id::text,''),request_id,before_data,after_data FROM audit_logs WHERE action=$1`, tc.action).Scan(&actor, &company, &entity, &id, &requestID, &before, &after)
			if err != nil {
				t.Fatal(err)
			}
			wantActor, wantCompany := sensitiveActor, sensitiveCompany
			if tc.role == "super_admin" {
				wantActor = sensitiveAdmin
			}
			if tc.role == "employee" {
				wantActor = sensitiveEmployee
			}
			if tc.name == "plan" {
				wantCompany = ""
			}
			if actor != wantActor || company != wantCompany || entity != tc.entity || requestID != "sensitive-test" || after["reason"] != "Valid reason" {
				t.Fatalf("incorrect audit: %s %s %s %s %#v", actor, company, entity, requestID, after)
			}
			if tc.name != "request approval" && id != tc.id {
				t.Fatalf("entity id %s", id)
			}
			switch tc.name {
			case "company status":
				if before["status"] != "active" || after["status"] != "blocked" {
					t.Fatalf("status snapshots: %v %v", before, after)
				}
			case "plan":
				if before["monthlyPrice"] != float64(100) || after["monthlyPrice"] != float64(250) || after["code"] != "starter" {
					t.Fatalf("plan snapshots: %v %v", before, after)
				}
			case "subscription":
				if len(before["subscriptions"].([]any)) != 1 || len(after["subscriptions"].([]any)) != 2 {
					t.Fatalf("subscription snapshots: %v %v", before, after)
				}
				if fmt.Sprint(before["modules"]) != "[core sms]" || fmt.Sprint(after["modules"]) != "[core loyalty]" {
					t.Fatalf("module snapshots: %v %v", before, after)
				}
			case "credit", "debit", "approve":
				want := float64(110)
				if tc.name == "debit" {
					want = 90
				}
				if tc.name == "approve" {
					want = 120
				}
				if before["balance"] != float64(100) || after["balanceAfter"] != want {
					t.Fatalf("balance snapshots: %v %v", before, after)
				}
				var balance int
				if err := a.db.QueryRow(t.Context(), `SELECT total_points FROM customers WHERE id=$1`, sensitiveCustomer).Scan(&balance); err != nil || balance != int(want) {
					t.Fatalf("balance=%d err=%v", balance, err)
				}
			case "request approval":
				if before != nil || after["status"] != "pending" {
					t.Fatalf("creation snapshots: %v %v", before, after)
				}
			case "reject":
				if before["status"] != "pending" || after["status"] != "rejected" {
					t.Fatalf("decision snapshots: %v %v", before, after)
				}
			}
			var otherStatus string
			var otherBalance, otherSubscriptions int
			if err := a.db.QueryRow(t.Context(), `SELECT status,(SELECT total_points FROM customers WHERE id=$2),(SELECT count(*) FROM subscriptions WHERE company_id=$1) FROM companies WHERE id=$1`, sensitiveOtherCompany, sensitiveOtherCustomer).Scan(&otherStatus, &otherBalance, &otherSubscriptions); err != nil {
				t.Fatal(err)
			}
			if otherStatus != "active" || otherBalance != 100 || otherSubscriptions != 1 {
				t.Fatal("other tenant changed")
			}
		})
	}
}

func sensitiveSnapshot(t *testing.T, a *api) string {
	t.Helper()
	state := map[string]json.RawMessage{}
	for _, table := range []string{"companies", "customers", "plans_v2", "subscriptions", "company_modules", "bonus_ledger", "bonus_lots", "bonus_lot_redemptions", "customer_events", "integration_jobs", "operation_approvals", "audit_logs"} {
		var raw []byte
		if err := a.db.QueryRow(t.Context(), "SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) FROM "+table+" t").Scan(&raw); err != nil {
			t.Fatal(err)
		}
		state[table] = raw
	}
	raw, _ := json.Marshal(state)
	return string(raw)
}

func TestSensitiveActionsPostgresAuditFailureRollsBack(t *testing.T) {
	for _, tc := range sensitiveCases() {
		t.Run(tc.name, func(t *testing.T) {
			a := sensitiveFixture(t)
			sensitiveExec(t, a, `ALTER TABLE audit_logs ADD CONSTRAINT fail_sensitive_audit CHECK(action='http_request')`)
			before := sensitiveSnapshot(t, a)
			w := sensitiveCall(a, tc.handler(a), tc.body, tc.id, tc.role)
			if w.Code != 500 {
				t.Fatalf("audit failure returned %d %s", w.Code, w.Body.String())
			}
			if after := sensitiveSnapshot(t, a); after != before {
				t.Fatal("audit failure committed mutation or side effects")
			}
		})
	}
}

func TestSensitiveActionsPostgresTenantIsolation(t *testing.T) {
	for _, tc := range []struct {
		name, id string
		body     map[string]any
		approval bool
	}{
		{"foreign customer", sensitiveOtherCustomer, map[string]any{"operation": "credit", "amount": 10, "description": "Valid reason"}, false},
		{"foreign branch", sensitiveCustomer, map[string]any{"operation": "credit", "amount": 10, "description": "Valid reason", "branchId": sensitiveOtherBranch}, false},
		{"foreign approval", sensitiveApproval, map[string]any{"decision": "approved", "reason": "Valid reason"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := sensitiveFixture(t)
			handler := a.customerBonus
			if tc.approval {
				sensitiveExec(t, a, `UPDATE operation_approvals SET company_id=$1 WHERE id=$2`, sensitiveOtherCompany, sensitiveApproval)
				handler = a.decideOperationApproval
			}
			before := sensitiveSnapshot(t, a)
			w := sensitiveCall(a, handler, tc.body, tc.id, "company_owner")
			if w.Code != 404 {
				t.Fatalf("got %d %s", w.Code, w.Body.String())
			}
			if sensitiveSnapshot(t, a) != before {
				t.Fatal("cross-tenant operation mutated data")
			}
		})
	}
}

func TestSensitiveActionsPostgresApprovalReplay(t *testing.T) {
	a := sensitiveFixture(t)
	tc := sensitiveCases()[5]
	w := sensitiveCall(a, a.customerBonus, tc.body, tc.id, tc.role)
	if w.Code != 202 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	before := sensitiveSnapshot(t, a)
	w = sensitiveCall(a, a.customerBonus, tc.body, tc.id, tc.role)
	if w.Code != 202 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if sensitiveSnapshot(t, a) != before {
		t.Fatal("replayed approval request created duplicate audit or mutation")
	}
}

func TestSensitiveAuditListReasonAndIsolation(t *testing.T) {
	a := sensitiveFixture(t)
	sensitiveExec(t, a, `INSERT INTO audit_logs(company_id,actor_id,action,entity_type,before_data,after_data) VALUES
		(NULL,$1,'platform.plan.updated','plan','{"private":"before-secret"}','{"reason":"Catalog correction","private":"after-secret"}'),
		($2,$1,'tenant.action','company',NULL,'{"reason":"Tenant correction"}'),
		($3,$1,'other.action','company',NULL,'{"reason":"Other correction"}'),
		($2,$1,'legacy.action','company',NULL,NULL)`, sensitiveAdmin, sensitiveCompany, sensitiveOtherCompany)
	for _, role := range []string{"super_admin", "company_owner"} {
		w := sensitiveCall(a, a.auditList, nil, "", role)
		if w.Code != 200 {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		var body struct{ Data []map[string]any }
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		want := 4
		if role == "company_owner" {
			want = 2
		}
		if len(body.Data) != want {
			t.Fatalf("%s sees %d records", role, len(body.Data))
		}
		for _, item := range body.Data {
			wantReason := map[string]string{"platform.plan.updated": "Catalog correction", "tenant.action": "Tenant correction", "other.action": "Other correction", "legacy.action": ""}[item["action"].(string)]
			if item["reason"] != wantReason {
				t.Fatalf("missing safe reason: %v", item)
			}
			if len(item) != 9 {
				t.Fatalf("unexpected audit fields: %v", item)
			}
		}
		if strings.Contains(w.Body.String(), "secret") || strings.Contains(w.Body.String(), "before_data") || strings.Contains(w.Body.String(), "after_data") {
			t.Fatal("audit snapshots leaked")
		}
	}
}
