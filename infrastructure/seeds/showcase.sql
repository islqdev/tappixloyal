-- Opt-in showcase only. Invoke seed-showcase.mjs after exact-target approval.
-- The runner supplies a single transaction; direct autocommit execution fails closed.
SELECT set_config('showcase.database', :'demo_database', true) IS NOT NULL AS database_set,
       set_config('showcase.user', :'demo_user', true) IS NOT NULL AS user_set,
       set_config('showcase.owner_password', :'owner_password', true) IS NOT NULL AS password_set \gset
SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '45s';
SET LOCAL TIME ZONE 'Asia/Almaty';

DO $showcase$
DECLARE
  tenant constant uuid := 'de000001-0000-4000-8000-000000000001';
  owner_id uuid := gen_random_uuid();
  staff_id uuid := gen_random_uuid();
  branch_ids uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
  definition_ids uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  rule_id uuid := gen_random_uuid();
  device_id uuid := gen_random_uuid();
  guest_id uuid; visit_id uuid; sale_id uuid; ledger_id uuid; progress_id uuid;
  reward_id uuid; milestone_visit uuid;
  names text[] := ARRAY['Анна','Михаил','Елена','Александр','Мария','Дмитрий',
                         'Ольга','Сергей','Ирина','Андрей','Наталья','Павел'];
  visit_counts integer[] := ARRAY[8,7,6,5,4,3,2,1,0,6,4,2];
  reward_names text[] := ARRAY['Капучино в подарок','Круассан к завтраку','Скидка 10% на десерты'];
  reward_descriptions text[] := ARRAY['За каждые пять посещений', 'Комплимент от кофейни', 'Для следующего чаепития'];
  moment timestamptz := date_trunc('day', now()) + interval '10 hours';
  visited_at timestamptz; issued_at timestamptz; expires_at timestamptz;
  reward_status text; price integer; i integer; j integer; k integer;
BEGIN
  IF current_database() IS DISTINCT FROM current_setting('showcase.database', true)
     OR current_user IS DISTINCT FROM current_setting('showcase.user', true) THEN
    RAISE EXCEPTION 'Refusing: connected database or role does not match the approved target';
  END IF;
  IF current_setting('showcase.owner_password', true) IS NULL OR
     current_setting('showcase.owner_password', true) !~ '^[A-Za-z0-9_-]{32}$' THEN
    RAISE EXCEPTION 'Refusing: private generated demo password required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '000052') THEN
    RAISE EXCEPTION 'Refusing: apply the existing schema through migration 000052 first';
  END IF;
  PERFORM set_config('app.company_id', tenant::text, true);
  PERFORM pg_advisory_xact_lock(9302026, 5);
  IF EXISTS (SELECT 1 FROM companies WHERE id = tenant OR slug = 'demo-teply-dvor') THEN
    IF EXISTS (SELECT 1 FROM companies c JOIN audit_logs a ON a.company_id = c.id
               WHERE c.id = tenant AND c.slug = 'demo-teply-dvor' AND c.deleted_at IS NULL
                 AND a.action = 'showcase.seeded.v1'
                 AND a.after_data @> '{"demo":true,"fixture":"teply-dvor-v1"}'::jsonb) THEN
      IF NOT EXISTS (SELECT 1 FROM users WHERE company_id = tenant AND email = 'owner@teply-dvor.example.invalid'
                     AND deleted_at IS NULL AND password_hash = crypt(current_setting('showcase.owner_password'),password_hash)) THEN
        RAISE EXCEPTION 'Refusing: existing demo owner does not match the private credentials file; no password reset performed';
      END IF;
      PERFORM set_config('showcase.result', 'SHOWCASE_EXISTS', true);
      RETURN;
    END IF;
    RAISE EXCEPTION 'Showcase identity collision; existing data was not changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plans_v2 WHERE code = 'growth' AND status = 'active') THEN
    RAISE EXCEPTION 'Refusing: active growth plan is missing';
  END IF;

  INSERT INTO companies(id,name,slug,category,email,address,city,timezone,language,currency)
  VALUES(tenant,'Кофейня «Тёплый двор» (демо)','demo-teply-dvor','Кофейня',
    'hello@teply-dvor.example.invalid','Демонстрационный адрес: площадь Кофейная, 1',
    'Алматы','Asia/Almaty','ru','KZT');
  INSERT INTO branches(id,company_id,name,address,working_hours) VALUES
    (branch_ids[1],tenant,'У парка','Демонстрационный адрес: площадь Кофейная, 1',
     '{"mon":"08:00-21:00","tue":"08:00-21:00","wed":"08:00-21:00","thu":"08:00-21:00","fri":"08:00-22:00","sat":"09:00-22:00","sun":"09:00-21:00"}'),
    (branch_ids[2],tenant,'На набережной','Демонстрационный адрес: набережная Чайная, 2',
     '{"mon":"09:00-21:00","tue":"09:00-21:00","wed":"09:00-21:00","thu":"09:00-21:00","fri":"09:00-22:00","sat":"09:00-22:00","sun":"09:00-21:00"}');
  INSERT INTO users(id,company_id,branch_id,first_name,last_name,email,password_hash,role,status,must_change_password) VALUES
    (owner_id,tenant,branch_ids[1],'Управляющий','кофейни','owner@teply-dvor.example.invalid',
     crypt(current_setting('showcase.owner_password'),gen_salt('bf',12)),'company_owner','active',false),
    (staff_id,tenant,branch_ids[1],'Бариста','старшей смены','barista@teply-dvor.example.invalid',
     crypt(encode(gen_random_bytes(32),'hex'),gen_salt('bf',10)),'employee','blocked',true);
  INSERT INTO company_memberships(company_id,user_id,role,status) VALUES
    (tenant,owner_id,'owner','active'),(tenant,staff_id,'staff','suspended');
  INSERT INTO subscriptions(company_id,plan_code,status,amount,currency,billing_period,starts_at,current_period_ends_at)
    SELECT tenant,code,'trial',monthly_price,currency,'monthly',now(),now()+interval '90 days'
    FROM plans_v2 WHERE code = 'growth';
  INSERT INTO company_modules(company_id,module_code,enabled)
    SELECT tenant,code,code IN ('core','crm','loyalty','analytics','reviews') FROM modules;
  INSERT INTO subscription_overrides(company_id,entitlement_code,enabled,limit_value,reason,created_by)
    SELECT tenant,code,false,0,'Демонстрационные данные: отправка сообщений отключена',owner_id
    FROM unnest(ARRAY['messages_monthly','whatsapp','email','sms','telegram','campaigns','integrations','api']) AS code;
  INSERT INTO devices(id,company_id,branch_id,kind,name,token,destination)
    VALUES(device_id,tenant,branch_ids[1],'qr','Карта гостя', 'demo-teply-dvor','join');
  INSERT INTO smart_links(company_id,branch_id,device_id,slug,source)
    VALUES(tenant,branch_ids[1],device_id,'main','qr');
  FOR k IN 1..3 LOOP
    INSERT INTO reward_definitions(id,company_id,name,description,reward_type,value,validity_days,
      repeatable,inventory_issued,created_by)
    VALUES(definition_ids[k],tenant,reward_names[k],reward_descriptions[k]||'. Демонстрационные данные.',
      CASE WHEN k = 3 THEN 'discount' ELSE 'gift' END,CASE WHEN k = 3 THEN 10 ELSE 0 END,
      CASE WHEN k = 2 THEN 7 ELSE 30 END,k = 1,CASE WHEN k = 1 THEN 5 ELSE 1 END,owner_id);
  END LOOP;
  INSERT INTO reward_rules(id,company_id,definition_id,event_type,threshold,progress_mode,priority)
    VALUES(rule_id,tenant,definition_ids[1],'visit_created',5,'repeat',10);
  INSERT INTO loyalty_rules(company_id,name,event_type,actions) VALUES
    (tenant,'Бонусы за посещение','visit_created','{"type":"credit_points","amount":20}'),
    (tenant,'Кофе за пять посещений','visit_milestone','{"type":"reward","visits":5,"rewardName":"Капучино в подарок"}');
  INSERT INTO company_settings(company_id,branding,notifications,loyalty_reward_definition_id,loyalty_reward_rule_id)
  VALUES(tenant,'{"demo":true,"fixture":"teply-dvor-v1","guestPortal":{"welcomeTitle":"Кофейня «Тёплый двор» (демо)","welcomeText":"Демонстрационные данные. Все гости, покупки и награды вымышлены.","primaryColor":"#23765B","loyaltyMode":"stamps","stampsTarget":5,"stampReward":"Капучино в подарок","promotionsEnabled":false,"requireEmail":false,"showGender":false,"referralBonus":0,"whatsapp":"","instagram":"","website":"","mapUrl":""}}',
    '{"email":false,"sms":false,"whatsapp":false,"telegram":false}',definition_ids[1],rule_id);

  FOR i IN 1..array_length(names,1) LOOP
    guest_id := gen_random_uuid();
    milestone_visit := NULL;
    INSERT INTO customers(id,company_id,first_name,phone,total_points,total_visits,level,city,customer_code,created_at)
    VALUES(guest_id,tenant,names[i],'Демо-контакт '||lpad(i::text,2,'0'),visit_counts[i]*20,
      visit_counts[i],CASE WHEN visit_counts[i] >= 50 THEN 'vip' WHEN visit_counts[i] >= 25 THEN 'gold'
                          WHEN visit_counts[i] >= 10 THEN 'silver' ELSE 'basic' END,'Алматы',
      lpad((930000+i)::text,6,'0'),moment-make_interval(days => visit_counts[i]*5+i+3));
    FOR j IN 1..visit_counts[i] LOOP
      sale_id := gen_random_uuid(); visit_id := gen_random_uuid(); ledger_id := gen_random_uuid();
      visited_at := moment-make_interval(days => (visit_counts[i]-j)*5+i);
      price := 1200+(i%3)*100;
      INSERT INTO sales_transactions(id,company_id,branch_id,customer_id,provider,external_id,status,
        occurred_at,gross_amount,cash_paid_amount,net_amount,currency,receipt_number,employee_id,source,metadata,created_at)
      VALUES(sale_id,tenant,branch_ids[1+(i%2)],guest_id,'demo','coffee-'||i||'-'||j,'completed',
        visited_at,price+800,price+800,price+800,'KZT','КФ-'||i||'-'||j,staff_id,'manual',
        '{"demo":true,"fixture":"teply-dvor-v1"}',visited_at);
      INSERT INTO sales_transaction_items(company_id,transaction_id,name,category,quantity,unit_price,gross_amount,net_amount,metadata,created_at) VALUES
        (tenant,sale_id,CASE WHEN i%2 = 0 THEN 'Латте' ELSE 'Капучино' END,'Кофе',1,price,price,price,'{"demo":true}',visited_at),
        (tenant,sale_id,'Круассан сливочный','Выпечка',1,800,800,800,'{"demo":true}',visited_at);
      INSERT INTO payments(company_id,transaction_id,payment_type,amount,currency,occurred_at,metadata,created_at)
        VALUES(tenant,sale_id,CASE WHEN i%3 = 0 THEN 'cash' ELSE 'card' END,price+800,'KZT',visited_at,'{"demo":true}',visited_at);
      INSERT INTO visits(id,company_id,branch_id,customer_id,employee_id,points_added,comment,sales_transaction_id,created_at)
        VALUES(visit_id,tenant,branch_ids[1+(i%2)],guest_id,staff_id,20,'Кофе и выпечка. Демонстрационные данные.',sale_id,visited_at);
      INSERT INTO bonus_ledger(id,company_id,customer_id,visit_id,created_by,operation,amount,balance_after,description,sales_transaction_id,created_at)
        VALUES(ledger_id,tenant,guest_id,visit_id,staff_id,'credit',20,j*20,'Бонусы за посещение. Демонстрационные данные.',sale_id,visited_at);
      INSERT INTO bonus_lots(company_id,customer_id,source_ledger_id,source_transaction_id,issued_amount,
        remaining_amount,monetary_value,issued_at,activates_at,metadata,created_at)
        VALUES(tenant,guest_id,ledger_id,sale_id,20,20,20,visited_at,visited_at,'{"demo":true}',visited_at);
      IF j = 5 THEN milestone_visit := visit_id; END IF;
    END LOOP;
    progress_id := gen_random_uuid();
    INSERT INTO customer_reward_progress(id,company_id,customer_id,rule_id,cycle_key,current_value,target_value,status,completed_at)
    VALUES(progress_id,tenant,guest_id,rule_id,'lifetime',
      CASE WHEN visit_counts[i] = 5 THEN 5 ELSE visit_counts[i]%5 END,5,
      CASE WHEN visit_counts[i] >= 5 THEN 'completed' WHEN visit_counts[i] = 0 THEN 'locked' ELSE 'in_progress' END,
      CASE WHEN visit_counts[i] >= 5 THEN moment-make_interval(days => (visit_counts[i]-5)*5+i) END);
    FOR k IN 1..3 LOOP
      IF (k = 1 AND visit_counts[i] < 5) OR (k = 2 AND i <> 3) OR (k = 3 AND i <> 7) THEN CONTINUE; END IF;
      reward_id := gen_random_uuid();
      issued_at := CASE WHEN k = 1 THEN moment-make_interval(days => (visit_counts[i]-5)*5+i)
                        WHEN k = 2 THEN moment-interval '20 days' ELSE moment-interval '2 days' END;
      expires_at := issued_at+make_interval(days => CASE WHEN k = 2 THEN 7 ELSE 30 END);
      reward_status := CASE WHEN k = 2 THEN 'expired' WHEN k = 1 AND i = 1 THEN 'redeemed' ELSE 'available' END;
      INSERT INTO customer_rewards(id,company_id,customer_id,source_visit_id,name,description,status,issued_at,
        expires_at,redeemed_at,redeemed_by,definition_id,rule_id,progress_id,idempotency_key,metadata)
      VALUES(reward_id,tenant,guest_id,CASE WHEN k = 1 THEN milestone_visit END,reward_names[k],
        reward_descriptions[k]||'. Демонстрационные данные.',reward_status,issued_at,expires_at,
        CASE WHEN reward_status = 'redeemed' THEN issued_at+interval '1 day' END,
        CASE WHEN reward_status = 'redeemed' THEN staff_id END,definition_ids[k],
        CASE WHEN k = 1 THEN rule_id END,CASE WHEN k = 1 THEN progress_id END,
        CASE WHEN k = 1 THEN 'rule:'||rule_id||':'||guest_id||':1' ELSE 'showcase:'||i||':'||k END,'{"demo":true}');
      INSERT INTO reward_transactions(company_id,reward_id,customer_id,actor_id,operation,to_status,reason,metadata,created_at)
        VALUES(tenant,reward_id,guest_id,owner_id,'issued','available','Награда гостю. Демонстрационные данные.','{"demo":true}',issued_at);
      IF reward_status <> 'available' THEN
        INSERT INTO reward_transactions(company_id,reward_id,customer_id,actor_id,operation,from_status,to_status,reason,metadata,created_at)
        VALUES(tenant,reward_id,guest_id,CASE WHEN reward_status = 'redeemed' THEN staff_id END,
          reward_status,'available',reward_status,
          CASE WHEN reward_status = 'redeemed' THEN 'Капучино выдан гостю. Демонстрационные данные.'
               ELSE 'Срок действия комплимента завершён. Демонстрационные данные.' END,
          '{"demo":true}',CASE WHEN reward_status = 'redeemed' THEN issued_at+interval '1 day' ELSE expires_at END);
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM customers WHERE company_id = tenant) <> 12
     OR (SELECT count(*) FROM visits WHERE company_id = tenant) <> 48
     OR (SELECT count(*) FROM sales_transactions WHERE company_id = tenant) <> 48
     OR (SELECT count(*) FROM customer_rewards WHERE company_id = tenant) <> 7
     OR (SELECT count(*) FROM reward_transactions WHERE company_id = tenant) <> 9 THEN
    RAISE EXCEPTION 'Showcase count invariant failed';
  END IF;
  IF EXISTS (SELECT 1 FROM customers c WHERE c.company_id = tenant AND (
      c.total_visits <> (SELECT count(*) FROM visits v WHERE v.company_id = tenant AND v.customer_id = c.id)
      OR c.total_points <> (SELECT coalesce(sum(b.amount),0) FROM bonus_ledger b WHERE b.company_id = tenant AND b.customer_id = c.id)
      OR c.total_points <> (SELECT coalesce(sum(l.remaining_amount),0) FROM bonus_lots l WHERE l.company_id = tenant AND l.customer_id = c.id)
    )) OR EXISTS (SELECT 1 FROM sales_transactions s WHERE s.company_id = tenant AND (
      s.net_amount <> (SELECT sum(p.amount) FROM payments p WHERE p.company_id = tenant AND p.transaction_id = s.id)
      OR s.net_amount <> (SELECT sum(t.net_amount) FROM sales_transaction_items t WHERE t.company_id = tenant AND t.transaction_id = s.id)
    )) THEN
    RAISE EXCEPTION 'Showcase history reconciliation failed';
  END IF;
  -- This marker commits with all rows; a rerun never repairs or overwrites an existing tenant.
  INSERT INTO audit_logs(company_id,actor_id,action,entity_type,entity_id,after_data)
    VALUES(tenant,owner_id,'showcase.seeded.v1','company',tenant,
      '{"demo":true,"fixture":"teply-dvor-v1","description":"Демонстрационные данные. Все сведения вымышлены."}');
  PERFORM set_config('showcase.result', 'SHOWCASE_CREATED', true);
END;
$showcase$;
SELECT current_setting('showcase.result');
