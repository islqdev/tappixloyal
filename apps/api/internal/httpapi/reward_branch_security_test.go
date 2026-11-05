package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRewardCannotBeRedeemedOutsideDefinitionBranches(t *testing.T) {
	f := newTenantGuestFixture(t)
	company := f.companies[0]
	var allowedBranch, disallowedBranch, definition, reward string
	f.row(t, `INSERT INTO branches(company_id,name,address) VALUES($1,'Allowed','Fixture') RETURNING id`, &allowedBranch, company)
	f.row(t, `INSERT INTO branches(company_id,name,address) VALUES($1,'Disallowed','Fixture') RETURNING id`, &disallowedBranch, company)
	f.exec(t, `UPDATE users SET branch_id=$3 WHERE company_id=$1 AND id=$2`, company, f.staff[0], disallowedBranch)
	f.row(t, `INSERT INTO reward_definitions(company_id,name,branch_ids) VALUES($1,'Branch-only reward',ARRAY[$2::uuid]) RETURNING id`, &definition, company, allowedBranch)
	f.row(t, `INSERT INTO customer_rewards(company_id,customer_id,definition_id,name,status) VALUES($1,$2,$3,'Branch-only reward','available') RETURNING id`, &reward, company, f.customers[0], definition)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/rewards/"+reward+"/redeem", strings.NewReader(fmt.Sprintf(`{"branchId":%q,"idempotencyKey":"branch-security"}`, disallowedBranch)))
	req.SetPathValue("id", reward)
	req = req.WithContext(context.WithValue(req.Context(), identityKey, tokenClaims{Subject: f.staff[0], CompanyID: company, Role: "employee"}))
	rec := httptest.NewRecorder()
	f.a.redeemReward(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "REWARD_BRANCH_FORBIDDEN") {
		t.Fatalf("restricted reward redeemed in wrong branch: %d %s", rec.Code, rec.Body.String())
	}
}
