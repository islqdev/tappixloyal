package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Both endpoints use one snapshot and the same readiness/current-subscription
// rules. The optional company scope is applied before reading tenant children.
const adminCompanyStateSQL = `WITH scope AS (
 SELECT id,name,slug,status,created_at FROM companies
 WHERE deleted_at IS NULL AND created_at <= $2 AND ($1::text='' OR id=nullif($1,'')::uuid)
), members AS (
 SELECT m.company_id,u.id,u.first_name,u.last_name,u.email,u.phone,m.role,
 CASE WHEN u.status='blocked' OR m.status='suspended' THEN 'blocked'
 WHEN u.status='invited' OR m.status='invited' THEN 'invited' ELSE 'active' END AS status,u.created_at
 FROM company_memberships m JOIN scope c ON c.id=m.company_id JOIN users u ON u.id=m.user_id
 WHERE u.deleted_at IS NULL AND u.created_at <= $2 AND m.created_at <= $2
 UNION ALL
 SELECT u.company_id,u.id,u.first_name,u.last_name,u.email,u.phone,
 CASE WHEN u.role='company_owner' THEN 'owner' ELSE u.role::text END,u.status::text,u.created_at
 FROM users u JOIN scope c ON c.id=u.company_id
 WHERE u.deleted_at IS NULL AND u.created_at <= $2
 AND NOT EXISTS(SELECT 1 FROM company_memberships m WHERE m.company_id=u.company_id AND m.user_id=u.id)
), state AS (
 SELECT c.*,s.id AS subscription_id,s.plan_code,s.status AS subscription_status,s.amount,s.currency,s.billing_period,
 s.starts_at,s.current_period_ends_at,
 EXISTS(SELECT 1 FROM visits v WHERE v.company_id=c.id AND v.reversed_at IS NULL AND v.created_at <= $2) AS has_visit,
 (
  CASE coalesce(cs.branding->'guestPortal'->>'loyaltyMode','')
  WHEN 'stamps' THEN EXISTS(
   SELECT 1 FROM reward_rules rr JOIN reward_definitions rd ON rd.id=rr.definition_id AND rd.company_id=rr.company_id
   WHERE rr.company_id=c.id AND rr.id=cs.loyalty_reward_rule_id AND rd.id=cs.loyalty_reward_definition_id
   AND rr.is_active AND rd.is_active AND rd.deleted_at IS NULL AND rr.event_type IN('visit_created','visit_milestone')
   AND rr.threshold>0 AND (rd.inventory_total IS NULL OR rd.inventory_issued<rd.inventory_total))
  WHEN 'points' THEN (jsonb_typeof(cs.branding->'guestPortal'->'cashbackPercent')='number'
   AND cs.branding->'guestPortal'->'cashbackPercent' > '0'::jsonb
   AND cs.branding->'guestPortal'->'cashbackPercent' <= '50'::jsonb)
  WHEN 'discount' THEN (
   (jsonb_typeof(cs.branding->'guestPortal'->'discountValue')='number'
    AND cs.branding->'guestPortal'->'discountValue' > '0'::jsonb AND cs.branding->'guestPortal'->'discountValue' <= '90'::jsonb)
   OR (jsonb_typeof(cs.branding->'guestPortal'->'discountStart')='number'
    AND cs.branding->'guestPortal'->'discountStart' > '0'::jsonb AND cs.branding->'guestPortal'->'discountStart' <= '90'::jsonb))
  ELSE false END
  OR (coalesce(cs.branding->'guestPortal'->>'loyaltyMode','') IN('','points') AND EXISTS(
   SELECT 1 FROM loyalty_rules lr WHERE lr.company_id=c.id AND lr.is_active
   AND lr.event_type IN('visit_created','customer_registered')
   AND (lr.starts_at IS NULL OR lr.starts_at <= $2) AND (lr.ends_at IS NULL OR lr.ends_at > $2)
   AND jsonb_typeof(lr.actions->'amount')='number' AND lr.actions->'amount' > '0'::jsonb))
  OR (coalesce(cs.branding->'guestPortal'->>'loyaltyMode','')='' AND EXISTS(
   SELECT 1 FROM reward_rules rr JOIN reward_definitions rd ON rd.id=rr.definition_id AND rd.company_id=rr.company_id
   WHERE rr.company_id=c.id AND rr.is_active AND rd.is_active AND rd.deleted_at IS NULL
   AND rr.event_type IN('visit_created','visit_milestone') AND rr.threshold>0
   AND (rd.inventory_total IS NULL OR rd.inventory_issued<rd.inventory_total)))
 ) IS TRUE AS program_configured
 FROM scope c LEFT JOIN company_settings cs ON cs.company_id=c.id
 LEFT JOIN LATERAL (
  SELECT sub.* FROM subscriptions sub WHERE sub.company_id=c.id AND sub.created_at <= $2 AND sub.starts_at <= $2
  ORDER BY (sub.status IN('trial','active','past_due')) DESC,sub.created_at DESC,sub.id DESC LIMIT 1
 ) s ON true
)`

const adminAttentionSQL = adminCompanyStateSQL + `, attention AS (
 SELECT s.*,array_remove(ARRAY[
 CASE WHEN NOT program_configured THEN 'program_missing' END,
 CASE WHEN NOT has_visit THEN 'no_visit' END,
 CASE WHEN current_period_ends_at > $2 AND current_period_ends_at <= $2::timestamptz+interval '7 days' THEN 'subscription_expiring' END,
 CASE WHEN current_period_ends_at <= $2 THEN 'subscription_expired' END],NULL) AS reasons
 FROM state s
), filtered AS (
 SELECT a.* FROM attention a WHERE cardinality(reasons)>0 AND ($6::text='' OR $6=ANY(reasons))
 AND ($5::text='' OR strpos(lower(concat_ws(' ',a.name,a.slug)),lower($5))>0 OR EXISTS(
  SELECT 1 FROM members m WHERE m.company_id=a.id AND m.role='owner'
  AND strpos(lower(concat_ws(' ',m.first_name,m.last_name,m.email,m.phone)),lower($5))>0))
), page AS (
 SELECT * FROM filtered ORDER BY name,id LIMIT $3 OFFSET $4
)
SELECT jsonb_build_object('asOf',$2::timestamptz,'total',(SELECT count(*) FROM filtered),'limit',$3::int,'offset',$4::int,'items',coalesce((
 SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'slug',p.slug,'reasons',p.reasons,
 'ownerName',o.name,'ownerEmail',o.email,'subscriptionEndsAt',p.current_period_ends_at) ORDER BY p.name,p.id)
 FROM page p LEFT JOIN LATERAL (
  SELECT concat_ws(' ',m.first_name,nullif(m.last_name,'')) AS name,m.email FROM members m
  WHERE m.company_id=p.id AND m.role='owner'
  ORDER BY (m.status='active') DESC,m.created_at,m.id LIMIT 1
 ) o ON true),'[]'::jsonb))`

const adminCompanyOverviewSQL = adminCompanyStateSQL + `, recent_visits AS (
 SELECT v.id,v.customer_id AS "customerId",concat_ws(' ',g.first_name,nullif(g.last_name,'')) AS "customerName",
 b.name AS branch,v.points_added AS points,v.created_at AS "createdAt"
 FROM visits v JOIN scope c ON c.id=v.company_id
 LEFT JOIN customers g ON g.id=v.customer_id AND g.company_id=v.company_id AND g.deleted_at IS NULL
 LEFT JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id AND b.deleted_at IS NULL
 WHERE v.reversed_at IS NULL AND v.created_at <= $2 ORDER BY v.created_at DESC,v.id DESC LIMIT 10
), support AS (
 SELECT sr.id,sr.category,sr.subject,sr.message,sr.status,sr.created_at AS "createdAt",sr.updated_at AS "updatedAt"
 FROM support_requests sr JOIN scope c ON c.id=sr.company_id
 WHERE sr.created_at <= $2 ORDER BY sr.created_at DESC,sr.id DESC LIMIT 10
), audit AS (
 SELECT l.id::text AS id,l.actor_id AS "actorId",nullif(concat_ws(' ',u.first_name,nullif(u.last_name,'')),'') AS "actorName",
 l.action,l.entity_type AS "entityType",l.entity_id AS "entityId",l.created_at AS "createdAt",
 coalesce(l.after_data->>'reason',l.after_data#>>'{details,reason}',to_jsonb(l)#>>'{details,reason}') AS reason
 FROM audit_logs l JOIN scope c ON l.company_id=c.id OR (l.company_id IS NULL AND l.entity_type='company' AND l.entity_id=c.id)
 LEFT JOIN users u ON u.id=l.actor_id AND u.deleted_at IS NULL
 WHERE l.created_at <= $2 ORDER BY l.created_at DESC,l.id DESC LIMIT 20
), campaign_page AS (
 SELECT mc.id,mc.company_id,mc.name,mc.channel,mc.status,mc.created_at,mc.sent_at
 FROM marketing_campaigns mc JOIN scope c ON c.id=mc.company_id
 WHERE mc.created_at <= $2 ORDER BY mc.created_at DESC,mc.id DESC LIMIT 10
), sent AS (
 SELECT r.campaign_id,r.company_id,r.customer_id,r.sent_at FROM campaign_recipients r
 JOIN campaign_page p ON p.id=r.campaign_id AND p.company_id=r.company_id
 JOIN customers u ON u.id=r.customer_id AND u.company_id=r.company_id
 WHERE r.experiment_group='treatment' AND r.status='sent' AND r.sent_at IS NOT NULL AND r.sent_at <= $2
), observed AS (
 SELECT s.campaign_id,s.customer_id,count(*) AS visits FROM sent s
 JOIN visits v ON v.company_id=s.company_id AND v.customer_id=s.customer_id
 JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 WHERE v.reversed_at IS NULL AND v.created_at>=s.sent_at AND v.created_at<s.sent_at+interval '168 hours' AND v.created_at <= $2
 GROUP BY s.campaign_id,s.customer_id
)
SELECT jsonb_build_object(
 'company',jsonb_build_object('id',s.id,'name',s.name,'slug',s.slug,'status',s.status,'createdAt',s.created_at),
 'owners',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.id,'firstName',m.first_name,'lastName',m.last_name,
  'name',concat_ws(' ',m.first_name,nullif(m.last_name,'')),'email',m.email,'phone',m.phone,'status',m.status)
  ORDER BY (m.status='active') DESC,m.created_at,m.id) FROM members m WHERE m.company_id=s.id AND m.role='owner'),'[]'::jsonb),
 'subscription',CASE WHEN s.subscription_id IS NULL THEN NULL ELSE jsonb_build_object('id',s.subscription_id,
  'planCode',s.plan_code,'status',s.subscription_status,'amount',s.amount,'currency',s.currency,'billingPeriod',s.billing_period,
  'startsAt',s.starts_at,'currentPeriodEndsAt',s.current_period_ends_at) END,
 'setup',jsonb_build_object('programConfigured',s.program_configured,'hasVisit',s.has_visit),
 'metrics',jsonb_build_object(
  'guests',(SELECT count(*) FROM customers g WHERE g.company_id=s.id AND g.deleted_at IS NULL AND g.created_at <= $2),
  'staff',(SELECT count(*) FROM members m WHERE m.company_id=s.id),
  'visitsToday',(SELECT count(*) FROM visits v WHERE v.company_id=s.id AND v.reversed_at IS NULL AND v.created_at <= $2
   AND v.created_at >= (date_trunc('day',$2::timestamptz AT TIME ZONE 'Asia/Almaty') AT TIME ZONE 'Asia/Almaty'))),
 'recentVisits',coalesce((SELECT jsonb_agg(to_jsonb(v)||jsonb_build_object('customerName',nullif(v."customerName",'')) ORDER BY v."createdAt" DESC,v.id DESC) FROM recent_visits v),'[]'::jsonb),
 'supportRequests',coalesce((SELECT jsonb_agg(to_jsonb(sr) ORDER BY sr."createdAt" DESC,sr.id DESC) FROM support sr),'[]'::jsonb),
 'audit',coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l."createdAt" DESC,l.id::bigint DESC) FROM audit l),'[]'::jsonb),
 'campaigns',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'channel',p.channel,'status',p.status,
  'createdAt',p.created_at,'sentAt',p.sent_at,'windowDays',7,
  'recipients',(SELECT count(*) FROM campaign_recipients r WHERE r.company_id=p.company_id AND r.campaign_id=p.id),
  'treatmentRecipients',(SELECT count(*) FROM campaign_recipients r WHERE r.company_id=p.company_id AND r.campaign_id=p.id AND r.experiment_group='treatment'),
  'controlRecipients',(SELECT count(*) FROM campaign_recipients r WHERE r.company_id=p.company_id AND r.campaign_id=p.id AND r.experiment_group='holdout'),
  'failedRecipients',(SELECT count(*) FROM campaign_recipients r WHERE r.company_id=p.company_id AND r.campaign_id=p.id AND r.status='failed'),
  'sentRecipients',(SELECT count(*) FROM sent x WHERE x.campaign_id=p.id),
  'uniqueVisitors',(SELECT count(*) FROM observed o WHERE o.campaign_id=p.id),
  'visits',(SELECT coalesce(sum(o.visits),0) FROM observed o WHERE o.campaign_id=p.id)) ORDER BY p.created_at DESC,p.id DESC) FROM campaign_page p),'[]'::jsonb),
 'asOf',$2::timestamptz,'timezone','Asia/Almaty','emailTransport',$3::text) FROM state s`

func (a *api) adminAttention(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	search := strings.TrimSpace(r.URL.Query().Get("q"))
	reason := r.URL.Query().Get("reason")
	if len(search) > 160 {
		fail(w, 422, "INVALID_FILTER", "Search must not exceed 160 bytes")
		return
	}
	switch reason {
	case "", "program_missing", "no_visit", "subscription_expiring", "subscription_expired":
	default:
		fail(w, 422, "INVALID_FILTER", "Invalid attention reason")
		return
	}
	limit, offset := 100, 0
	for key, target := range map[string]*int{"limit": &limit, "offset": &offset} {
		if r.URL.Query().Has(key) {
			value, err := strconv.Atoi(r.URL.Query().Get(key))
			if err != nil {
				fail(w, 422, "INVALID_FILTER", "Invalid pagination")
				return
			}
			*target = value
		}
	}
	if limit < 1 || limit > 500 || offset < 0 || offset > 1000000 {
		fail(w, 422, "INVALID_FILTER", "Invalid pagination")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var result json.RawMessage
	if err := a.db.QueryRow(ctx, adminAttentionSQL, "", time.Now().UTC(), limit, offset, search, reason).Scan(&result); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Could not load companies requiring attention")
		return
	}
	write(w, 200, envelope{Success: true, Data: result})
}

func (a *api) adminCompanyOverview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := r.PathValue("id")
	var parsed pgtype.UUID
	if len(id) != 36 || id[8] != '-' || id[13] != '-' || id[18] != '-' || id[23] != '-' || parsed.Scan(id) != nil {
		fail(w, 422, "INVALID_COMPANY_ID", "Invalid company ID")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var result json.RawMessage
	err := a.db.QueryRow(ctx, adminCompanyOverviewSQL, id, time.Now().UTC(), campaignEmailTransport(envValue("SMTP_HOST", "mailpit"))).Scan(&result)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "COMPANY_NOT_FOUND", "Company not found")
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Could not load company overview")
		return
	}
	write(w, 200, envelope{Success: true, Data: result})
}
