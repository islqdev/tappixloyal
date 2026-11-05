package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

type capacityTestItem struct {
	Code, State, Source string
	Enabled             bool
	Used                int
	Limit, Remaining    *int
	OverrideEndsAt      *time.Time
	Period              *struct {
		From, To time.Time
		Timezone string
	}
}

type capacityTestResponse struct {
	AsOf               time.Time
	SubscriptionStatus string
	ReadOnly           bool
	Items              []capacityTestItem
}

func capacityRead(t *testing.T, f *tenantGuestFixture, token string) capacityTestResponse {
	t.Helper()
	w := f.call("GET", "/api/v1/subscription/capacity?companyId="+f.companies[1], token, f.customers[1], "")
	tenantGuestStatus(t, w, http.StatusOK)
	if w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "Internal reason not public") {
		t.Fatal("capacity response must be uncached and omit internal override reasons")
	}
	var out struct{ Data capacityTestResponse }
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Data.AsOf.IsZero() || len(out.Data.Items) != 5 {
		t.Fatalf("missing capacity snapshot: %s", w.Body.String())
	}
	return out.Data
}

func capacityItem(t *testing.T, out capacityTestResponse, code string) capacityTestItem {
	t.Helper()
	for _, item := range out.Items {
		if item.Code == code {
			return item
		}
	}
	t.Fatalf("missing %s", code)
	return capacityTestItem{}
}

func TestSubscriptionCapacityUsageAndTenantIsolation(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	f.exec(t, `INSERT INTO subscription_overrides(company_id,entitlement_code,enabled,limit_value,reason) VALUES($1,'customers',true,999999,'Foreign override')`, f.companies[1])
	f.exec(t, `UPDATE users SET status='blocked' WHERE id=$1`, f.staff[0])
	f.exec(t, `INSERT INTO customers(company_id,first_name,phone,deleted_at) VALUES($1,'Deleted','+77005556666',now())`, f.companies[0])
	f.exec(t, `INSERT INTO devices(company_id,branch_id,kind,name,token,is_active) VALUES($1,$2,'qr','Inactive','capacity-only-device',false)`, f.companies[0], f.branches[0])
	f.exec(t, `INSERT INTO notifications(company_id,channel,body,status,created_at) VALUES
	 ($1,'email','Queued','queued',now()),($1,'email','Failed','failed',now()),
	 ($1,'email','Previous month','sent',date_trunc('month',now())-interval '1 second'),
	 ($2,'email','Other company','queued',now())`, f.companies[0], f.companies[1])
	out := capacityRead(t, f, token)
	if out.ReadOnly || out.SubscriptionStatus != "active" {
		t.Fatalf("unexpected status: %+v", out)
	}
	for code, used := range map[string]int{"customers": 1, "staff": 1, "branches": 1, "smart_links": 1, "messages_monthly": 2} {
		item := capacityItem(t, out, code)
		if item.Used != used || item.Source != "plan" {
			t.Errorf("%s got %+v", code, item)
		}
		check := f.a.entitlement(t.Context(), f.companies[0], code)
		if check.Enabled != item.Enabled || check.Used != item.Used {
			t.Errorf("enforcement mismatch %s", code)
		}
		if (check.Limit == nil) != (item.Limit == nil) || (check.Limit != nil && *check.Limit != *item.Limit) {
			t.Errorf("limit mismatch %s", code)
		}
	}
	period := capacityItem(t, out, "messages_monthly").Period
	if period == nil || period.Timezone == "" || period.From.After(out.AsOf) || !period.To.After(out.AsOf) {
		t.Fatalf("invalid month: %+v", period)
	}
	for _, role := range []string{"employee", "customer"} {
		user := f.staff[1]
		if role == "customer" {
			user = f.customers[1]
		}
		denied := f.token(t, user, f.companies[1], role, nil)
		tenantGuestStatus(t, f.call("GET", "/api/v1/subscription/capacity", denied, "", ""), http.StatusForbidden)
	}
	tenantGuestStatus(t, f.call("GET", "/api/v1/subscription/capacity", "", "", ""), http.StatusUnauthorized)
}

func TestSubscriptionCapacityOverrideStates(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	for _, tc := range []struct {
		name, limit, enabled, until, state, source string
		wantLimit, wantRemaining                   int
	}{
		{"custom", "7", "true", "now()+interval '1 day'", "available", "override", 7, 6},
		{"exhausted", "1", "true", "NULL", "exhausted", "override", 1, 0},
		{"over limit", "0", "true", "NULL", "exhausted", "override", 0, 0},
		{"disabled", "7", "false", "NULL", "disabled", "override", 7, 0},
		{"expired override", "7", "true", "now()-interval '1 second'", "available", "plan", 50000, 49999},
		{"null override inherits plan", "NULL", "true", "NULL", "available", "override", 50000, 49999},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.exec(t, `DELETE FROM subscription_overrides WHERE company_id=$1`, f.companies[0])
			f.exec(t, `INSERT INTO subscription_overrides(company_id,entitlement_code,enabled,limit_value,reason,valid_until) VALUES($1,'customers',`+tc.enabled+`,`+tc.limit+`,'Internal reason not public',`+tc.until+`)`, f.companies[0])
			item := capacityItem(t, capacityRead(t, f, token), "customers")
			if item.Limit == nil || item.Remaining == nil || *item.Limit != tc.wantLimit || *item.Remaining != tc.wantRemaining || item.State != tc.state || item.Source != tc.source {
				t.Fatalf("got %+v", item)
			}
			if tc.name == "custom" && item.OverrideEndsAt == nil {
				t.Fatal("missing temporary override end")
			}
			allowed, _ := f.a.checkLimit(t.Context(), f.companies[0], "customers")
			if allowed != (tc.state == "available") {
				t.Errorf("write check disagrees with %s", tc.state)
			}
		})
	}
	t.Run("latest valid override wins", func(t *testing.T) {
		f.exec(t, `DELETE FROM subscription_overrides WHERE company_id=$1`, f.companies[0])
		f.exec(t, `INSERT INTO subscription_overrides(company_id,entitlement_code,enabled,limit_value,reason,created_at) VALUES
		 ($1,'customers',true,2,'Old',now()-interval '1 day'),($1,'customers',true,8,'Current',now())`, f.companies[0])
		item := capacityItem(t, capacityRead(t, f, token), "customers")
		if item.Limit == nil || *item.Limit != 8 {
			t.Fatalf("latest override lost: %+v", item)
		}
	})
	t.Run("unlimited catalog", func(t *testing.T) {
		f.exec(t, `DELETE FROM subscription_overrides WHERE company_id=$1`, f.companies[0])
		f.exec(t, `UPDATE plan_entitlements SET limit_value=NULL,enabled=true WHERE plan_code='pro' AND code='customers'`)
		item := capacityItem(t, capacityRead(t, f, token), "customers")
		if item.State != "unlimited" || item.Limit != nil || item.Remaining != nil || item.Used != 1 {
			t.Fatalf("unlimited: %+v", item)
		}
	})
}

func TestSubscriptionCapacityExpiredMissingAndQueryFailure(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	f.exec(t, `UPDATE subscriptions SET created_at=now()-interval '1 day' WHERE company_id=$1`, f.companies[0])
	f.exec(t, `INSERT INTO subscriptions(company_id,plan_code,status,amount,current_period_ends_at) VALUES($1,'starter','expired',0,now()-interval '1 hour')`, f.companies[0])
	out := capacityRead(t, f, token)
	if !out.ReadOnly || out.SubscriptionStatus != "expired" {
		t.Fatalf("not read-only: %+v", out)
	}
	item := capacityItem(t, out, "customers")
	if item.Limit == nil || *item.Limit != 500 {
		t.Fatalf("stale historical plan resurrected: %+v", item)
	}
	if allowed, _ := f.a.checkLimit(t.Context(), f.companies[0], "customers"); allowed {
		t.Error("expired latest subscription used old active entitlement")
	}
	f.exec(t, `DELETE FROM subscriptions WHERE company_id=$1`, f.companies[0])
	out = capacityRead(t, f, token)
	if !out.ReadOnly {
		t.Fatal("missing subscription writable")
	}
	for _, item := range out.Items {
		if item.Enabled || item.State != "disabled" || item.Remaining == nil || *item.Remaining != 0 {
			t.Errorf("missing subscription: %+v", item)
		}
	}
	f.exec(t, `INSERT INTO subscriptions(company_id,plan_code,status,amount) VALUES($1,'pro','active',0)`, f.companies[0])
	// Keep the fixture relation present: renaming the table could resolve a
	// public.notifications fallback through search_path in a migrated test DB.
	f.exec(t, `ALTER TABLE notifications RENAME COLUMN created_at TO capacity_hidden_created_at`)
	w := f.call("GET", "/api/v1/subscription/capacity", token, "", "")
	tenantGuestStatus(t, w, http.StatusInternalServerError)
	var response map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response["data"] != nil {
		t.Fatal("query failure exposed partial invented usage")
	}
	if allowed, _ := f.a.checkLimit(t.Context(), f.companies[0], "messages_monthly"); allowed {
		t.Error("failed usage query allowed more resources")
	}
	f.exec(t, `ALTER TABLE notifications RENAME COLUMN capacity_hidden_created_at TO created_at`)
	f.exec(t, `ALTER TABLE customers RENAME COLUMN deleted_at TO capacity_hidden_deleted_at`)
	if allowed, _ := f.a.checkLimit(t.Context(), f.companies[0], "customers"); allowed {
		t.Error("failed customer usage query allowed new customers")
	}
}

func TestSubscriptionCapacityEffectiveExpiration(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	for _, tc := range []struct {
		status, end, wantStatus string
		readOnly                bool
	}{
		{"active", "now()-interval '1 hour'", "expired", true},
		{"trial", "now()-interval '1 hour'", "expired", true},
		{"active", "now()+interval '1 hour'", "active", false},
		{"past_due", "now()-interval '1 hour'", "past_due", false},
		{"cancelled", "now()+interval '1 hour'", "cancelled", true},
	} {
		t.Run(tc.status+tc.end, func(t *testing.T) {
			f.exec(t, `UPDATE subscriptions SET status=$2,current_period_ends_at=`+tc.end+` WHERE company_id=$1`, f.companies[0], tc.status)
			out := capacityRead(t, f, token)
			if out.SubscriptionStatus != tc.wantStatus || out.ReadOnly != tc.readOnly {
				t.Fatalf("unexpected access state: %+v", out)
			}
			allowed, _ := f.a.checkLimit(t.Context(), f.companies[0], "customers")
			if allowed == tc.readOnly {
				t.Fatal("capacity and entitlement access disagree")
			}
		})
	}
}
