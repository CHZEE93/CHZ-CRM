-- 늦은 요청이 있을 때 바로 뜨는 읽기 전용 질의: 기다리는 세션, 막는 쪽, 허용되지 않은 잠금
SELECT 'ACT', pid, usename, application_name, state, wait_event_type, wait_event, clock_timestamp() - xact_start AS xact, clock_timestamp() - query_start AS q, pg_blocking_pids(pid), left(regexp_replace(query, '\s+', ' ', 'g'), 300) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() ORDER BY xact_start NULLS LAST;
SELECT 'WAIT', l.pid, l.locktype, l.mode, l.relation::regclass, l.transactionid, l.tuple, l.waitstart FROM pg_locks l WHERE NOT l.granted;
SELECT 'HELD', l.pid, l.locktype, l.mode, l.relation::regclass, l.transactionid FROM pg_locks l WHERE l.granted AND l.pid IN (SELECT unnest(pg_blocking_pids(w.pid)) FROM pg_locks w WHERE NOT w.granted);
