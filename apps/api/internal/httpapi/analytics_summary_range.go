package httpapi

import (
	"fmt"
	"time"
)

// Calendar arithmetic is deliberately separate from the legacy analytics range.
func resolveSummaryRange(now time.Time, loc *time.Location, period, from, to string) (analyticsDateRange, error) {
	local := now.In(loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	start, end := today.AddDate(0, 0, -29), today.AddDate(0, 0, 1)
	switch period {
	case "", "month":
		period = "month"
	case "today":
		start = today
	case "yesterday":
		start, end = today.AddDate(0, 0, -1), today
	case "week":
		start = today.AddDate(0, 0, -6)
	case "quarter":
		start = today.AddDate(0, 0, -89)
	case "this_month":
		start = time.Date(local.Year(), local.Month(), 1, 0, 0, 0, 0, loc)
	case "previous_month":
		end = time.Date(local.Year(), local.Month(), 1, 0, 0, 0, 0, loc)
		start = end.AddDate(0, -1, 0)
	case "custom":
		var err error
		start, err = time.ParseInLocation(time.DateOnly, from, loc)
		if err != nil {
			return analyticsDateRange{}, fmt.Errorf("invalid start date")
		}
		last, err := time.ParseInLocation(time.DateOnly, to, loc)
		if err != nil || last.Before(start) || last.After(today) {
			return analyticsDateRange{}, fmt.Errorf("invalid end date")
		}
		end = last.AddDate(0, 0, 1)
	default:
		return analyticsDateRange{}, fmt.Errorf("unsupported period")
	}
	days := 0
	for d := start; d.Before(end); d = d.AddDate(0, 0, 1) {
		days++
		if days > 366 {
			return analyticsDateRange{}, fmt.Errorf("period exceeds 366 calendar days")
		}
	}
	return analyticsDateRange{Key: period, Start: start, End: end, PreviousStart: start.AddDate(0, 0, -days), PreviousEnd: start}, nil
}
