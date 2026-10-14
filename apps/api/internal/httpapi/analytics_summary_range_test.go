package httpapi

import (
	"testing"
	"time"
)

func TestSummaryCalendarRange(t *testing.T) {
	for _, tc := range []struct{ name, zone, now, period, from, to, start, end, previous string }{
		{"spring DST", "America/New_York", "2026-03-10T12:00:00-04:00", "custom", "2026-03-08", "2026-03-09", "2026-03-08T00:00:00-05:00", "2026-03-10T00:00:00-04:00", "2026-03-06T00:00:00-05:00"},
		{"fall DST", "America/New_York", "2026-11-03T12:00:00-05:00", "custom", "2026-11-01", "2026-11-02", "2026-11-01T00:00:00-04:00", "2026-11-03T00:00:00-05:00", "2026-10-30T00:00:00-04:00"},
		{"local day", "Asia/Almaty", "2026-09-29T20:00:00Z", "today", "", "", "2026-09-30T00:00:00+05:00", "2026-10-01T00:00:00+05:00", "2026-09-29T00:00:00+05:00"},
		{"week", "UTC", "2026-09-30T12:00:00Z", "week", "", "", "2026-09-24T00:00:00Z", "2026-10-01T00:00:00Z", "2026-09-17T00:00:00Z"},
		{"default month", "UTC", "2026-09-30T12:00:00Z", "", "", "", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z", "2026-08-02T00:00:00Z"},
		{"previous month equal days", "UTC", "2026-03-10T12:00:00Z", "previous_month", "", "", "2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z", "2026-01-04T00:00:00Z"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			loc, err := time.LoadLocation(tc.zone)
			if err != nil {
				t.Fatal(err)
			}
			now, _ := time.Parse(time.RFC3339, tc.now)
			got, err := resolveSummaryRange(now, loc, tc.period, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}
			if got.Start.Format(time.RFC3339) != tc.start || got.End.Format(time.RFC3339) != tc.end || got.PreviousStart.Format(time.RFC3339) != tc.previous || !got.PreviousEnd.Equal(got.Start) {
				t.Fatalf("unexpected range: %+v", got)
			}
		})
	}
}

func TestSummaryRangeRejectsInvalidDates(t *testing.T) {
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct{ period, from, to string }{
		{"bad", "", ""}, {"custom", "", ""}, {"custom", "2026-02-30", "2026-03-01"},
		{"custom", "2026-09-30", "2026-09-29"}, {"custom", "2026-10-01", "2026-10-01"},
		{"custom", "2026-09-29", "2026-10-01"}, {"custom", "2025-09-29", "2026-09-30"},
	} {
		if _, err := resolveSummaryRange(now, time.UTC, tc.period, tc.from, tc.to); err == nil {
			t.Errorf("accepted %+v", tc)
		}
	}
	if _, err := resolveSummaryRange(now, time.UTC, "custom", "2025-09-30", "2026-09-30"); err != nil {
		t.Fatalf("366 days rejected: %v", err)
	}
}
