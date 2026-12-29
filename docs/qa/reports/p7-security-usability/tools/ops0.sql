-- 설계 §D OPS-0 점검 쿼리(P7-security-usability.md)와 같은 문장. 0행이어야 한다
BEGIN TRANSACTION READ ONLY;
SET LOCAL row_security = off;
WITH open_records AS (
    SELECT company_id, owner_user_id, 'LEAD' AS kind FROM lead WHERE status IN ('NEW', 'CONTACTING', 'QUALIFIED')
    UNION ALL
    SELECT company_id, owner_user_id, 'OPPORTUNITY' FROM opportunity WHERE status = 'OPEN'
)
SELECT 'ROW', r.owner_user_id, r.kind, m.status, u.status, count(*)
  FROM open_records r
  LEFT JOIN company_membership m ON m.company_id = r.company_id AND m.user_id = r.owner_user_id
  LEFT JOIN app_user u ON u.id = r.owner_user_id
 WHERE m.status IS DISTINCT FROM 'ACTIVE' OR u.status IS DISTINCT FROM 'ACTIVE'
 GROUP BY r.company_id, r.owner_user_id, r.kind, m.status, u.status ORDER BY 2, 3;
COMMIT;
