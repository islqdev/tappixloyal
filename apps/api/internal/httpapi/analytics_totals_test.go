package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestAnalyticsTotalsMatchSeries(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated migrated TEST_DATABASE_URL")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	var company, branch, secondBranch, customer string
	if err = db.QueryRow(t.Context(), `INSERT INTO companies(name,slug,timezone) VALUES('Analytics regression','analytics-'||gen_random_uuid()::text,'UTC') RETURNING id`).Scan(&company); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"visits", "customers", "branches"} {
			if _, err := db.Exec(context.Background(), "DELETE FROM "+table+" WHERE company_id=$1", company); err != nil {
				t.Errorf("fixture cleanup %s: %v", table, err)
			}
		}
		if _, err := db.Exec(context.Background(), `DELETE FROM companies WHERE id=$1`, company); err != nil {
			t.Errorf("company cleanup: %v", err)
		}
	})
	for _, target := range []*string{&branch, &secondBranch} {
		if err = db.QueryRow(t.Context(), `INSERT INTO branches(company_id,name,address) VALUES($1,'Test branch '||gen_random_uuid()::text,'Fixture address') RETURNING id`, company).Scan(target); err != nil {
			t.Fatal(err)
		}
	}
	if err = db.QueryRow(t.Context(), `INSERT INTO customers(company_id,first_name,phone,customer_code,total_visits) VALUES($1,'Fixture','+77000000001','123456',2) RETURNING id`, company).Scan(&customer); err != nil {
		t.Fatal(err)
	}
	for _, branchID := range []string{branch, secondBranch} {
		if _, err = db.Exec(t.Context(), `INSERT INTO visits(company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,current_date-interval '12 hours')`, company, branchID, customer); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name, query string
		want        int
	}{
		{"all branches", "", 2}, {"one branch", "&branchId=" + branch, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics?period=month"+tc.query, nil)
			r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: company, Role: "company_owner"}))
			w := httptest.NewRecorder()
			(&api{db: db}).analytics(w, r)
			if w.Code != http.StatusOK {
				t.Fatalf("analytics failed: %d", w.Code)
			}
			var body struct {
				Data struct {
					Totals struct {
						Visits int `json:"visits"`
					} `json:"totals"`
					Series []struct {
						Visits int `json:"visits"`
					} `json:"series"`
				} `json:"data"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			sum := 0
			for _, point := range body.Data.Series {
				sum += point.Visits
			}
			if body.Data.Totals.Visits != tc.want || sum != tc.want {
				t.Fatalf("totals=%d, series=%d, want %d", body.Data.Totals.Visits, sum, tc.want)
			}
		})
	}
}
