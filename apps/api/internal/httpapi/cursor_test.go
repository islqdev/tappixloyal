package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestPaginationRejectsInvalidInputBeforeQuery(t *testing.T) {
	a := &api{}
	for name, handler := range map[string]http.HandlerFunc{
		"definitions": a.listRewardDefinitions, "rewards": a.customerRewards,
		"timeline": a.customerTimeline, "history": a.customerHistory,
	} {
		for _, query := range []string{"cursor=broken", "cursor=" + strings.Repeat("x", 513), "limit=0", "limit=no"} {
			t.Run(name+"/"+query[:min(len(query), 30)], func(t *testing.T) {
				w := httptest.NewRecorder()
				handler(w, httptest.NewRequest("GET", "/?"+query, nil))
				if w.Code != 422 {
					t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
				}
			})
		}
	}
}

func TestPaginationCursorValidation(t *testing.T) {
	for _, value := range []string{`{"time":"yesterday","id":"a1000000-0000-0000-0000-000000000001"}`, `{"time":"2026-11-05T12:00:00Z","id":"invalid"}`, `{"time":"2026-11-05","id":"a1000000-0000-0000-0000-000000000001"}`} {
		w := httptest.NewRecorder()
		_, ok := readPage(w, httptest.NewRequest("GET", "/?cursor="+base64.RawURLEncoding.EncodeToString([]byte(value)), nil))
		if ok || w.Code != 422 {
			t.Fatalf("accepted %s", value)
		}
	}
}

func TestPaginationPostgres(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable migrated TEST_DATABASE_URL")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := t.Context()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	var tenants [2]string
	var customers [3]string
	defer func() {
		for _, tenant := range tenants {
			if tenant == "" {
				continue
			}
			for _, table := range []string{"customer_events", "customer_rewards", "bonus_ledger", "reward_definitions", "customers", "companies"} {
				column := "company_id"
				if table == "companies" {
					column = "id"
				}
				if _, err := db.Exec(context.Background(), "DELETE FROM "+table+" WHERE "+column+"=$1", tenant); err != nil {
					t.Errorf("cleanup: %v", err)
				}
			}
		}
	}()
	for i := range tenants {
		if err := db.QueryRow(ctx, `INSERT INTO companies(name,slug) VALUES('Pagination','pagination-'||gen_random_uuid()::text) RETURNING id`).Scan(&tenants[i]); err != nil {
			t.Fatal(err)
		}
	}
	for i := range customers {
		tenant := tenants[0]
		if i == 2 {
			tenant = tenants[1]
		}
		if err := db.QueryRow(ctx, `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Pagination',$2) RETURNING id`, tenant, fmt.Sprintf("+7700990000%d", i)).Scan(&customers[i]); err != nil {
			t.Fatal(err)
		}
		exec(`INSERT INTO reward_definitions(company_id,name,created_at) SELECT $1,'definition-'||n, '2026-11-01T12:00:00.123456Z'::timestamptz - (n/50)*interval '1 day' FROM generate_series(1,105) n`, tenant)
		exec(`INSERT INTO customer_rewards(company_id,customer_id,name,status,issued_at) SELECT $1,$2,'reward-'||n,CASE WHEN n=105 THEN 'available' ELSE 'redeemed' END,'2026-11-01T12:00:00.123456Z'::timestamptz - (n/50)*interval '1 day' FROM generate_series(1,105) n`, tenant, customers[i])
		exec(`INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description,created_at) SELECT $1,$2,'credit',1,1,'entry-'||n,'2026-11-01T12:00:00.123456Z'::timestamptz - (n/50)*interval '1 day' FROM generate_series(1,105) n`, tenant, customers[i])
		exec(`INSERT INTO customer_events(company_id,customer_id,event_type,occurred_at) SELECT $1,$2,'event-'||n,'2026-11-01T12:00:00.123456Z'::timestamptz - (n/50)*interval '1 day' FROM generate_series(1,105) n`, tenant, customers[i])
	}
	// Deliberately inconsistent legacy rows must not bypass the customer/tenant guard.
	exec(`INSERT INTO customer_rewards(company_id,customer_id,name) VALUES($1,$2,'foreign')`, tenants[0], customers[2])
	exec(`INSERT INTO customer_events(company_id,customer_id,event_type) VALUES($1,$2,'foreign')`, tenants[0], customers[2])
	exec(`INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description) VALUES($1,$2,'credit',1,1,'foreign')`, tenants[0], customers[2])
	a := &api{db: db}
	type response struct {
		Data []map[string]any `json:"data"`
		Meta pageMeta         `json:"meta"`
	}
	for name, handler := range map[string]http.HandlerFunc{"definitions": a.listRewardDefinitions, "rewards": a.customerRewards, "timeline": a.customerTimeline, "history": a.customerHistory} {
		t.Run(name, func(t *testing.T) {
			request := func(query, tenant, customer string) response {
				t.Helper()
				r := httptest.NewRequest("GET", "/?"+query, nil)
				r.SetPathValue("id", customer)
				r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenant, Subject: customer}))
				w := httptest.NewRecorder()
				handler(w, r)
				if w.Code != 200 {
					t.Fatalf("status %d: %s", w.Code, w.Body.String())
				}
				var result response
				if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				return result
			}
			want := 105
			if name == "definitions" {
				want = 210
			}
			first := request("", tenants[0], customers[0])
			if len(first.Data) != 25 || !first.Meta.Pagination.HasMore || first.Meta.Pagination.Limit != 25 {
				t.Fatalf("default page: %+v", first.Meta)
			}
			capped := request("limit=1000", tenants[0], customers[0])
			if len(capped.Data) != 100 || capped.Meta.Pagination.Limit != 100 {
				t.Fatal("limit not capped")
			}
			seen := map[string]bool{}
			cursor := ""
			var previousTime, previousID string
			for pageNumber := 0; pageNumber < 20; pageNumber++ {
				query := "limit=17"
				if cursor != "" {
					query += "&cursor=" + cursor
				}
				result := request(query, tenants[0], customers[0])
				timeKey := "createdAt"
				if name == "rewards" {
					timeKey = "issuedAt"
				}
				if name == "timeline" {
					timeKey = "occurredAt"
				}
				for _, item := range result.Data {
					id := item["id"].(string)
					at := item[timeKey].(string)
					if seen[id] {
						t.Fatalf("duplicate %s", id)
					}
					seen[id] = true
					if previousTime != "" && (at > previousTime || (at == previousTime && id >= previousID)) {
						t.Fatalf("unstable order %s %s", at, id)
					}
					previousTime, previousID = at, id
				}
				p := result.Meta.Pagination
				if !p.HasMore {
					if p.NextCursor != "" {
						t.Fatal("terminal cursor")
					}
					break
				}
				if len(result.Data) != 17 || p.NextCursor == "" {
					t.Fatal("incomplete continuation")
				}
				cursor = p.NextCursor
			}
			if len(seen) != want {
				t.Fatalf("got %d rows want %d", len(seen), want)
			}
			if name != "definitions" {
				for _, query := range []string{"", "limit=17&cursor=" + first.Meta.Pagination.NextCursor} {
					foreign := request(query, tenants[0], customers[2])
					if len(foreign.Data) != 0 {
						t.Fatal("cross-tenant customer exposed")
					}
				}
				own := request("limit=100", tenants[1], customers[2])
				if len(own.Data) != 100 {
					t.Fatal("foreign tenant own page")
				}
				for _, item := range own.Data {
					if seen[item["id"].(string)] {
						t.Fatal("tenant overlap")
					}
				}
			} else {
				offset := request("limit=10&offset=10", tenants[0], customers[0])
				for i, item := range offset.Data {
					if item["id"] != first.Data[i+10]["id"] {
						t.Fatal("offset compatibility")
					}
				}
			}
		})
	}
	t.Run("active reward beyond archive page", func(t *testing.T) {
		exec(`UPDATE customer_rewards SET status='reserved',reserved_until=now()-interval '1 minute' WHERE company_id=$1 AND customer_id=$2 AND name='reward-104'`, tenants[0], customers[0])
		exec(`UPDATE customer_rewards SET status='available',expires_at=now()-interval '1 minute' WHERE company_id=$1 AND customer_id=$2 AND name='reward-103'`, tenants[0], customers[0])
		r := httptest.NewRequest("GET", "/?status=available%7Creserved", nil)
		r.SetPathValue("id", customers[0])
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenants[0]}))
		w := httptest.NewRecorder()
		a.customerRewards(w, r)
		var result response
		json.Unmarshal(w.Body.Bytes(), &result)
		if w.Code != 200 || len(result.Data) != 2 {
			t.Fatalf("active result %s", w.Body.String())
		}
		for _, item := range result.Data {
			if item["status"] != "available" {
				t.Fatal("effective reservation status")
			}
		}
	})
	t.Run("active continuation independent of archive", func(t *testing.T) {
		exec(`UPDATE customer_rewards SET status='redeemed' WHERE company_id=$1 AND customer_id=$2`, tenants[0], customers[0])
		exec(`INSERT INTO customer_rewards(company_id,customer_id,name,status,issued_at) SELECT $1,$2,'active-'||n,'available','2026-01-01T00:00:00Z' FROM generate_series(1,26) n`, tenants[0], customers[0])
		query := func(cursor string) response {
			t.Helper()
			r := httptest.NewRequest("GET", "/?status=available%7Creserved"+cursor, nil)
			r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenants[0], Subject: customers[0]}))
			w := httptest.NewRecorder()
			a.customerOwnRewards(w, r)
			var result response
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
				t.Fatalf("active page: %s", w.Body.String())
			}
			return result
		}
		first := query("")
		if len(first.Data) != 25 || !first.Meta.Pagination.HasMore {
			t.Fatalf("first active page: %+v", first.Meta)
		}
		next := query("&cursor=" + first.Meta.Pagination.NextCursor)
		if len(next.Data) != 1 || next.Meta.Pagination.HasMore || next.Meta.Pagination.NextCursor != "" {
			t.Fatalf("last active page: %+v", next)
		}
		for _, item := range first.Data {
			if item["id"] == next.Data[0]["id"] {
				t.Fatal("active continuation duplicated row")
			}
		}
	})

}
