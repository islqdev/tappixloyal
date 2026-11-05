package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func adminCompanyOverviewDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	db := adminActivityDB(t)
	for _, table := range []string{"subscriptions", "company_settings", "reward_rules", "reward_definitions", "loyalty_rules", "support_requests", "audit_logs", "marketing_campaigns", "campaign_recipients"} {
		dashboardExec(t, db, "CREATE TEMP TABLE "+table+" (LIKE public."+table+" INCLUDING DEFAULTS)")
	}
	// LIKE copies the public bigserial default; never advance that public sequence.
	dashboardExec(t, db, "CREATE TEMP SEQUENCE overview_audit_id")
	dashboardExec(t, db, "ALTER TABLE audit_logs ALTER COLUMN id SET DEFAULT nextval('overview_audit_id')")
	return db
}

func TestAdminAttentionPostgresSearchAndPagination(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	adminActivityFixtures(t, db)
	dashboardExec(t, db, `INSERT INTO companies(name,slug) SELECT 'Company '||n,'company-'||n FROM generate_series(1,30) n`)
	for _, tc := range []struct {
		query        string
		total, items int
	}{
		{"limit=1", 32, 1},
		{"q=salon&limit=1", 1, 1},
		{"q=OWNER%40EXAMPLE.TEST&limit=1", 1, 1},
		{"q=company-&limit=25&offset=25", 30, 5},
		{"q=salon&reason=no_visit", 0, 0},
		{"reason=no_visit&limit=25", 30, 25},
		{"reason=program_missing&offset=100", 32, 0},
		{"reason=subscription_expiring", 0, 0},
		{"q=%27%20OR%201%3D1--", 0, 0},
		{"q=%25", 0, 0},
	} {
		w := httptest.NewRecorder()
		(&api{db: db}).adminAttention(w, httptest.NewRequest("GET", "/?"+tc.query, nil))
		var body struct {
			Data struct {
				Total, Limit, Offset int
				Items                []any
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != 200 || body.Data.Total != tc.total || len(body.Data.Items) != tc.items || body.Data.Limit < 1 || body.Data.Items == nil {
			t.Fatalf("%s: %d %s", tc.query, w.Code, w.Body.String())
		}
	}
}

func TestAdminCompanyOverviewPostgresReadiness(t *testing.T) {
	for _, tc := range []struct {
		name, portal                                               string
		bound, active, deleted, exhausted, flat, expiredFlat, want bool
	}{
		{name: "empty", portal: `{}`},
		{name: "points absent", portal: `{"loyaltyMode":"points"}`},
		{name: "points cashback", portal: `{"loyaltyMode":"points","cashbackPercent":5}`, want: true},
		{name: "points zero", portal: `{"loyaltyMode":"points","cashbackPercent":0}`},
		{name: "points invalid string", portal: `{"loyaltyMode":"points","cashbackPercent":"5"}`},
		{name: "points above maximum", portal: `{"loyaltyMode":"points","cashbackPercent":51}`},
		{name: "points flat", portal: `{"loyaltyMode":"points"}`, flat: true, want: true},
		{name: "points expired flat", portal: `{"loyaltyMode":"points"}`, flat: true, expiredFlat: true},
		{name: "legacy flat", portal: `{}`, flat: true, want: true},
		{name: "discount empty", portal: `{"loyaltyMode":"discount"}`},
		{name: "discount zero", portal: `{"loyaltyMode":"discount","discountValue":0}`},
		{name: "discount fixed", portal: `{"loyaltyMode":"discount","discountValue":10}`, want: true},
		{name: "discount progressive", portal: `{"loyaltyMode":"discount","discountStart":3}`, want: true},
		{name: "discount invalid string", portal: `{"loyaltyMode":"discount","discountValue":"10"}`},
		{name: "discount ignores flat", portal: `{"loyaltyMode":"discount"}`, flat: true},
		{name: "stamps unbound", portal: `{"loyaltyMode":"stamps"}`, active: true},
		{name: "stamps active", portal: `{"loyaltyMode":"stamps"}`, bound: true, active: true, want: true},
		{name: "stamps inactive", portal: `{"loyaltyMode":"stamps"}`, bound: true},
		{name: "stamps deleted", portal: `{"loyaltyMode":"stamps"}`, bound: true, active: true, deleted: true},
		{name: "stamps exhausted", portal: `{"loyaltyMode":"stamps"}`, bound: true, active: true, exhausted: true},
		{name: "stamps ignores cashback", portal: `{"loyaltyMode":"stamps","cashbackPercent":5}`},
		{name: "unknown mode", portal: `{"loyaltyMode":"unknown","cashbackPercent":5}`, flat: true, active: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := adminCompanyOverviewDB(t)
			adminActivityFixtures(t, db)
			dashboardExec(t, db, `INSERT INTO reward_definitions(id,company_id,name,is_active,deleted_at,inventory_total,inventory_issued)
			 VALUES('a1000000-0000-0000-0000-000000000001',$1,'Reward',$2,CASE WHEN $3 THEN now() ELSE NULL END,CASE WHEN $4 THEN 1 ELSE NULL END,1)`, dashboardTenant, tc.active, tc.deleted, tc.exhausted)
			dashboardExec(t, db, `INSERT INTO reward_rules(id,company_id,definition_id,event_type,threshold,is_active)
			 VALUES('a2000000-0000-0000-0000-000000000001',$1,'a1000000-0000-0000-0000-000000000001','visit_created',6,$2)`, dashboardTenant, tc.active)
			dashboardExec(t, db, `INSERT INTO company_settings(company_id,branding,loyalty_reward_definition_id,loyalty_reward_rule_id)
			 VALUES($1,jsonb_build_object('guestPortal',$2::jsonb),CASE WHEN $3 THEN 'a1000000-0000-0000-0000-000000000001'::uuid END,
			 CASE WHEN $3 THEN 'a2000000-0000-0000-0000-000000000001'::uuid END)`, dashboardTenant, tc.portal, tc.bound)
			if tc.flat {
				dashboardExec(t, db, `INSERT INTO loyalty_rules(company_id,name,event_type,actions,ends_at) VALUES($1,'Points','visit_created','{"amount":20}',CASE WHEN $2 THEN now()-interval '1 hour' END)`, dashboardTenant, tc.expiredFlat)
			}
			data := adminCompanyOverviewRequest(t, &api{db: db}, dashboardTenant, 200)
			if got := data["setup"].(map[string]any)["programConfigured"]; got != tc.want {
				t.Fatalf("configured=%v want %v", got, tc.want)
			}
			w := httptest.NewRecorder()
			(&api{db: db}).adminAttention(w, httptest.NewRequest("GET", "/?q=coffee&reason=program_missing", nil))
			var body struct{ Data struct{ Total int } }
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			wantTotal := 1
			if tc.want {
				wantTotal = 0
			}
			if w.Code != 200 || body.Data.Total != wantTotal {
				t.Fatalf("readiness disagrees: %s", w.Body.String())
			}
		})
	}
}

func TestAdminCompanyOverviewPostgresBoundedHistoryAndCampaigns(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	adminActivityFixtures(t, db)
	dashboardExec(t, db, `INSERT INTO branches(id,company_id,name,address) VALUES($1,$2,'Main','Test')`, dashboardBranchA, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO visits(company_id,customer_id,branch_id,created_at) SELECT $1,$2,$3,now()-n*interval '1 minute' FROM generate_series(1,12) n`, dashboardTenant, dashboardCustomer, dashboardBranchA)
	dashboardExec(t, db, `INSERT INTO support_requests(company_id,category,subject,message,created_at) SELECT $1,'other','Support '||n,'Message',now()-n*interval '1 minute' FROM generate_series(1,12) n`, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO support_requests(company_id,category,subject,message) VALUES($1,'other','OTHER TENANT','Secret')`, dashboardOtherTenant)
	dashboardExec(t, db, `INSERT INTO audit_logs(company_id,actor_id,action,entity_type,entity_id,after_data,created_at)
	 SELECT $1,(SELECT id FROM users LIMIT 1),'event.'||n,'company',$1,jsonb_build_object('reason','Reason '||n,'passwordHash','DO NOT RETURN'),now()-n*interval '1 minute' FROM generate_series(1,22) n`, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO audit_logs(company_id,action,entity_type,entity_id,after_data) VALUES(NULL,'platform.event','company',$1,'{"details":{"reason":"Nested reason"}}'),($2,'other.event','company',$2,'{}')`, dashboardTenant, dashboardOtherTenant)
	dashboardExec(t, db, `INSERT INTO marketing_campaigns(id,company_id,name,subject,body,segment,status,created_at)
	 VALUES('a3000000-0000-0000-0000-000000000001',$1,'Observed','Subject','Body','all','sent',now()-interval '1 minute')`, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO marketing_campaigns(company_id,name,subject,body,segment,created_at)
	 SELECT $1,'Older '||n,'Subject','Body','all',now()-n*interval '1 hour' FROM generate_series(1,11) n`, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO marketing_campaigns(company_id,name,subject,body,segment) VALUES($1,'OTHER TENANT','Subject','Body','all')`, dashboardOtherTenant)
	sentAt := time.Now().Add(-10 * 24 * time.Hour).Truncate(time.Microsecond)
	dashboardExec(t, db, `INSERT INTO campaign_recipients(company_id,campaign_id,customer_id,recipient,status,sent_at)
	 VALUES($1,'a3000000-0000-0000-0000-000000000001',$2,'guest@example.test','sent',$3)`, dashboardTenant, dashboardCustomer, sentAt)
	dashboardExec(t, db, `INSERT INTO campaign_recipients(company_id,campaign_id,customer_id,recipient,status,experiment_group)
	 VALUES($1,'a3000000-0000-0000-0000-000000000001','94000000-0000-0000-0000-000000000002','control@example.test','holdout','holdout'),
	 ($1,'a3000000-0000-0000-0000-000000000001',gen_random_uuid(),'failed@example.test','failed','treatment'),
	 ($1,'a3000000-0000-0000-0000-000000000001',gen_random_uuid(),'queued@example.test','queued','treatment')`, dashboardTenant)
	for _, tc := range []struct {
		at       time.Time
		reversed bool
	}{
		{sentAt, false}, {sentAt.Add(7*24*time.Hour - time.Microsecond), false},
		{sentAt.Add(7 * 24 * time.Hour), false}, {sentAt.Add(-time.Microsecond), false}, {sentAt.Add(time.Hour), true},
	} {
		var reversed any
		if tc.reversed {
			reversed = sentAt
		}
		dashboardExec(t, db, `INSERT INTO visits(company_id,customer_id,branch_id,created_at,reversed_at) VALUES($1,$2,$3,$4,$5)`, dashboardTenant, dashboardCustomer, dashboardBranchA, tc.at, reversed)
	}
	data := adminCompanyOverviewRequest(t, &api{db: db}, dashboardTenant, 200)
	if data["metrics"].(map[string]any)["branches"] != float64(1) {
		t.Fatal("branch count missing from company overview")
	}
	if got := len(data["capacity"].([]any)); got != 5 {
		t.Fatalf("capacity items=%d want 5", got)
	}
	for key, want := range map[string]int{"recentVisits": 10, "supportRequests": 10, "audit": 20, "campaigns": 10} {
		if got := len(data[key].([]any)); got != want {
			t.Fatalf("%s=%d want %d", key, got, want)
		}
	}
	audit := data["audit"].([]any)
	if audit[0].(map[string]any)["reason"] != "Nested reason" || audit[1].(map[string]any)["reason"] != "Reason 1" {
		t.Fatalf("audit order/reasons: %+v", audit)
	}
	campaign := data["campaigns"].([]any)[0].(map[string]any)
	for key, want := range map[string]float64{"recipients": 4, "treatmentRecipients": 3, "controlRecipients": 1, "failedRecipients": 1, "sentRecipients": 1, "uniqueVisitors": 1, "visits": 2, "windowDays": 7} {
		if campaign[key] != want {
			t.Fatalf("campaign %s=%v want %v", key, campaign[key], want)
		}
	}
	var sent, visitors, visits int
	if err := db.QueryRow(t.Context(), campaignVisitsSQL, dashboardTenant, "a3000000-0000-0000-0000-000000000001", 7).Scan(&sent, &visitors, &visits); err != nil {
		t.Fatal(err)
	}
	if sent != 1 || visitors != 1 || visits != 2 {
		t.Fatalf("canonical campaign semantics: %d %d %d", sent, visitors, visits)
	}
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"OTHER TENANT", "DO NOT RETURN", "passwordHash", "opened", "opens"} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("unexpected payload value %s", forbidden)
		}
	}
}

func TestAdminCompanyOverviewPostgresDatabaseFailures(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	adminActivityFixtures(t, db)
	dashboardExec(t, db, `ALTER TABLE subscriptions RENAME COLUMN company_id TO unavailable`)
	a := &api{db: db}
	adminCompanyOverviewRequest(t, a, dashboardTenant, 500)
	w := httptest.NewRecorder()
	a.adminAttention(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 500 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("attention failure: %d %s", w.Code, w.Body.String())
	}
}

func TestAdminCompanyOverviewPostgresCancellation(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	a := &api{db: db}
	for _, handler := range []http.HandlerFunc{a.adminAttention, a.adminCompanyOverview} {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		r := httptest.NewRequest("GET", "/", nil).WithContext(ctx)
		r.SetPathValue("id", dashboardTenant)
		w := httptest.NewRecorder()
		handler(w, r)
		if w.Code != 500 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("cancelled: %d %s", w.Code, w.Body.String())
		}
	}
}

func TestAdminCompanyOverviewPostgresSubscriptionAndMembershipChanges(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	adminActivityFixtures(t, db)
	a := &api{db: db}
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,starts_at,created_at,current_period_ends_at) VALUES
	 ($1,'old','expired',now()-interval '30 days',now()-interval '30 days',now()-interval '1 day'),
	 ($1,'current','active',now()-interval '10 days',now()-interval '10 days',now()+interval '30 days'),
	 ($1,'recent cancelled','cancelled',now()-interval '1 day',now()-interval '1 day',now()-interval '1 hour')`, dashboardTenant)
	data := adminCompanyOverviewRequest(t, a, dashboardTenant, 200)
	if data["subscription"].(map[string]any)["planCode"] != "current" {
		t.Fatal("current subscription lost to historical row")
	}
	if len(data["owners"].([]any)) != 1 {
		t.Fatal("legacy owner fallback missing")
	}
	dashboardExec(t, db, `INSERT INTO company_memberships(company_id,user_id,role,status) SELECT $1,id,'staff','active' FROM users`, dashboardTenant)
	if len(adminCompanyOverviewRequest(t, a, dashboardTenant, 200)["owners"].([]any)) != 0 {
		t.Fatal("membership demotion ignored")
	}
	dashboardExec(t, db, `UPDATE company_memberships SET role='owner',status='suspended'`)
	owners := adminCompanyOverviewRequest(t, a, dashboardTenant, 200)["owners"].([]any)
	if len(owners) != 1 || owners[0].(map[string]any)["status"] != "blocked" {
		t.Fatal("suspended owner contact lost or duplicated")
	}
	dashboardExec(t, db, `UPDATE users SET deleted_at=now()`)
	data = adminCompanyOverviewRequest(t, a, dashboardTenant, 200)
	if len(data["owners"].([]any)) != 0 || data["metrics"].(map[string]any)["staff"] != float64(0) {
		t.Fatal("deleted user counted")
	}
	dashboardExec(t, db, `UPDATE customers SET deleted_at=now() WHERE id=$1`, dashboardCustomer)
	data = adminCompanyOverviewRequest(t, a, dashboardTenant, 200)
	if data["recentVisits"].([]any)[0].(map[string]any)["customerName"] != nil || data["metrics"].(map[string]any)["guests"] != float64(1) {
		t.Fatal("deleted guest exposed or counted")
	}
	dashboardExec(t, db, `DELETE FROM subscriptions WHERE status='active'`)
	data = adminCompanyOverviewRequest(t, a, dashboardTenant, 200)
	if data["subscription"].(map[string]any)["planCode"] != "recent cancelled" {
		t.Fatal("latest historical subscription missing")
	}
}

func TestAdminCompanyOverviewPostgresDeadline(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	conn, err := db.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Release)
	a := &api{db: db}
	// Occupy the only connection: both handlers must stop waiting on their own deadline.
	for name, handler := range map[string]http.HandlerFunc{"attention": a.adminAttention, "overview": a.adminCompanyOverview} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := httptest.NewRequest("GET", "/", nil)
			r.SetPathValue("id", dashboardTenant)
			w := httptest.NewRecorder()
			start := time.Now()
			handler(w, r)
			if w.Code != 500 || time.Since(start) > 7*time.Second {
				t.Fatalf("unbounded/false-success wait: %d after %v", w.Code, time.Since(start))
			}
		})
	}
}

func adminCompanyOverviewRequest(t *testing.T, a *api, id string, want int) map[string]any {
	t.Helper()
	r := httptest.NewRequest("GET", "/admin/companies/"+id+"/overview", nil)
	r.SetPathValue("id", id)
	w := httptest.NewRecorder()
	a.adminCompanyOverview(w, r)
	if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("overview: %d %s, want %d", w.Code, w.Body.String(), want)
	}
	var body struct{ Data map[string]any }
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.Data
}

func TestAdminCompanyOverviewPostgres(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	f := adminActivityFixtures(t, db)
	t.Setenv("SMTP_HOST", "mailpit")
	dashboardExec(t, db, `UPDATE users SET phone='+77001234567'`)
	dashboardExec(t, db, `INSERT INTO company_memberships(company_id,user_id,role) SELECT $1,id,'owner' FROM users`, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO company_memberships(company_id,user_id,role) SELECT $1,id,'manager' FROM users`, dashboardOtherTenant)
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,current_period_ends_at) VALUES($1,'start','active',$2)`, dashboardTenant, f.AsOf.Add(3*24*time.Hour))
	a := &api{db: db}
	data := adminCompanyOverviewRequest(t, a, dashboardTenant, 200)
	if data["emailTransport"] != "test" {
		t.Fatalf("transport: %+v", data["emailTransport"])
	}
	t.Setenv("SMTP_HOST", "smtp.example.test")
	if adminCompanyOverviewRequest(t, a, dashboardTenant, 200)["emailTransport"] != "external" {
		t.Fatal("external transport missing")
	}
	company := data["company"].(map[string]any)
	if company["id"] != dashboardTenant || company["name"] != "Coffee" || company["createdAt"] == nil {
		t.Fatalf("company: %+v", company)
	}
	owners := data["owners"].([]any)
	if len(owners) != 1 || owners[0].(map[string]any)["phone"] != "+77001234567" {
		t.Fatalf("owners: %+v", owners)
	}
	metrics := data["metrics"].(map[string]any)
	if metrics["guests"] != float64(2) || metrics["staff"] != float64(1) || metrics["visitsToday"] != float64(2) {
		t.Fatalf("metrics: %+v", metrics)
	}
	setup := data["setup"].(map[string]any)
	if setup["programConfigured"] != false || setup["hasVisit"] != true {
		t.Fatalf("setup: %+v", setup)
	}
	if len(data["recentVisits"].([]any)) != 3 || data["subscription"].(map[string]any)["planCode"] != "start" {
		t.Fatalf("visits/subscription: %+v", data)
	}
	for _, key := range []string{"supportRequests", "audit", "campaigns"} {
		if entries, ok := data[key].([]any); !ok || len(entries) != 0 {
			t.Fatalf("%s not empty array: %+v", key, data[key])
		}
	}
	other := adminCompanyOverviewRequest(t, a, dashboardOtherTenant, 200)
	if other["subscription"] != nil || len(other["owners"].([]any)) != 0 || other["metrics"].(map[string]any)["guests"] != float64(0) {
		t.Fatalf("other tenant: %+v", other)
	}
	dashboardExec(t, db, `UPDATE companies SET deleted_at=now() WHERE id=$1`, dashboardTenant)
	adminCompanyOverviewRequest(t, a, dashboardTenant, 404)
	adminCompanyOverviewRequest(t, a, "91000000-0000-0000-0000-000000000099", 404)
}

func TestAdminAttentionPostgresDatesAndOwners(t *testing.T) {
	db := adminCompanyOverviewDB(t)
	f := adminActivityFixtures(t, db)
	f.AsOf = f.AsOf.Truncate(time.Microsecond)
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,current_period_ends_at) VALUES($1,'start','active',$2)`, dashboardTenant, f.AsOf.Add(7*24*time.Hour))
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,current_period_ends_at) VALUES($1,'old','expired',$2)`, dashboardOtherTenant, f.AsOf.Add(-time.Hour))
	for _, table := range []string{"companies", "users", "subscriptions"} {
		dashboardExec(t, db, "UPDATE "+table+" SET created_at=$1", f.Start)
	}
	dashboardExec(t, db, `UPDATE subscriptions SET starts_at=$1`, f.Start)
	read := func() []map[string]any {
		t.Helper()
		var raw []byte
		if err := db.QueryRow(t.Context(), adminAttentionSQL, "", f.AsOf, 100, 0, "", "").Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var data struct{ Items []map[string]any }
		if err := json.Unmarshal(raw, &data); err != nil {
			t.Fatal(err)
		}
		return data.Items
	}
	items := read()
	if len(items) != 2 || items[0]["ownerEmail"] != "owner@example.test" || items[1]["ownerName"] != nil {
		t.Fatalf("items: %+v", items)
	}
	has := func(item map[string]any, reason string) bool {
		for _, value := range item["reasons"].([]any) {
			if value == reason {
				return true
			}
		}
		return false
	}
	if !has(items[0], "subscription_expiring") || has(items[0], "no_visit") || !has(items[1], "subscription_expired") {
		t.Fatalf("reasons: %+v", items)
	}
	dashboardExec(t, db, `UPDATE subscriptions SET current_period_ends_at=$2 WHERE company_id=$1`, dashboardTenant, f.AsOf.Add(7*24*time.Hour+time.Microsecond))
	if has(read()[0], "subscription_expiring") {
		t.Fatal("beyond seven days included")
	}
	dashboardExec(t, db, `UPDATE subscriptions SET current_period_ends_at=$2 WHERE company_id=$1`, dashboardTenant, f.AsOf)
	if !has(read()[0], "subscription_expired") {
		t.Fatal("exact expiry omitted")
	}
	dashboardExec(t, db, `UPDATE subscriptions SET current_period_ends_at=NULL WHERE company_id=$1`, dashboardTenant)
	if has(read()[0], "subscription_expired") || read()[0]["subscriptionEndsAt"] != nil {
		t.Fatal("invented expiry")
	}
	dashboardExec(t, db, `UPDATE visits SET reversed_at=now() WHERE company_id=$1`, dashboardTenant)
	if !has(read()[0], "no_visit") {
		t.Fatal("reversed visits qualify")
	}
	dashboardExec(t, db, `UPDATE companies SET deleted_at=now() WHERE id=$1`, dashboardOtherTenant)
	w := httptest.NewRecorder()
	(&api{db: db}).adminAttention(w, httptest.NewRequest("GET", "/?limit=1&offset=1", nil))
	var body struct {
		Data struct {
			Items []any
			AsOf  string
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || len(body.Data.Items) != 0 || body.Data.Items == nil || body.Data.AsOf == "" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("page: %d %s", w.Code, w.Body.String())
	}
}
