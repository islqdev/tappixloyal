package httpapi

import "testing"

func TestAdminOverviewQAEffectiveExpiryBeforeSweep(t *testing.T) {
	for _, tc := range []struct{ stored, interval, want string }{
		{"trial", "-1 second", "expired"}, {"active", "-1 second", "expired"},
		{"trial", "1 day", "trial"}, {"active", "1 day", "active"},
		{"past_due", "-1 second", "past_due"}, {"cancelled", "-1 second", "cancelled"},
	} {
		t.Run(tc.stored+tc.interval, func(t *testing.T) {
			db := adminCompanyOverviewDB(t)
			adminActivityFixtures(t, db)
			dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,starts_at,current_period_ends_at) VALUES($1,'growth',$2,now()-interval '2 days',now()+$3::interval)`, dashboardTenant, tc.stored, tc.interval)
			data := adminCompanyOverviewRequest(t, &api{db: db}, dashboardTenant, 200)
			if got := data["subscription"].(map[string]any)["status"]; got != tc.want {
				t.Fatalf("overview status=%v, want %s", got, tc.want)
			}
			var stored string
			if err := db.QueryRow(t.Context(), `SELECT status FROM subscriptions WHERE company_id=$1`, dashboardTenant).Scan(&stored); err != nil {
				t.Fatal(err)
			}
			if stored != tc.stored {
				t.Fatal("read changed stored subscription status")
			}
		})
	}
}
