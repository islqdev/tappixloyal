package httpapi

import (
	"context"
	"encoding/json"
	"math"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCustomerAdminHistoryRejectsInvalidPage(t *testing.T) {
	a := &api{}
	for _, query := range []string{"limit=0", "limit=no", "section=unknown", "cursor=broken", "section=visits&cursor="} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/?"+query, nil)
		r.SetPathValue("id", "11111111-1111-1111-1111-111111111111")
		a.customerAdminHistory(w, r)
		if w.Code != 422 {
			t.Fatalf("%s: status=%d", query, w.Code)
		}
	}
}

func TestCustomerAdminHistoryPagination(t *testing.T) {
	f := newTenantGuestFixture(t)
	tenant, customer := f.companies[0], f.customers[0]
	f.exec(t, `DELETE FROM bonus_ledger WHERE company_id=$1`, tenant)
	f.exec(t, `DELETE FROM visits WHERE company_id=$1`, tenant)
	f.exec(t, `INSERT INTO visits(company_id,customer_id,branch_id,points_added,comment,created_at)
 SELECT $1,$2,$3,1,'visit-'||n,'2026-01-01'::timestamptz+(n/4)*interval '1 day' FROM generate_series(0,104) n`, tenant, customer, f.branches[0])
	f.exec(t, `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description,created_at)
 SELECT $1,$2,'credit',1,n,'bonus-'||n,'2026-01-01'::timestamptz+(n/4)*interval '1 day' FROM generate_series(0,104) n`, tenant, customer)
	// Legacy inconsistent rows cannot expose another company's customer or names.
	f.exec(t, `INSERT INTO visits(company_id,customer_id,branch_id,comment) VALUES($1,$2,$3,'foreign-customer')`, tenant, f.customers[1], f.branches[1])
	f.exec(t, `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description) VALUES($1,$2,'credit',1,1,'foreign-customer')`, tenant, f.customers[1])
	type response struct {
		Data struct {
			Visits, Bonuses []map[string]any
			Pagination      map[string]pagination
			Summary         struct {
				VisitCount          int
				AverageIntervalDays *float64
			}
		}
	}
	request := func(id, query string) response {
		t.Helper()
		r := httptest.NewRequest("GET", "/?"+query, nil)
		r.SetPathValue("id", id)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenant}))
		w := httptest.NewRecorder()
		f.a.customerAdminHistory(w, r)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body.String())
		}
		var out response
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	first := request(customer, "")
	if len(first.Data.Visits) != 25 || len(first.Data.Bonuses) != 25 {
		t.Fatalf("default page: visits=%d bonuses=%d", len(first.Data.Visits), len(first.Data.Bonuses))
	}
	if first.Data.Summary.VisitCount != 105 || first.Data.Summary.AverageIntervalDays == nil || math.Abs(*first.Data.Summary.AverageIntervalDays-.25) > 1e-9 {
		t.Fatalf("summary does not describe all visits: %+v", first.Data.Summary)
	}
	for _, section := range []string{"visits", "bonuses"} {
		t.Run(section, func(t *testing.T) {
			seen := map[string]bool{}
			cursor := ""
			previousTime, previousID := "", ""
			for page := 0; page < 10; page++ {
				query := "section=" + section + "&limit=17"
				if cursor != "" {
					query += "&cursor=" + cursor
				}
				out := request(customer, query)
				items, other := out.Data.Visits, out.Data.Bonuses
				if section == "bonuses" {
					items, other = other, items
				}
				if len(other) != 0 || len(items) > 17 {
					t.Fatal("section/page bound ignored")
				}
				for _, item := range items {
					id, at := item["id"].(string), item["createdAt"].(string)
					if seen[id] || (previousTime != "" && (at > previousTime || (at == previousTime && id >= previousID))) {
						t.Fatal("duplicate or unstable page")
					}
					seen[id] = true
					previousTime, previousID = at, id
				}
				p := out.Data.Pagination[section]
				if !p.HasMore {
					break
				}
				if p.NextCursor == "" {
					t.Fatal("missing continuation")
				}
				cursor = p.NextCursor
			}
			if len(seen) != 105 {
				t.Fatalf("incomplete history: %d", len(seen))
			}
			foreign := request(f.customers[1], "section="+section+"&cursor="+first.Data.Pagination[section].NextCursor)
			if len(foreign.Data.Visits)+len(foreign.Data.Bonuses) != 0 {
				t.Fatal("cross-company customer data exposed")
			}
		})
	}
	limited := request(customer, "limit=999")
	if len(limited.Data.Visits) != 100 || len(limited.Data.Bonuses) != 100 {
		t.Fatal("maximum page not capped")
	}
	f.exec(t, `UPDATE users SET first_name='PRIVATE-EMPLOYEE' WHERE id=$1`, f.staff[1])
	f.exec(t, `UPDATE branches SET name='PRIVATE-BRANCH' WHERE id=$1`, f.branches[1])
	f.exec(t, `INSERT INTO visits(company_id,customer_id,branch_id,employee_id,comment) VALUES($1,$2,$3,$4,'legacy bad references')`, tenant, customer, f.branches[1], f.staff[1])
	legacy := request(customer, "section=visits")
	raw, _ := json.Marshal(legacy)
	if strings.Contains(string(raw), "PRIVATE-") {
		t.Fatal("foreign relation names exposed")
	}
	f.exec(t, `UPDATE customers SET deleted_at=now() WHERE id=$1`, customer)
	archived := request(customer, "")
	if len(archived.Data.Visits)+len(archived.Data.Bonuses) != 0 || archived.Data.Summary.VisitCount != 0 {
		t.Fatal("archived customer history exposed")
	}
}
