package httpapi

// Shared by dashboard setup and admin readiness. Requires company c, settings cs,
// and an as-of timestamp in $2; legacy programs retain their existing fallback.
const loyaltyProgramReadySQL = `(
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
 ) IS TRUE`
