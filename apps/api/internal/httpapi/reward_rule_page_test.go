package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestRewardRulePageRejectsInvalidInput(t *testing.T) {
	a := &api{}
	for _, query := range []string{"limit=0", "limit=no", "cursor=bad", "cursor=", "cursor=" + strings.Repeat("a", 513), "definitionId=bad", "definitionId=", "definitionId=a1000000-0000-0000-0000-000000000001&definitionId=a1000000-0000-0000-0000-000000000002"} {
		t.Run(query[:min(len(query), 45)], func(t *testing.T) {
			w := httptest.NewRecorder()
			a.listRewardRules(w, httptest.NewRequest("GET", "/?"+query, nil))
			if w.Code != 422 {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
	for _, value := range []string{
		`{"priority":1,"time":"yesterday","id":"a1000000-0000-0000-0000-000000000001"}`,
		`{"priority":1,"time":"2026-11-05T12:00:00Z","id":"bad"}`,
		`{"time":"2026-11-05T12:00:00Z","id":"a1000000-0000-0000-0000-000000000001"}`,
		`{"priority":2147483648,"time":"2026-11-05T12:00:00Z","id":"a1000000-0000-0000-0000-000000000001"}`,
	} {
		w := httptest.NewRecorder()
		a.listRewardRules(w, httptest.NewRequest("GET", "/?cursor="+base64.RawURLEncoding.EncodeToString([]byte(value)), nil))
		if w.Code != 422 {
			t.Fatalf("accepted %s: %s", value, w.Body.String())
		}
	}
}

func TestRewardRulePagePostgres(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires own disposable migrated TEST_DATABASE_URL")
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
	var definitions [4]string
	defer func() {
		for _, tenant := range tenants {
			if tenant != "" {
				if _, err := db.Exec(context.Background(), `DELETE FROM companies WHERE id=$1`, tenant); err != nil {
					t.Error(err)
				}
			}
		}
	}()
	for i := range tenants {
		if err := db.QueryRow(ctx, `INSERT INTO companies(name,slug) VALUES('Rule pagination','rule-page-'||gen_random_uuid()::text) RETURNING id`).Scan(&tenants[i]); err != nil {
			t.Fatal(err)
		}
	}
	for i := range definitions {
		tenant := tenants[0]
		if i == 3 {
			tenant = tenants[1]
		}
		if err := db.QueryRow(ctx, `INSERT INTO reward_definitions(company_id,name) VALUES($1,'Paged rule reward') RETURNING id`, tenant).Scan(&definitions[i]); err != nil {
			t.Fatal(err)
		}
	}
	type rule struct {
		ID           string    `json:"id"`
		DefinitionID string    `json:"definitionId"`
		Priority     int       `json:"priority"`
		CreatedAt    time.Time `json:"createdAt"`
	}
	expected := []rule{}
	for n := 1; n <= 105; n++ {
		row := rule{ID: fmt.Sprintf("b1000000-0000-0000-0000-%012d", n), DefinitionID: definitions[n%2], Priority: n/30 - 1, CreatedAt: time.Date(2026, 11, 1, n%3, 0, 0, 123456000, time.UTC)}
		exec(`INSERT INTO reward_rules(id,company_id,definition_id,event_type,priority,created_at) VALUES($1,$2,$3,'visit_created',$4,$5)`, row.ID, tenants[0], row.DefinitionID, row.Priority, row.CreatedAt)
		expected = append(expected, row)
	}
	sort.Slice(expected, func(i, j int) bool {
		a, b := expected[i], expected[j]
		if a.Priority != b.Priority {
			return a.Priority < b.Priority
		}
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.Before(b.CreatedAt)
		}
		return a.ID < b.ID
	})
	exec(`INSERT INTO reward_rules(company_id,definition_id,event_type,priority) SELECT $1,$2,'birthday',n FROM generate_series(1,30) n`, tenants[1], definitions[3])
	// Separate legacy FKs can reference another tenant's definition; the join must reject it.
	exec(`INSERT INTO reward_rules(company_id,definition_id,event_type) VALUES($1,$2,'birthday')`, tenants[0], definitions[3])
	a := &api{db: db}
	type response struct {
		Data []rule    `json:"data"`
		Meta *pageMeta `json:"meta"`
	}
	request := func(query, tenant string, status int) response {
		t.Helper()
		r := httptest.NewRequest("GET", "/?"+query, nil)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenant}))
		w := httptest.NewRecorder()
		a.listRewardRules(w, r)
		if w.Code != status {
			t.Fatalf("status=%d want=%d body=%s", w.Code, status, w.Body.String())
		}
		var result response
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	t.Run("bounded defaults and max", func(t *testing.T) {
		first := request("", tenants[0], 200)
		if len(first.Data) != 25 || first.Meta == nil || first.Meta.Pagination.Limit != 25 || !first.Meta.Pagination.HasMore {
			t.Fatalf("default page: %+v", first)
		}
		capped := request("limit=1000", tenants[0], 200)
		if len(capped.Data) != 100 || capped.Meta == nil || capped.Meta.Pagination.Limit != 100 {
			t.Fatal("max limit")
		}
	})
	for _, definition := range []string{"", definitions[0], definitions[1]} {
		t.Run("walk/"+definition, func(t *testing.T) {
			want := []rule{}
			for _, row := range expected {
				if definition == "" || row.DefinitionID == definition {
					want = append(want, row)
				}
			}
			got := []rule{}
			cursor := ""
			for n := 0; n < 30; n++ {
				params := url.Values{"limit": {"7"}}
				if definition != "" {
					params.Set("definitionId", definition)
				}
				if cursor != "" {
					params.Set("cursor", cursor)
				}
				page := request(params.Encode(), tenants[0], 200)
				if page.Meta == nil {
					t.Fatal("missing meta")
				}
				got = append(got, page.Data...)
				if !page.Meta.Pagination.HasMore {
					if page.Meta.Pagination.NextCursor != "" {
						t.Fatal("terminal cursor")
					}
					break
				}
				if len(page.Data) != 7 || page.Meta.Pagination.NextCursor == "" {
					t.Fatal("invalid continuation")
				}
				cursor = page.Meta.Pagination.NextCursor
			}
			if len(got) != len(want) {
				t.Fatalf("pagination order/filter mismatch: got %d want %d", len(got), len(want))
			}
			for i, row := range got {
				if row.ID != want[i].ID || row.DefinitionID != want[i].DefinitionID || row.Priority != want[i].Priority || !row.CreatedAt.Equal(want[i].CreatedAt) {
					t.Fatalf("row %d got %+v want %+v", i, row, want[i])
				}
			}
		})
	}
	t.Run("definition scope every page", func(t *testing.T) {
		first := request("limit=7&definitionId="+definitions[0], tenants[0], 200)
		if first.Meta == nil {
			t.Fatal("missing meta")
		}
		cursor := first.Meta.Pagination.NextCursor
		for _, suffix := range []string{"", "&cursor=" + cursor} {
			request("definitionId="+definitions[3]+suffix, tenants[0], 404)
			request("definitionId="+definitions[0]+suffix, tenants[1], 404)
		}
		own := request("limit=100&definitionId="+definitions[3], tenants[1], 200)
		if len(own.Data) != 30 {
			t.Fatal("foreign tenant own rules")
		}
		empty := request("definitionId="+definitions[2], tenants[0], 200)
		if len(empty.Data) != 0 || empty.Meta == nil || empty.Meta.Pagination.HasMore {
			t.Fatal("empty definition")
		}
		exec(`UPDATE reward_definitions SET deleted_at=now() WHERE id=$1`, definitions[0])
		request("definitionId="+definitions[0]+"&cursor="+cursor, tenants[0], 404)
	})
	t.Run("global excludes archived definitions", func(t *testing.T) {
		exec(`UPDATE reward_definitions SET deleted_at=now() WHERE id=$1`, definitions[0])
		cursor := ""
		count := 0
		for n := 0; n < 30; n++ {
			params := url.Values{"limit": {"7"}}
			if cursor != "" {
				params.Set("cursor", cursor)
			}
			page := request(params.Encode(), tenants[0], 200)
			if page.Meta == nil {
				t.Fatal("missing meta")
			}
			for _, row := range page.Data {
				if row.DefinitionID == definitions[0] {
					t.Fatalf("archived definition rule exposed on global page %d", n+1)
				}
				if row.DefinitionID != definitions[1] {
					t.Fatalf("unexpected definition %s", row.DefinitionID)
				}
				count++
			}
			if !page.Meta.Pagination.HasMore {
				break
			}
			cursor = page.Meta.Pagination.NextCursor
			if cursor == "" {
				t.Fatal("missing continuation")
			}
		}
		if count != 53 {
			t.Fatalf("global loaded count=%d want=53", count)
		}
	})

}
