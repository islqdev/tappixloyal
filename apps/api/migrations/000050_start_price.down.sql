UPDATE plans_v2
SET monthly_price = 7990,
    annual_price = 79900,
    updated_at = now()
WHERE code = 'starter';
