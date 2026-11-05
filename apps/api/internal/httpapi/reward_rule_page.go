package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"time"
)

// Rule order is ascending priority, timestamp, UUID; time-only cursors cannot
// continue this list safely when priorities differ.
type rewardRuleCursor struct {
	Priority *int32    `json:"priority"`
	Time     time.Time `json:"time"`
	ID       string    `json:"id"`
}
type rewardRulePage struct {
	limit        int
	priority     *int32
	at           *time.Time
	id           *string
	definitionID *string
}

func readRewardRulePage(w http.ResponseWriter, r *http.Request) (rewardRulePage, bool) {
	p := rewardRulePage{limit: 25}
	q := r.URL.Query()
	if raw := q.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			fail(w, 422, "INVALID_PAGINATION", "Некорректный limit")
			return p, false
		}
		p.limit = min(n, 100)
	}
	if raw, exists := q["definitionId"]; exists {
		if len(raw) != 1 || !isUUID(raw[0]) {
			fail(w, 422, "INVALID_DEFINITION_ID", "Некорректная награда")
			return p, false
		}
		p.definitionID = &raw[0]
	}
	if raw, exists := q["cursor"]; exists {
		var c rewardRuleCursor
		valid := len(raw) == 1 && len(raw[0]) > 0 && len(raw[0]) <= 512
		if valid {
			data, err := base64.RawURLEncoding.DecodeString(raw[0])
			valid = err == nil && json.Unmarshal(data, &c) == nil && c.Priority != nil && !c.Time.IsZero() && c.Time.Year() >= 1 && isUUID(c.ID)
		}
		if !valid {
			fail(w, 422, "INVALID_CURSOR", "Некорректный курсор")
			return p, false
		}
		p.priority = c.Priority
		p.at = &c.Time
		p.id = &c.ID
	}
	return p, true
}
func writeRewardRulePage(w http.ResponseWriter, items []map[string]any, limit int) {
	meta := pageMeta{Pagination: pagination{Limit: limit, HasMore: len(items) > limit}}
	if meta.Pagination.HasMore {
		items = items[:limit]
		last := items[len(items)-1]
		priority := int32(last["priority"].(int))
		data, _ := json.Marshal(rewardRuleCursor{Priority: &priority, Time: last["createdAt"].(time.Time), ID: last["id"].(string)})
		meta.Pagination.NextCursor = base64.RawURLEncoding.EncodeToString(data)
	}
	write(w, 200, envelope{Success: true, Data: items, Meta: &meta})
}
