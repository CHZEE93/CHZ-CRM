-- PHASE 4 성능 측정용 대량 시드 (기업 1개분). psql 스크립트 — 관리자(부트스트랩) 연결로 실행한다.
-- 결정적: 난수 없이 md5(tag, 용도, 번호)로 값을 정한다. 같은 변수면 같은 데이터(id 포함)가 나온다.
-- 제약·복합 FK·번호 유일성은 그대로 지킨다(FK·CHECK를 끄지 않는다). 값은 모두 가상.
--
-- 변수(-v): tag(A|B) company_name rep_email anchor(기준 시각) n_extra_reps
--           n_acc n_lead n_opp n_act n_task n_quote n_audit n_prod
-- 사용법·전제는 README.md. 이 파일은 seed.sh가 변수를 채워 부른다.
\set ON_ERROR_STOP on
\timing on

SELECT set_config('perf.tag', :'tag', false);
SELECT id AS company_id FROM company WHERE name = :'company_name' \gset
SELECT id AS sys_user FROM app_user WHERE email = 'system@system.crm.invalid' \gset
SELECT count(*) AS existing FROM account WHERE company_id = :'company_id' \gset
\if :existing
  \echo '이미 시드된 기업이다. 빈 볼륨에서 다시 시작하라(README).'
  \quit
\endif

-- ---------------------------------------------------------------- 도우미 (세션 한정)
CREATE FUNCTION pg_temp.r(salt text, i bigint) RETURNS float8 LANGUAGE sql STABLE AS
$$ SELECT (('x' || substr(md5(current_setting('perf.tag') || salt || ':' || i::text), 1, 8))::bit(32)::bigint)::float8
          / 4294967296.0 $$;
CREATE FUNCTION pg_temp.pick(salt text, i bigint, n int) RETURNS int LANGUAGE sql STABLE AS
$$ SELECT 1 + floor(pg_temp.r(salt, i) * n)::int $$;
CREATE FUNCTION pg_temp.uid(kind text, i bigint) RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT md5(current_setting('perf.tag') || ':' || kind || ':' || i::text)::uuid $$;

CREATE TEMP TABLE words AS SELECT
  ARRAY['한빛','대성','미래','서울','동양','삼정','우리','세광','태평','금강','신한','넥스트','그린','블루','스마트','한국','대한','동아','유니','코리아',
        '아주','한솔','제일','광명','청운','새롬','다온','이노','포스','에코','오션','하나','진성','예성','국제','중앙','남부','북부','영남','호남'] AS w1,
  ARRAY['전자','산업','시스템즈','테크','물산','에너지','솔루션','건설','화학','푸드','로직스','네트웍스','메디칼','바이오','오토','소재','정밀','통상','엔지니어링','패키징'] AS w2,
  ARRAY['김','이','박','최','정','강','조','윤','장','임','한','오','서','신','권','황','안','송','류','홍'] AS sn,
  ARRAY['민준','서연','지호','하은','도윤','수아','예준','지우','시우','서윤','주원','채원','건우','지민','우진','하윤','선우','다은','현우','유진'] AS gn;

-- ---------------------------------------------------------------- 사용자 (영업 담당자 확장)
INSERT INTO app_user (id, email, password_hash, display_name, status, is_system, created_at, updated_at)
SELECT pg_temp.uid('user', g), format('perf-rep-%s-%s@example.invalid', lower(:'tag'), lpad(g::text, 2, '0')),
       (SELECT password_hash FROM app_user WHERE email = :'rep_email'),
       format('영업담당 %s%s', :'tag', lpad(g::text, 2, '0')), 'ACTIVE', false,
       :'anchor'::timestamptz - interval '400 days', :'anchor'::timestamptz - interval '400 days'
FROM generate_series(1, :n_extra_reps) g;

INSERT INTO company_membership (id, company_id, user_id, status, is_default, created_at, updated_at)
SELECT pg_temp.uid('mem', g), :'company_id', pg_temp.uid('user', g), 'ACTIVE', true,
       :'anchor'::timestamptz - interval '400 days', :'anchor'::timestamptz - interval '400 days'
FROM generate_series(1, :n_extra_reps) g;

INSERT INTO membership_role (id, company_id, created_at, updated_at, created_by, updated_by, membership_id, role_id)
SELECT pg_temp.uid('mrole', g), :'company_id', :'anchor'::timestamptz - interval '400 days',
       :'anchor'::timestamptz - interval '400 days', :'sys_user', :'sys_user', pg_temp.uid('mem', g),
       (SELECT id FROM role WHERE company_id = :'company_id' AND code = 'SALES_REP')
FROM generate_series(1, :n_extra_reps) g;

CREATE TEMP TABLE reps AS
SELECT row_number() OVER (ORDER BY (u.email <> :'rep_email'), u.email) AS idx, m.user_id
FROM membership_role mr
JOIN role r ON r.id = mr.role_id AND r.code = 'SALES_REP' AND r.company_id = :'company_id'
JOIN company_membership m ON m.id = mr.membership_id
JOIN app_user u ON u.id = m.user_id
WHERE mr.company_id = :'company_id';
CREATE TEMP TABLE repa AS SELECT array_agg(user_id ORDER BY idx) AS a, count(*)::int AS n FROM reps;
SELECT n AS n_reps FROM repa \gset
SELECT m.user_id AS mgr_user FROM membership_role mr
  JOIN role r ON r.id = mr.role_id AND r.code = 'SALES_MANAGER' AND r.company_id = :'company_id'
  JOIN company_membership m ON m.id = mr.membership_id WHERE mr.company_id = :'company_id' LIMIT 1 \gset

-- ---------------------------------------------------------------- 기준 정보 참조
CREATE TEMP TABLE cv AS
SELECT cs.code AS set_code, cv.code, cv.id, row_number() OVER (PARTITION BY cs.code ORDER BY cv.sort_order) AS rn
FROM code_value cv JOIN code_set cs ON cs.id = cv.code_set_id
WHERE cv.company_id = :'company_id' AND cv.is_active;
CREATE TEMP TABLE cva AS
SELECT set_code, array_agg(id ORDER BY rn) AS a FROM cv GROUP BY set_code;
CREATE TEMP TABLE stg AS
SELECT stage_key, id, pipeline_id FROM pipeline_stage WHERE company_id = :'company_id';
SELECT pipeline_id AS pipeline_id FROM stg LIMIT 1 \gset
SELECT id AS st_q FROM stg WHERE stage_key = 'QUALIFICATION' \gset
SELECT id AS st_p FROM stg WHERE stage_key = 'PROPOSAL' \gset
SELECT id AS st_n FROM stg WHERE stage_key = 'NEGOTIATION' \gset
SELECT id AS st_w FROM stg WHERE stage_key = 'WON' \gset
SELECT id AS st_l FROM stg WHERE stage_key = 'LOST' \gset
SELECT id AS uom_id, code AS uom_code FROM unit_of_measure WHERE company_id = :'company_id' ORDER BY code LIMIT 1 \gset
SELECT id AS tax_id FROM tax_rate WHERE company_id = :'company_id' AND is_default \gset


-- ---------------------------------------------------------------- 고객
CREATE TEMP TABLE acc_gen AS
SELECT g AS i, pg_temp.uid('acc', g) AS id,
       (SELECT a FROM repa)[pg_temp.pick('acc.own', g, :n_reps)] AS own,
       pg_temp.pick('acc.nc', g, 4) AS nc,
       :'anchor'::timestamptz - (pg_temp.r('acc.age', g) * 700) * interval '1 day' AS created_at,
       (SELECT w1[1 + (g - 1) % 40] || w2[1 + ((g - 1) / 40) % 20] FROM words) AS base_name
FROM generate_series(1, :n_acc) g;

INSERT INTO account (id, company_id, created_at, updated_at, created_by, updated_by, version, account_number, name,
                     name_normalized, jurisdiction, registration_type, registration_no, registration_no_normalized,
                     classification_code, phone, phone_e164, website_domain, status, archived_at, owner_user_id)
SELECT a.id, :'company_id', a.created_at,
       a.created_at + (:'anchor'::timestamptz - a.created_at) * pg_temp.r('acc.upd', a.i),
       a.own, a.own, 1, 'C-' || lpad(a.i::text, 6, '0'),
       a.base_name || ' ' || a.i, a.base_name || a.i,
       CASE WHEN pg_temp.r('acc.reg', a.i) < 0.7 THEN 'KR' END,
       CASE WHEN pg_temp.r('acc.reg', a.i) < 0.7 THEN 'BRN' END,
       CASE WHEN pg_temp.r('acc.reg', a.i) < 0.7
            THEN substr((1000000000 + a.i * 7)::text, 1, 3) || '-' || substr((1000000000 + a.i * 7)::text, 4, 2)
                 || '-' || substr((1000000000 + a.i * 7)::text, 6, 5) END,
       CASE WHEN pg_temp.r('acc.reg', a.i) < 0.7 THEN (1000000000 + a.i * 7)::text END,
       CASE WHEN pg_temp.r('acc.cls', a.i) < 0.95
            THEN (SELECT a FROM cva WHERE set_code = 'ACCOUNT_CLASS')[pg_temp.pick('acc.cls2', a.i, 3)] END,
       '02-' || lpad((a.i % 9000 + 1000)::text, 4, '0') || '-' || lpad((a.i * 37 % 10000)::text, 4, '0'),
       '+8222' || lpad((a.i * 7919 % 100000000)::text, 8, '0'),
       'c' || a.i || '.example.com',
       CASE WHEN pg_temp.r('acc.arch', a.i) < 0.05 THEN 'ARCHIVED' ELSE 'ACTIVE' END,
       CASE WHEN pg_temp.r('acc.arch', a.i) < 0.05 THEN :'anchor'::timestamptz - interval '10 days' END,
       a.own
FROM acc_gen a;

-- 담당자: 고객당 1~4명(평균 2.5). 첫 담당자(k=1)가 대표 담당자. id 키 = 고객번호*10 + k
INSERT INTO contact (id, company_id, created_at, updated_at, created_by, updated_by, version, account_id, name,
                     business_email, email_normalized, business_phone, phone_e164, job_title, status, owner_user_id)
SELECT pg_temp.uid('con', a.i * 10 + k), :'company_id', a.created_at, a.created_at, a.own, a.own, 1, a.id,
       (SELECT sn[pg_temp.pick('con.sn', a.i * 10 + k, 20)] || gn[pg_temp.pick('con.gn', a.i * 10 + k, 20)] FROM words),
       format('contact%s.%s@c%s.example.com', k, a.i, a.i), format('contact%s.%s@c%s.example.com', k, a.i, a.i),
       '010-' || lpad((a.i * 31 + k)::text, 4, '0') || '-' || lpad((a.i * 17 % 10000)::text, 4, '0'),
       '+8210' || lpad(((a.i * 10 + k) * 7919 % 100000000)::text, 8, '0'),
       (ARRAY['구매 담당','영업 팀장','대표이사','기술 이사','총무','현장 책임자'])[pg_temp.pick('con.job', a.i * 10 + k, 6)],
       CASE WHEN pg_temp.r('con.st', a.i * 10 + k) < 0.95 THEN 'ACTIVE' ELSE 'INACTIVE' END, a.own
FROM acc_gen a, LATERAL generate_series(1, a.nc) k;

UPDATE account SET primary_contact_id = pg_temp.uid('con', (substr(account_number, 3)::bigint) * 10 + 1)
WHERE company_id = :'company_id';

INSERT INTO account_address (id, company_id, created_at, updated_at, created_by, updated_by, account_id, type, line1,
                             line2, city, postal_code, country, is_default)
SELECT pg_temp.uid('addr', a.i * 10 + t.k), :'company_id', a.created_at, a.created_at, a.own, a.own, a.id, t.type,
       format('테헤란로 %s길 %s', a.i % 300 + 1, a.i % 90 + 1), NULL,
       (ARRAY['서울','부산','인천','대구','대전','광주','수원','창원'])[pg_temp.pick('addr.city', a.i, 8)],
       lpad((a.i % 90000 + 10000)::text, 5, '0'), 'KR', true
FROM acc_gen a, (VALUES (1, 'BILLING'), (2, 'SHIPPING')) AS t(k, type)
WHERE t.k = 1 OR pg_temp.r('addr.ship', a.i) < 0.5;

-- ---------------------------------------------------------------- 영업기회
CREATE TEMP TABLE opp_gen AS
SELECT g AS i, pg_temp.uid('opp', g) AS id,
       1 + floor(power(pg_temp.r('opp.acc', g), 1.3) * :n_acc)::int AS acc_i,
       CASE WHEN pg_temp.r('opp.st', g) < 0.60 THEN 'OPEN' WHEN pg_temp.r('opp.st', g) < 0.78 THEN 'WON' ELSE 'LOST' END AS status,
       pg_temp.r('opp.stage', g) AS stage_r,
       :'anchor'::timestamptz - (pg_temp.r('opp.age', g) * 600) * interval '1 day' AS created_at
FROM generate_series(1, :n_opp) g;
ALTER TABLE opp_gen ADD COLUMN own uuid, ADD COLUMN acc_id uuid, ADD COLUMN contact_id uuid, ADD COLUMN stage uuid,
  ADD COLUMN closed_at timestamptz, ADD COLUMN amount numeric, ADD COLUMN last_open uuid, ADD COLUMN loss uuid;
UPDATE opp_gen o SET
  acc_id = a.id,
  own = CASE WHEN pg_temp.r('opp.own', o.i) < 0.7 THEN a.own ELSE (SELECT arr FROM (SELECT a FROM repa) x(arr))[pg_temp.pick('opp.own2', o.i, :n_reps)] END,
  contact_id = CASE WHEN pg_temp.r('opp.con', o.i) < 0.85 THEN pg_temp.uid('con', a.i * 10 + 1) END,
  stage = CASE o.status WHEN 'WON' THEN :'st_w'::uuid WHEN 'LOST' THEN :'st_l'::uuid
            ELSE CASE WHEN o.stage_r < 0.35 THEN :'st_q'::uuid WHEN o.stage_r < 0.75 THEN :'st_p'::uuid ELSE :'st_n'::uuid END END,
  closed_at = CASE WHEN o.status <> 'OPEN'
                   THEN o.created_at + (:'anchor'::timestamptz - o.created_at) * (0.2 + 0.8 * pg_temp.r('opp.cl', o.i)) END,
  amount = round((1000000 + power(pg_temp.r('opp.amt', o.i), 3) * 490000000) / 1000) * 1000,
  last_open = CASE WHEN o.status <> 'OPEN' THEN CASE WHEN pg_temp.r('opp.lo', o.i) < 0.5 THEN :'st_p'::uuid ELSE :'st_n'::uuid END END,
  loss = CASE WHEN o.status = 'LOST'
              THEN (SELECT a FROM cva WHERE set_code = 'LOSS_REASON')[pg_temp.pick('opp.loss', o.i, 6)] END
FROM acc_gen a WHERE a.i = o.acc_i;

INSERT INTO opportunity (id, company_id, created_at, updated_at, created_by, updated_by, version, opportunity_number, name,
                         account_id, primary_contact_id, pipeline_id, stage_id, status, expected_amount, expected_close_date,
                         last_open_stage_id, closed_at, closed_owner_user_id, won_amount, loss_reason_code, owner_user_id)
SELECT o.id, :'company_id', o.created_at,
       COALESCE(o.closed_at, o.created_at + (:'anchor'::timestamptz - o.created_at) * pg_temp.r('opp.upd', o.i)),
       o.own, o.own, 1, 'O-2026-' || lpad(o.i::text, 6, '0'),
       (SELECT w1[pg_temp.pick('opp.n1', o.i, 40)] || w2[pg_temp.pick('opp.n2', o.i, 20)] FROM words)
         || ' ' || (ARRAY['도입','증설','유지보수','신규 공급','리뉴얼','교체'])[pg_temp.pick('opp.n3', o.i, 6)] || ' 건 ' || o.i,
       o.acc_id, o.contact_id, :'pipeline_id'::uuid, o.stage, o.status,
       CASE WHEN pg_temp.r('opp.noamt', o.i) < 0.05 AND o.status <> 'WON' THEN NULL ELSE o.amount END,
       CASE WHEN o.status = 'OPEN' THEN (:'anchor'::timestamptz)::date + (pg_temp.r('opp.ecd', o.i) * 240 - 60)::int
            ELSE o.closed_at::date END,
       o.last_open, o.closed_at, CASE WHEN o.status <> 'OPEN' THEN o.own END,
       CASE WHEN o.status = 'WON' THEN o.amount END, o.loss, o.own
FROM opp_gen o;

-- 단계 이력: 생성 1행 + (현재 단계가 자격 확인이 아니면) 단계 이동 1행 + (종결이면) 종결 1행
INSERT INTO opportunity_stage_history (id, company_id, created_at, updated_at, created_by, updated_by, opportunity_id,
       from_stage_id, to_stage_id, from_status, to_status, transition, reason, loss_reason_code, owner_user_id_snapshot,
       amount_snapshot, changed_at, changed_by)
SELECT pg_temp.uid('osh', o.i * 10 + 1), :'company_id', o.created_at, o.created_at, o.own, o.own, o.id,
       NULL, :'st_q'::uuid, NULL, 'OPEN', 'ADVANCE', NULL, NULL, o.own, o.amount, o.created_at, o.own
FROM opp_gen o;
INSERT INTO opportunity_stage_history (id, company_id, created_at, updated_at, created_by, updated_by, opportunity_id,
       from_stage_id, to_stage_id, from_status, to_status, transition, reason, loss_reason_code, owner_user_id_snapshot,
       amount_snapshot, changed_at, changed_by)
SELECT pg_temp.uid('osh', o.i * 10 + 2), :'company_id', t.at, t.at, o.own, o.own, o.id,
       :'st_q'::uuid, COALESCE(o.last_open, o.stage), 'OPEN', 'OPEN', 'ADVANCE', NULL, NULL, o.own, o.amount, t.at, o.own
FROM opp_gen o, LATERAL (SELECT o.created_at + (COALESCE(o.closed_at, :'anchor'::timestamptz) - o.created_at) * 0.5 AS at) t
WHERE COALESCE(o.last_open, o.stage) <> :'st_q'::uuid;
INSERT INTO opportunity_stage_history (id, company_id, created_at, updated_at, created_by, updated_by, opportunity_id,
       from_stage_id, to_stage_id, from_status, to_status, transition, reason, loss_reason_code, owner_user_id_snapshot,
       amount_snapshot, changed_at, changed_by)
SELECT pg_temp.uid('osh', o.i * 10 + 3), :'company_id', o.closed_at, o.closed_at, o.own, o.own, o.id,
       o.last_open, o.stage, 'OPEN', o.status, CASE o.status WHEN 'WON' THEN 'WIN' ELSE 'LOSE' END, NULL, o.loss, o.own,
       o.amount, o.closed_at, o.own
FROM opp_gen o WHERE o.status <> 'OPEN';

-- ---------------------------------------------------------------- Lead (앞쪽 20%는 영업기회로 전환된 Lead)
INSERT INTO lead (id, company_id, created_at, updated_at, created_by, updated_by, version, company_name, contact_name, email,
                  phone, source_code, status, disqualify_reason_code, disqualify_note, conversion_input_hash,
                  conversion_result, converted_account_id, converted_contact_id, converted_opportunity_id, converted_at,
                  owner_user_id)
SELECT pg_temp.uid('lead', g), :'company_id', t.created_at, t.created_at + interval '1 day', t.own, t.own, 1,
       (SELECT w1[pg_temp.pick('lead.n1', g, 40)] || w2[pg_temp.pick('lead.n2', g, 20)] FROM words) || ' (리드 ' || g || ')',
       (SELECT sn[pg_temp.pick('lead.sn', g, 20)] || gn[pg_temp.pick('lead.gn', g, 20)] FROM words),
       format('lead%s@l%s.example.com', g, g), '010-' || lpad((g * 13 % 10000)::text, 4, '0') || '-' || lpad((g * 29 % 10000)::text, 4, '0'),
       CASE WHEN pg_temp.r('lead.src', g) < 0.9 THEN (SELECT a FROM cva WHERE set_code = 'LEAD_SOURCE')[pg_temp.pick('lead.src2', g, 4)] END,
       t.status,
       CASE WHEN t.status = 'DISQUALIFIED' THEN (SELECT a FROM cva WHERE set_code = 'DISQUALIFY_REASON')[pg_temp.pick('lead.dq', g, 4)] END,
       NULL,
       CASE WHEN t.status = 'CONVERTED' THEN md5('h1' || g) || md5('h2' || g) END,
       CASE WHEN t.status = 'CONVERTED'
            THEN jsonb_build_object('accountId', o.acc_id, 'contactId', pg_temp.uid('con', o.acc_i * 10 + 1), 'opportunityId', o.id) END,
       CASE WHEN t.status = 'CONVERTED' THEN o.acc_id END,
       CASE WHEN t.status = 'CONVERTED' THEN pg_temp.uid('con', o.acc_i * 10 + 1) END,
       CASE WHEN t.status = 'CONVERTED' THEN o.id END,
       CASE WHEN t.status = 'CONVERTED' THEN t.created_at + interval '3 days' END,
       t.own
FROM generate_series(1, :n_lead) g
CROSS JOIN LATERAL (SELECT
    :'anchor'::timestamptz - (pg_temp.r('lead.age', g) * 500) * interval '1 day' AS created_at,
    (SELECT a FROM repa)[pg_temp.pick('lead.own', g, :n_reps)] AS own,
    CASE WHEN g <= :n_lead * 0.2 AND g <= :n_opp THEN 'CONVERTED'
         WHEN pg_temp.r('lead.st', g) < 0.45 THEN 'NEW' WHEN pg_temp.r('lead.st', g) < 0.75 THEN 'CONTACTING'
         WHEN pg_temp.r('lead.st', g) < 0.85 THEN 'QUALIFIED' ELSE 'DISQUALIFIED' END AS status) t
LEFT JOIN opp_gen o ON o.i = g AND t.status = 'CONVERTED';
UPDATE opportunity SET source_lead_id = pg_temp.uid('lead', (substr(opportunity_number, 8))::bigint)
WHERE company_id = :'company_id' AND (substr(opportunity_number, 8))::bigint <= :n_lead * 0.2;

-- ---------------------------------------------------------------- 품목
INSERT INTO product (id, company_id, created_at, updated_at, created_by, updated_by, code, name, type, uom_id, base_price,
                     default_tax_rate_id, is_active, is_sellable, master_source)
SELECT pg_temp.uid('prod', g), :'company_id', :'anchor'::timestamptz - interval '600 days', :'anchor'::timestamptz - interval '600 days',
       :'sys_user', :'sys_user', 'P-' || lpad(g::text, 4, '0'),
       (SELECT w2[pg_temp.pick('prod.n', g, 20)] FROM words) || ' ' || (ARRAY['표준형','고급형','소형','대형','패키지'])[pg_temp.pick('prod.v', g, 5)] || ' ' || g,
       CASE WHEN g % 5 = 0 THEN 'SERVICE' ELSE 'GOODS' END, :'uom_id'::uuid, (10 + (g * 7919 % 90)) * 10000, NULL, true, true, 'CRM'
FROM generate_series(1, :n_prod) g;

-- ---------------------------------------------------------------- 견적 (앞 16%는 수락, 수락 견적은 성공 기회에 1:1)
CREATE TEMP TABLE q_gen AS
WITH n_acc_q AS (SELECT floor(:n_quote * 0.16)::int AS n),
won AS (SELECT i, row_number() OVER (ORDER BY i) AS rn FROM opp_gen WHERE status = 'WON'),
oth AS (SELECT i, row_number() OVER (ORDER BY pg_temp.r('q.pick', i)) AS rn FROM opp_gen WHERE status <> 'WON')
SELECT g AS qi, COALESCE(w.i, ot.i) AS opp_i,
       CASE WHEN g <= (SELECT n FROM n_acc_q) THEN 'ACCEPTED'
            ELSE CASE WHEN pg_temp.r('q.st', g) < 0.25 THEN 'DRAFT' WHEN pg_temp.r('q.st', g) < 0.38 THEN 'PENDING_APPROVAL'
                      WHEN pg_temp.r('q.st', g) < 0.47 THEN 'APPROVED' WHEN pg_temp.r('q.st', g) < 0.55 THEN 'REJECTED'
                      WHEN pg_temp.r('q.st', g) < 0.78 THEN 'SENT' WHEN pg_temp.r('q.st', g) < 0.85 THEN 'DECLINED'
                      WHEN pg_temp.r('q.st', g) < 0.91 THEN 'WITHDRAWN' ELSE 'EXPIRED' END END AS status,
       1 + (CASE WHEN pg_temp.r('q.nrev', g) >= 0.7 THEN 1 ELSE 0 END) + (CASE WHEN pg_temp.r('q.nrev', g) >= 0.9 THEN 1 ELSE 0 END) AS nrev
FROM generate_series(1, :n_quote) g
LEFT JOIN won w ON g <= (SELECT n FROM n_acc_q) AND w.rn = g
LEFT JOIN oth ot ON g > (SELECT n FROM n_acc_q) AND ot.rn = g - (SELECT n FROM n_acc_q);
-- 과거에 닫히지 않은 견적의 만료 시각: 30%는 이미 지남(유효 상태 EXPIRED)
ALTER TABLE q_gen ADD COLUMN opp_id uuid, ADD COLUMN acc_id uuid, ADD COLUMN contact_id uuid, ADD COLUMN own uuid,
  ADD COLUMN created_at timestamptz, ADD COLUMN expires_at timestamptz;
UPDATE q_gen q SET opp_id = o.id, acc_id = o.acc_id, contact_id = o.contact_id, own = o.own,
  created_at = LEAST(:'anchor'::timestamptz - interval '1 day', o.created_at + interval '5 days'),
  expires_at = CASE WHEN q.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','SENT')
                    THEN CASE WHEN pg_temp.r('q.exp', q.qi) < 0.3 THEN :'anchor'::timestamptz - (1 + pg_temp.r('q.exp2', q.qi) * 60) * interval '1 day'
                              ELSE :'anchor'::timestamptz + (1 + pg_temp.r('q.exp2', q.qi) * 40) * interval '1 day' END
                    WHEN q.status = 'EXPIRED' THEN :'anchor'::timestamptz - (1 + pg_temp.r('q.exp2', q.qi) * 90) * interval '1 day'
                    ELSE :'anchor'::timestamptz - (pg_temp.r('q.exp2', q.qi) * 30) * interval '1 day' END
FROM opp_gen o WHERE o.i = q.opp_i;

INSERT INTO quotation (id, company_id, created_at, updated_at, created_by, updated_by, version, quote_number, opportunity_id,
                       account_id, contact_id, latest_revision_no, accepted_revision_id, latest_status, latest_expires_at,
                       latest_subtotal, latest_grand_total, owner_user_id)
SELECT pg_temp.uid('quo', q.qi), :'company_id', q.created_at,
       q.created_at + (:'anchor'::timestamptz - q.created_at) * pg_temp.r('q.upd', q.qi), q.own, q.own, q.nrev,
       'Q-2026-' || lpad(q.qi::text, 6, '0'), q.opp_id, q.acc_id, q.contact_id, q.nrev, NULL, q.status, q.expires_at, 0, 0, q.own
FROM q_gen q;

CREATE TEMP TABLE rev_gen AS
SELECT q.qi, k AS rev_no, pg_temp.uid('rev', q.qi * 10 + k) AS id, (k = q.nrev) AS is_latest,
       CASE WHEN k = q.nrev THEN q.status ELSE 'WITHDRAWN' END AS status,
       2 + (pg_temp.pick('rev.nl', q.qi * 10 + k, 5) - 1) AS nl, q.own, q.created_at, q.expires_at
FROM q_gen q, LATERAL generate_series(1, q.nrev) k;

INSERT INTO quotation_revision (id, company_id, created_at, updated_at, created_by, updated_by, version, quotation_id, revision_no,
       copied_from_revision_id, status, currency, valid_until, expires_at, subtotal, tax_total, grand_total, rounding_mode,
       tax_calc_mode, terms, submitted_by, submitted_at, decided_by, decided_at, decision_reason, sent_at, sent_channel,
       sent_recorded_by, accepted_contact_id, acceptance_channel, acceptance_evidence_ref, customer_accepted_at,
       accepted_recorded_at, accepted_recorded_by, acceptance_input_hash, expired_effective_at, expired_recorded_at, close_reason)
SELECT v.id, :'company_id', v.created_at + (v.rev_no - 1) * interval '2 days', v.created_at + (v.rev_no - 1) * interval '2 days' + interval '1 day',
       v.own, v.own, 1, pg_temp.uid('quo', v.qi), v.rev_no,
       CASE WHEN v.rev_no > 1 THEN pg_temp.uid('rev', v.qi * 10 + v.rev_no - 1) END,
       v.status, 'KRW', (v.expires_at AT TIME ZONE 'Asia/Seoul')::date - 1, v.expires_at, 0, 0, 0, 'HALF_UP', 'LINE',
       '대금은 납품 후 30일 이내 지급. 부가세 별도.',
       CASE WHEN v.status <> 'DRAFT' THEN v.own END,
       CASE WHEN v.status <> 'DRAFT' THEN v.created_at + interval '1 day' END,
       CASE WHEN v.status IN ('APPROVED','REJECTED','SENT','ACCEPTED','DECLINED','EXPIRED') THEN :'mgr_user'::uuid END,
       CASE WHEN v.status IN ('APPROVED','REJECTED','SENT','ACCEPTED','DECLINED','EXPIRED') THEN v.created_at + interval '2 days' END,
       CASE WHEN v.status = 'REJECTED' THEN '가격 조정 필요' END,
       CASE WHEN v.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED') THEN v.created_at + interval '3 days' END,
       CASE WHEN v.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED') THEN 'EMAIL' END,
       CASE WHEN v.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED') THEN v.own END,
       CASE WHEN v.status = 'ACCEPTED' THEN q.contact_id END,
       CASE WHEN v.status = 'ACCEPTED' THEN 'EMAIL' END,
       CASE WHEN v.status = 'ACCEPTED' THEN 'PO-2026-' || lpad(v.qi::text, 6, '0') END,
       CASE WHEN v.status = 'ACCEPTED' THEN v.created_at + interval '5 days' END,
       CASE WHEN v.status = 'ACCEPTED' THEN v.created_at + interval '5 days' END,
       CASE WHEN v.status = 'ACCEPTED' THEN v.own END,
       CASE WHEN v.status = 'ACCEPTED' THEN md5('acc' || v.qi) || md5('in' || v.qi) END,
       CASE WHEN v.status = 'EXPIRED' THEN v.expires_at END,
       CASE WHEN v.status = 'EXPIRED' THEN v.expires_at + interval '1 day' END,
       CASE WHEN v.status IN ('WITHDRAWN','DECLINED') THEN '고객 요청으로 종료' END
FROM rev_gen v JOIN q_gen q ON q.qi = v.qi;

-- 라인: 개정당 2~6행. 금액은 서버 규칙과 같게 행별 HALF_UP(KRW 0자리), 세율 10%
INSERT INTO quotation_line (id, company_id, created_at, updated_at, created_by, updated_by, revision_id, line_no, product_id,
       product_code, product_name, description, uom_code, quantity, unit_price, discount_rate, line_net, tax_rate, line_tax)
SELECT pg_temp.uid('line', x.key), :'company_id', x.created_at, x.created_at, x.own, x.own, x.id, x.n,
       p.id, p.code, p.name, NULL, :'uom_code', q0.qty, p.base_price, q0.disc, t.net, 10.00, round(t.net * 0.10)
FROM (SELECT v.id, v.own, v.created_at, n, (v.qi * 10 + v.rev_no) * 10 + n AS key
      FROM rev_gen v, LATERAL generate_series(1, v.nl) n) x
JOIN product p ON p.company_id = :'company_id' AND p.code = 'P-' || lpad(pg_temp.pick('line.p', x.key, :n_prod)::text, 4, '0')
CROSS JOIN LATERAL (SELECT pg_temp.pick('line.q', x.key, 20)::numeric AS qty,
                           ((pg_temp.pick('line.d', x.key, 4) - 1) * 5)::numeric AS disc) q0
CROSS JOIN LATERAL (SELECT round(q0.qty * p.base_price * (1 - q0.disc / 100)) AS net) t;

UPDATE quotation_revision r SET subtotal = s.net, tax_total = s.tax, grand_total = s.net + s.tax
FROM (SELECT revision_id, sum(line_net) AS net, sum(line_tax) AS tax FROM quotation_line WHERE company_id = :'company_id' GROUP BY revision_id) s
WHERE r.id = s.revision_id;
UPDATE quotation q SET latest_subtotal = r.subtotal, latest_grand_total = r.grand_total,
  accepted_revision_id = CASE WHEN q.latest_status = 'ACCEPTED' THEN r.id END
FROM quotation_revision r
WHERE r.quotation_id = q.id AND r.revision_no = q.latest_revision_no AND q.company_id = :'company_id';
UPDATE opportunity o SET won_quotation_revision_id = r.id
FROM quotation q JOIN quotation_revision r ON r.id = q.accepted_revision_id
WHERE q.opportunity_id = o.id AND o.company_id = :'company_id';

-- 상태 이력: 개정마다 생성(DRAFT) + 상태별 전이
INSERT INTO quotation_status_history (id, company_id, created_at, updated_at, created_by, updated_by, revision_id, from_status,
       to_status, reason, actor_user_id, effective_at, recorded_at)
SELECT pg_temp.uid('qsh', (v.qi * 10 + v.rev_no) * 10 + s.k), :'company_id', r.created_at, r.created_at, v.own, v.own, v.id,
       s.from_s, s.to_s, NULL, v.own, r.created_at + (s.k - 1) * interval '1 day', r.created_at + (s.k - 1) * interval '1 day'
FROM rev_gen v JOIN quotation_revision r ON r.id = v.id,
LATERAL (VALUES (1, NULL::text, 'DRAFT'), (2, 'DRAFT', 'PENDING_APPROVAL'), (3, 'PENDING_APPROVAL', 'APPROVED'), (4, 'APPROVED', 'SENT'), (5, 'SENT', 'ACCEPTED')) AS s(k, from_s, to_s)
WHERE s.k = 1
   OR (s.k = 2 AND v.status <> 'DRAFT')
   OR (s.k = 3 AND v.status IN ('APPROVED','SENT','ACCEPTED','DECLINED','EXPIRED'))
   OR (s.k = 4 AND v.status IN ('SENT','ACCEPTED','DECLINED','EXPIRED'))
   OR (s.k = 5 AND v.status = 'ACCEPTED');

-- ---------------------------------------------------------------- ERP 연동 요청 (수락 개정마다 1건)
INSERT INTO integration_request (id, company_id, created_at, updated_at, created_by, updated_by, version, request_type, target_system,
       target_id, source_revision_id, idempotency_key, event_id, commercial_snapshot, commercial_snapshot_hash, status, action_code,
       action_detail, auto_attempts, next_attempt_at, external_order_ref, is_mock)
SELECT pg_temp.uid('ireq', q.qi), :'company_id', r.accepted_recorded_at, r.accepted_recorded_at + interval '1 hour', q.own, q.own, 1,
       'SALES_ORDER', 'ERP', 'default', r.id, 'sales_order_request:' || r.id, pg_temp.uid('ievt', q.qi), s.snap,
       encode(sha256(convert_to(s.snap::text, 'UTF8')), 'hex'), t.status, t.action_code,
       CASE WHEN t.status = 'ACTION_REQUIRED' THEN jsonb_build_object('message', '매핑을 확인해 주세요.', 'items', '[]'::jsonb) END,
       t.attempts, r.accepted_recorded_at + interval '1 hour',
       CASE WHEN t.status = 'SUCCEEDED' THEN 'SO-MOCK-' || lpad(q.qi::text, 6, '0') END, true
FROM q_gen q JOIN quotation_revision r ON r.id = pg_temp.uid('rev', q.qi * 10 + q.nrev) AND q.status = 'ACCEPTED'
JOIN account a ON a.id = q.acc_id
CROSS JOIN LATERAL (SELECT jsonb_build_object(
    'request', jsonb_build_object('requestId', pg_temp.uid('ireq', q.qi), 'requestedAt', r.accepted_recorded_at, 'requestedBy', q.own),
    'customer', jsonb_build_object('crmId', a.id, 'accountNumber', a.account_number, 'name', a.name, 'jurisdiction', a.jurisdiction,
                                   'registrationType', a.registration_type, 'registrationNo', a.registration_no),
    'quotation', jsonb_build_object('crmId', pg_temp.uid('quo', q.qi), 'quoteNumber', 'Q-2026-' || lpad(q.qi::text, 6, '0'),
                                    'revisionId', r.id, 'revisionNo', r.revision_no),
    'currency', 'KRW', 'pricing', jsonb_build_object('roundingMode', 'HALF_UP', 'taxCalcMode', 'LINE'),
    'lines', (SELECT jsonb_agg(jsonb_build_object('lineNo', l.line_no, 'productCrmId', l.product_id, 'productCode', l.product_code,
                'productName', l.product_name, 'uomCode', l.uom_code, 'quantity', to_char(l.quantity, 'FM999999990.0000'),
                'unitPrice', to_char(l.unit_price, 'FM999999999990.0000'), 'discountRate', to_char(l.discount_rate, 'FM990.00'),
                'lineNet', to_char(l.line_net, 'FM999999999990'), 'taxRate', '10.00', 'lineTax', to_char(l.line_tax, 'FM999999999990')) ORDER BY l.line_no)
              FROM quotation_line l WHERE l.revision_id = r.id AND l.company_id = :'company_id'),
    'totals', jsonb_build_object('subtotal', to_char(r.subtotal, 'FM999999999990'), 'taxTotal', to_char(r.tax_total, 'FM999999999990'),
                                 'grandTotal', to_char(r.grand_total, 'FM999999999990'))) AS snap) s
CROSS JOIN LATERAL (SELECT
    CASE WHEN pg_temp.r('ir.st', q.qi) < 0.55 THEN 'SUCCEEDED' WHEN pg_temp.r('ir.st', q.qi) < 0.65 THEN 'PENDING'
         WHEN pg_temp.r('ir.st', q.qi) < 0.78 THEN 'RETRYABLE_FAILURE' ELSE 'ACTION_REQUIRED' END AS status,
    CASE WHEN pg_temp.r('ir.st', q.qi) >= 0.78 THEN (ARRAY['UNMAPPED_CUSTOMER','UNMAPPED_ITEM','UOM_MISMATCH'])[pg_temp.pick('ir.ac', q.qi, 3)] END AS action_code,
    CASE WHEN pg_temp.r('ir.st', q.qi) < 0.65 THEN CASE WHEN pg_temp.r('ir.st', q.qi) < 0.55 THEN 0 ELSE 0 END
         WHEN pg_temp.r('ir.st', q.qi) < 0.78 THEN 1 + pg_temp.pick('ir.at', q.qi, 2) ELSE 0 END AS attempts) t
WHERE r.accepted_recorded_at IS NOT NULL AND r.company_id = :'company_id';

INSERT INTO integration_attempt (id, company_id, created_at, updated_at, created_by, updated_by, request_id, attempt_no, trigger,
       resolved_mapping, started_at, finished_at, result, action_code, error, trace_id)
SELECT pg_temp.uid('iatt', ir.rn * 10 + n), :'company_id', ir.created_at, ir.created_at, ir.created_by, ir.created_by, ir.id, n, 'AUTO', NULL,
       ir.created_at + n * interval '2 minutes', ir.created_at + n * interval '2 minutes' + interval '1 second',
       CASE WHEN ir.status = 'SUCCEEDED' THEN 'ACCEPTED' WHEN ir.status = 'ACTION_REQUIRED' THEN 'ACTION_REQUIRED' ELSE 'RETRYABLE_ERROR' END,
       CASE WHEN ir.status = 'ACTION_REQUIRED' THEN ir.action_code END,
       CASE WHEN ir.status = 'RETRYABLE_FAILURE' THEN 'ERP 응답 시간 초과(가상)' END, pg_temp.uid('itr', ir.rn * 10 + n)
FROM (SELECT i.*, row_number() OVER (ORDER BY i.id) AS rn FROM integration_request i WHERE i.company_id = :'company_id') ir,
     LATERAL generate_series(1, CASE ir.status WHEN 'PENDING' THEN 0 WHEN 'RETRYABLE_FAILURE' THEN GREATEST(ir.auto_attempts, 1) ELSE 1 END) n;



-- ---------------------------------------------------------------- 활동
-- 대상: 40% 고객만 / 20% 고객+담당자 / 30% 영업기회(+고객) / 10% Lead
INSERT INTO activity (id, company_id, created_at, updated_at, created_by, updated_by, version, activity_type, subject, body,
       occurred_at, duration_min, account_id, contact_id, lead_id, opportunity_id, owner_user_id)
SELECT pg_temp.uid('act', t.g), :'company_id', t.at, t.at, t.own, t.own, 1, t.typ,
       CASE WHEN t.typ <> 'NOTE' THEN format('%s %s', (ARRAY['전화 상담','견적 문의 회신','현장 방문','정기 미팅','제안 설명','계약 조건 협의'])[pg_temp.pick('act.sub', t.g, 6)], t.g) END,
       CASE WHEN t.typ = 'NOTE' OR pg_temp.r('act.body', t.g) < 0.3 THEN '고객 요청 사항과 후속 조치를 메모함. 담당자 확인 필요 ' || t.g END,
       t.at, CASE WHEN t.typ IN ('CALL','MEETING','VISIT') THEN 10 + pg_temp.pick('act.dur', t.g, 80) END,
       CASE WHEN t.kind <= 5 THEN t.acc_id WHEN t.kind <= 8 THEN t.o_acc END,
       CASE WHEN t.kind BETWEEN 4 AND 5 THEN pg_temp.uid('con', t.acc_i * 10 + 1) END,
       CASE WHEN t.kind = 9 THEN pg_temp.uid('lead', t.lead_i) END,
       CASE WHEN t.kind BETWEEN 6 AND 8 THEN t.opp_id END,
       CASE WHEN t.kind BETWEEN 6 AND 8 THEN t.o_own ELSE t.own END
FROM (
  SELECT b.g, b.kind, b.typ, b.at, b.own, b.acc_i, b.lead_i, ag.id AS acc_id, og.id AS opp_id, og.acc_id AS o_acc, og.own AS o_own
  FROM (SELECT g,
          floor(pg_temp.r('act.kind', g) * 10)::int AS kind,
          (ARRAY['CALL','EMAIL','VISIT','MEETING','NOTE'])[pg_temp.pick('act.typ', g, 5)] AS typ,
          :'anchor'::timestamptz - (pg_temp.r('act.at', g) * 540) * interval '1 day' - pg_temp.r('act.hr', g) * interval '10 hours' AS at,
          (SELECT a FROM repa)[pg_temp.pick('act.own', g, :n_reps)] AS own,
          pg_temp.pick('act.acc', g, :n_acc) AS acc_i,
          pg_temp.pick('act.opp', g, :n_opp) AS opp_i,
          pg_temp.pick('act.lead', g, :n_lead) AS lead_i
        FROM generate_series(1, :n_act) g) b
  LEFT JOIN acc_gen ag ON ag.i = b.acc_i
  LEFT JOIN opp_gen og ON og.i = b.opp_i
) t;

-- ---------------------------------------------------------------- Task (진행 55% / 완료 40% / 취소 5%)
INSERT INTO task (id, company_id, created_at, updated_at, created_by, updated_by, version, title, description, due_at, due_date_only,
       status, completed_at, cancel_reason, account_id, lead_id, opportunity_id, owner_user_id)
SELECT pg_temp.uid('task', t.g), :'company_id', t.created_at, t.created_at, t.own, t.own, 1,
       format('%s %s', (ARRAY['견적 후속 연락','계약서 발송','현장 점검 일정 조율','대금 청구 확인','제안서 보완','고객 방문 준비'])[pg_temp.pick('task.t', t.g, 6)], t.g),
       CASE WHEN pg_temp.r('task.d', t.g) < 0.3 THEN '상세 내용 ' || t.g END, t.due_at, t.due_only, t.status,
       CASE WHEN t.status = 'DONE' THEN LEAST(t.due_at, :'anchor'::timestamptz) END,
       CASE WHEN t.status = 'CANCELLED' THEN '고객 사정으로 취소' END,
       CASE WHEN t.kind <= 4 THEN t.acc_id WHEN t.kind <= 8 THEN t.o_acc END,
       CASE WHEN t.kind = 9 THEN pg_temp.uid('lead', t.lead_i) END,
       CASE WHEN t.kind BETWEEN 5 AND 8 THEN t.opp_id END,
       CASE WHEN t.kind BETWEEN 5 AND 8 THEN t.o_own ELSE t.own END
FROM (
  SELECT b.*, ag.id AS acc_id, og.id AS opp_id, og.acc_id AS o_acc, og.own AS o_own
  FROM (SELECT g,
          floor(pg_temp.r('task.kind', g) * 10)::int AS kind,
          (SELECT a FROM repa)[pg_temp.pick('task.own', g, :n_reps)] AS own,
          :'anchor'::timestamptz - (pg_temp.r('task.cr', g) * 120) * interval '1 day' AS created_at,
          :'anchor'::timestamptz + (pg_temp.r('task.due', g) * 150 - 90) * interval '1 day' AS due_at,
          pg_temp.r('task.do', g) < 0.5 AS due_only,
          CASE WHEN pg_temp.r('task.st', g) < 0.55 THEN 'OPEN' WHEN pg_temp.r('task.st', g) < 0.95 THEN 'DONE' ELSE 'CANCELLED' END AS status,
          pg_temp.pick('task.acc', g, :n_acc) AS acc_i,
          pg_temp.pick('task.opp', g, :n_opp) AS opp_i,
          pg_temp.pick('task.lead', g, :n_lead) AS lead_i
        FROM generate_series(1, :n_task) g) b
  LEFT JOIN acc_gen ag ON ag.i = b.acc_i
  LEFT JOIN opp_gen og ON og.i = b.opp_i
) t;

-- ---------------------------------------------------------------- 감사 기록 (SQL 시드는 API를 거치지 않으므로 같은 형태로 직접 생성)
INSERT INTO audit_log (id, company_id, created_at, updated_at, created_by, updated_by, occurred_at, actor_user_id, actor_type,
       action, entity_type, entity_id, changes, context, trace_id)
SELECT pg_temp.uid('aud', t.g), :'company_id', t.at, t.at, t.own, t.own, t.at, t.own, 'USER', t.action, t.etype,
       CASE t.etype WHEN 'account' THEN pg_temp.uid('acc', pg_temp.pick('aud.e', t.g, :n_acc))
                    WHEN 'opportunity' THEN pg_temp.uid('opp', pg_temp.pick('aud.e', t.g, :n_opp))
                    WHEN 'quotation' THEN pg_temp.uid('quo', pg_temp.pick('aud.e', t.g, :n_quote))
                    WHEN 'task' THEN pg_temp.uid('task', pg_temp.pick('aud.e', t.g, :n_task))
                    ELSE pg_temp.uid('act', pg_temp.pick('aud.e', t.g, :n_act)) END,
       CASE WHEN t.action LIKE '%.create' THEN jsonb_build_object('name', jsonb_build_array(NULL, 'seed ' || t.g))
            ELSE jsonb_build_object('status', jsonb_build_array('OPEN', 'WON'), 'version', jsonb_build_array(1, 2)) END,
       '{}'::jsonb, md5('trace' || t.g)
FROM (
  SELECT g, (SELECT a FROM repa)[pg_temp.pick('aud.own', g, :n_reps)] AS own,
         :'anchor'::timestamptz - (pg_temp.r('aud.at', g) * 540) * interval '1 day' - pg_temp.r('aud.hr', g) * interval '20 hours' AS at,
         x.action, x.etype
  FROM generate_series(1, :n_audit) g
  CROSS JOIN LATERAL (SELECT (ARRAY['account.create','account.update','opportunity.create','opportunity.update','opportunity.update',
                                    'quotation.submit','activity.create','task.create','task.complete','opportunity.create'])[pg_temp.pick('aud.a', g, 10)] AS action) aa
  CROSS JOIN LATERAL (SELECT aa.action, split_part(aa.action, '.', 1) AS etype) x
) t;

-- ---------------------------------------------------------------- 채번 (다음 값)
UPDATE number_sequence SET next_value = :n_acc + 1 WHERE company_id = :'company_id' AND doc_type = 'CUSTOMER';
INSERT INTO number_sequence (id, company_id, created_at, updated_at, created_by, updated_by, doc_type, prefix, year, next_value)
VALUES (pg_temp.uid('seq', 1), :'company_id', :'anchor'::timestamptz, :'anchor'::timestamptz, :'sys_user', :'sys_user', 'OPPORTUNITY', 'O', 2026, :n_opp + 1),
       (pg_temp.uid('seq', 2), :'company_id', :'anchor'::timestamptz, :'anchor'::timestamptz, :'sys_user', :'sys_user', 'QUOTATION', 'Q', 2026, :n_quote + 1)
ON CONFLICT (company_id, doc_type, year) DO UPDATE SET next_value = EXCLUDED.next_value;

-- ---------------------------------------------------------------- 요약
SELECT 'account' AS t, count(*) FROM account WHERE company_id = :'company_id'
UNION ALL SELECT 'contact', count(*) FROM contact WHERE company_id = :'company_id'
UNION ALL SELECT 'account_address', count(*) FROM account_address WHERE company_id = :'company_id'
UNION ALL SELECT 'lead', count(*) FROM lead WHERE company_id = :'company_id'
UNION ALL SELECT 'opportunity', count(*) FROM opportunity WHERE company_id = :'company_id'
UNION ALL SELECT 'opportunity_stage_history', count(*) FROM opportunity_stage_history WHERE company_id = :'company_id'
UNION ALL SELECT 'activity', count(*) FROM activity WHERE company_id = :'company_id'
UNION ALL SELECT 'task', count(*) FROM task WHERE company_id = :'company_id'
UNION ALL SELECT 'product', count(*) FROM product WHERE company_id = :'company_id'
UNION ALL SELECT 'quotation', count(*) FROM quotation WHERE company_id = :'company_id'
UNION ALL SELECT 'quotation_revision', count(*) FROM quotation_revision WHERE company_id = :'company_id'
UNION ALL SELECT 'quotation_line', count(*) FROM quotation_line WHERE company_id = :'company_id'
UNION ALL SELECT 'integration_request', count(*) FROM integration_request WHERE company_id = :'company_id'
UNION ALL SELECT 'integration_attempt', count(*) FROM integration_attempt WHERE company_id = :'company_id'
UNION ALL SELECT 'audit_log', count(*) FROM audit_log WHERE company_id = :'company_id';
