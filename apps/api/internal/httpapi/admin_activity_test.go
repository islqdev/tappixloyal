package httpapi

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestAdminActivityFilters(t *testing.T) {
	now := time.Date(2026, 10, 1, 20, 0, 0, 0, time.UTC)
	f, err := parseAdminActivityFilter(httptest.NewRequest("GET", "/?period=today", nil), now)
	if err != nil {
		t.Fatal(err)
	}
	if f.Start.Format(time.RFC3339) != "2026-10-02T00:00:00+05:00" || f.End.Format(time.RFC3339) != "2026-10-03T00:00:00+05:00" {
		t.Fatalf("wrong day: %+v", f)
	}
	for _, query := range []string{"period=bad", "companyId=wrong", "limit=0", "limit=101", "offset=-1", "offset=abc"} {
		if _, err := parseAdminActivityFilter(httptest.NewRequest("GET", "/?"+query, nil), now); err == nil {
			t.Errorf("accepted %s", query)
		}
	}
	for _, tc := range []struct {
		period string
		days   int
	}{{"today", 1}, {"7d", 7}, {"30d", 30}} {
		f, err := parseAdminActivityFilter(httptest.NewRequest("GET", "/?period="+tc.period, nil), now)
		if err != nil || int(f.End.Sub(f.Start).Hours()/24) != tc.days {
			t.Fatalf("range %s: %+v %v", tc.period, f, err)
		}
	}
}
