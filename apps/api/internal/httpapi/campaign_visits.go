package httpapi

// Observe valid visits after each accepted send, without claiming causality.
// The half-open window excludes a visit exactly at the next period boundary.
const campaignVisitsSQL = `WITH sent AS (
 SELECT r.company_id,r.customer_id,r.sent_at
 FROM campaign_recipients r
 JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.company_id=r.company_id
 JOIN customers u ON u.id=r.customer_id AND u.company_id=r.company_id
 WHERE r.company_id=$1 AND r.campaign_id=$2
 AND r.experiment_group='treatment' AND r.status='sent'
 AND r.sent_at IS NOT NULL AND r.sent_at<=now()
), observed AS (
 SELECT s.customer_id,count(*) AS visit_count
 FROM sent s JOIN visits v ON v.company_id=s.company_id AND v.customer_id=s.customer_id
 JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 WHERE v.reversed_at IS NULL AND v.created_at>=s.sent_at
 AND v.created_at<s.sent_at+make_interval(hours=>$3::integer*24)
 AND v.created_at<=now()
 GROUP BY s.customer_id
) SELECT (SELECT count(*) FROM sent),count(*),coalesce(sum(visit_count),0) FROM observed`
