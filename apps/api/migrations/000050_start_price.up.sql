-- Update the public catalogue only. Existing subscription amounts are contractual
-- snapshots and must not change when the price for new customers changes.
UPDATE plans_v2
SET monthly_price = 9990,
    annual_price = 99900,
    updated_at = now()
WHERE code = 'starter';
