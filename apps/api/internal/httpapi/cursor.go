package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"time"
)

type pagination struct {
	Limit      int    `json:"limit"`
	HasMore    bool   `json:"hasMore"`
	NextCursor string `json:"nextCursor,omitempty"`
}
type pageMeta struct {
	Pagination pagination `json:"pagination"`
}
type pageCursor struct {
	Time time.Time `json:"time"`
	ID   string    `json:"id"`
}
type pageRequest struct {
	limit int
	at    *time.Time
	id    *string
}

func readPage(w http.ResponseWriter, r *http.Request) (pageRequest, bool) {
	p := pageRequest{limit: 25}
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			fail(w, 422, "INVALID_PAGINATION", "Некорректный limit")
			return p, false
		}
		p.limit = min(n, 100)
	}
	if raw, exists := r.URL.Query()["cursor"]; exists {
		var c pageCursor
		valid := len(raw) == 1 && len(raw[0]) > 0 && len(raw[0]) <= 512
		if valid {
			data, err := base64.RawURLEncoding.DecodeString(raw[0])
			valid = err == nil && json.Unmarshal(data, &c) == nil && !c.Time.IsZero() && c.Time.Year() >= 1 && isUUID(c.ID)
		}
		if !valid {
			fail(w, 422, "INVALID_CURSOR", "Некорректный курсор")
			return p, false
		}
		p.at = &c.Time
		p.id = &c.ID
	}
	return p, true
}

// The extra row detects continuation without a count query. Data stays an array.
func writePage(w http.ResponseWriter, items []map[string]any, limit int, timeKey string) {
	items, page := paginateItems(items, limit, timeKey)
	write(w, 200, envelope{Success: true, Data: items, Meta: &pageMeta{Pagination: page}})
}

func paginateItems(items []map[string]any, limit int, timeKey string) ([]map[string]any, pagination) {
	page := pagination{Limit: limit, HasMore: len(items) > limit}
	if page.HasMore {
		items = items[:limit]
		last := items[len(items)-1]
		data, _ := json.Marshal(pageCursor{Time: last[timeKey].(time.Time), ID: last["id"].(string)})
		page.NextCursor = base64.RawURLEncoding.EncodeToString(data)
	}
	return items, page
}
