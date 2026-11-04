package httpapi

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func rewardRuleSnapshot(t *testing.T, f *tenantGuestFixture, id string) string {
	t.Helper()
	var snapshot string
	f.row(t, `SELECT row_to_json(rr)::text FROM reward_rules rr WHERE id=$1`, &snapshot, id)
	return snapshot
}

func TestRewardRuleUpdatesValidateTenantDefinition(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	var original, replacement, foreign, deleted, rule, foreignRule string
	f.row(t, `INSERT INTO reward_definitions(company_id,name) VALUES($1,'Original fixture') RETURNING id`, &original, f.companies[0])
	// Creation permits inactive definitions; updates must preserve that contract.
	f.row(t, `INSERT INTO reward_definitions(company_id,name,is_active) VALUES($1,'Replacement fixture',false) RETURNING id`, &replacement, f.companies[0])
	f.row(t, `INSERT INTO reward_definitions(company_id,name) VALUES($1,'Private foreign fixture') RETURNING id`, &foreign, f.companies[1])
	f.row(t, `INSERT INTO reward_definitions(company_id,name,deleted_at) VALUES($1,'Deleted fixture',now()) RETURNING id`, &deleted, f.companies[0])
	f.row(t, `INSERT INTO reward_rules(company_id,definition_id,event_type,threshold,priority) VALUES($1,$2,'visit_created',3,90) RETURNING id`, &rule, f.companies[0], original)
	f.row(t, `INSERT INTO reward_rules(company_id,definition_id,event_type) VALUES($1,$2,'visit_created') RETURNING id`, &foreignRule, f.companies[1], foreign)
	before := rewardRuleSnapshot(t, f, rule)
	var genericError string
	for _, tc := range []struct{ name, definition string }{
		{"foreign", foreign},
		{"deleted", deleted},
		{"missing", "00000000-0000-4000-8000-000000000099"},
		{"malformed", "not-a-uuid"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := fmt.Sprintf(`{"definitionId":%q,"eventType":"birthday","threshold":7,"progressMode":"calendar_year","priority":5,"active":false}`, tc.definition)
			create := f.call("POST", "/api/v1/reward-rules", token, "", body)
			tenantGuestStatus(t, create, 422)
			update := f.call("PATCH", "/api/v1/reward-rules/"+rule, token, "", body)
			tenantGuestStatus(t, update, 422)
			if create.Body.String() != update.Body.String() || !strings.Contains(update.Body.String(), "REWARD_RULE_INVALID") {
				t.Fatalf("update differs from create validation: %s", update.Body.String())
			}
			if genericError == "" {
				genericError = update.Body.String()
			}
			if update.Body.String() != genericError {
				t.Fatal("validation response reveals definition existence")
			}
			if strings.Contains(update.Body.String(), foreign) || strings.Contains(update.Body.String(), "Private foreign fixture") {
				t.Fatal("validation response disclosed foreign definition")
			}
			if got := rewardRuleSnapshot(t, f, rule); got != before {
				t.Fatalf("rejected update changed rule: %s", got)
			}
		})
	}
	validBody := fmt.Sprintf(`{"definitionId":%q,"eventType":"birthday","threshold":7,"priority":5,"active":false}`, replacement)
	tenantGuestStatus(t, f.call("POST", "/api/v1/reward-rules", token, "", validBody), 201)
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/reward-rules/"+rule, token, "", validBody), 200)
	var got struct {
		DefinitionID string `json:"definition_id"`
		EventType    string `json:"event_type"`
		Threshold    int    `json:"threshold"`
		ProgressMode string `json:"progress_mode"`
		Priority     int    `json:"priority"`
		Active       bool   `json:"is_active"`
	}
	if err := json.Unmarshal([]byte(rewardRuleSnapshot(t, f, rule)), &got); err != nil {
		t.Fatal(err)
	}
	if got.DefinitionID != replacement || got.EventType != "birthday" || got.Threshold != 7 || got.ProgressMode != "lifetime" || got.Priority != 5 || got.Active {
		t.Fatalf("legitimate update did not retain existing semantics: %+v", got)
	}
	foreignBefore := rewardRuleSnapshot(t, f, foreignRule)
	for _, id := range []string{foreignRule, "00000000-0000-4000-8000-000000000098"} {
		tenantGuestStatus(t, f.call("PATCH", "/api/v1/reward-rules/"+id, token, "", validBody), 404)
	}
	if rewardRuleSnapshot(t, f, foreignRule) != foreignBefore {
		t.Fatal("foreign rule changed")
	}
	// Omitted active and progressMode keep their existing defaults.
	body := fmt.Sprintf(`{"definitionId":%q,"eventType":"manual","threshold":1}`, original)
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/reward-rules/"+rule, token, "", body), 200)
	if err := json.Unmarshal([]byte(rewardRuleSnapshot(t, f, rule)), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Active || got.ProgressMode != "lifetime" || got.Priority != 0 || got.DefinitionID != original {
		t.Fatalf("update defaults changed: %+v", got)
	}
	before = rewardRuleSnapshot(t, f, rule)
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/reward-rules/"+rule, token, "", fmt.Sprintf(`{"definitionId":%q,"threshold":0}`, original)), 422)
	if rewardRuleSnapshot(t, f, rule) != before {
		t.Fatal("invalid threshold changed rule")
	}
}

func TestRewardRuleListHidesHistoricCrossTenantAssociations(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	var own, foreign, validRule, legacyRule, foreignRule string
	f.row(t, `INSERT INTO reward_definitions(company_id,name,is_active) VALUES($1,'Own inactive fixture',false) RETURNING id`, &own, f.companies[0])
	f.row(t, `INSERT INTO reward_definitions(company_id,name) VALUES($1,'Private foreign fixture') RETURNING id`, &foreign, f.companies[1])
	f.row(t, `INSERT INTO reward_rules(company_id,definition_id,event_type) VALUES($1,$2,'manual') RETURNING id`, &validRule, f.companies[0], own)
	// Synthetic historic corruption is inserted only in the disposable fixture schema.
	f.row(t, `INSERT INTO reward_rules(company_id,definition_id,event_type) VALUES($1,$2,'manual') RETURNING id`, &legacyRule, f.companies[0], foreign)
	f.row(t, `INSERT INTO reward_rules(company_id,definition_id,event_type) VALUES($1,$2,'manual') RETURNING id`, &foreignRule, f.companies[1], foreign)
	before := rewardRuleSnapshot(t, f, legacyRule)
	w := f.call("GET", "/api/v1/reward-rules", token, "", "")
	tenantGuestStatus(t, w, 200)
	var response struct {
		Data []struct {
			ID           string `json:"id"`
			DefinitionID string `json:"definitionId"`
			RewardName   string `json:"rewardName"`
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Data) != 1 || response.Data[0].ID != validRule || response.Data[0].DefinitionID != own || response.Data[0].RewardName != "Own inactive fixture" {
		t.Fatalf("list did not isolate definitions: %s", w.Body.String())
	}
	for _, private := range []string{foreign, legacyRule, foreignRule, "Private foreign fixture"} {
		if strings.Contains(w.Body.String(), private) {
			t.Fatal("list disclosed foreign association")
		}
	}
	if rewardRuleSnapshot(t, f, legacyRule) != before {
		t.Fatal("listing modified historic association")
	}
	// An owner can repair a historic association by selecting their own definition.
	body := fmt.Sprintf(`{"definitionId":%q,"eventType":"manual","threshold":1}`, own)
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/reward-rules/"+legacyRule, token, "", body), 200)
	w = f.call("GET", "/api/v1/reward-rules", token, "", "")
	tenantGuestStatus(t, w, 200)
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Data) != 2 || !strings.Contains(w.Body.String(), legacyRule) || strings.Contains(w.Body.String(), foreign) {
		t.Fatalf("repaired rule missing or foreign definition disclosed: %s", w.Body.String())
	}
}
