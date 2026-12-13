#!/usr/bin/env bash
# 대량 시드 실행: 기업 A(DE-2 규모) + 기업 B(격리 확인용 1/10). 자기 compose 프로젝트의 db 컨테이너에서 psql로 돌린다.
# 전제: 프로젝트가 떠 있고 `provisioning admin`·`dev-users`가 A·B 모두 끝난 상태(perf.sh가 준비한다).
# 환경: PERF_PROJECT(필수), DOCKER_HOST, POSTGRES_USER/POSTGRES_DB(기본 .env 값), PERF_ANCHOR(기본 오늘 03:00 UTC 고정값)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${PERF_PROJECT:?PERF_PROJECT must be set}"
db_user="${POSTGRES_USER:-crm_bootstrap}"
db_name="${POSTGRES_DB:-chz_crm}"
anchor="${PERF_ANCHOR:-$(date -u +%Y-%m-%d) 03:00:00+00}"
psql_run() { docker exec -i "${PERF_PROJECT}-db-1" psql -q -U "$db_user" -d "$db_name" "$@"; }

seed_company() { # tag name rep_email extra_reps acc lead opp act task quote audit prod
  echo "== 시드 시작: 기업 $1 ($(date -u +%T))"
  local t0=$SECONDS
  psql_run -1 -v tag="$1" -v company_name="$2" -v rep_email="$3" -v anchor="$anchor" -v n_extra_reps="$4" \
    -v n_acc="$5" -v n_lead="$6" -v n_opp="$7" -v n_act="$8" -v n_task="$9" -v n_quote="${10}" \
    -v n_audit="${11}" -v n_prod="${12}" < "$here/seed.sql"
  echo "== 시드 완료: 기업 $1 — $((SECONDS - t0))초"
}

total0=$SECONDS
#            tag name        rep_email                   +reps acc   lead opp   act    task  quote audit  prod
seed_company A  '성능A기업' sales-rep@example.invalid    19   10000 5000 50000 200000 50000 5000 150000 200
seed_company B  '성능B기업' sales-rep-b@example.invalid  0    1000  500  5000  20000  5000  500  15000  50
echo "== ANALYZE"
psql_run -c "ANALYZE"
echo "== 시드 전체 소요(초): $((SECONDS - total0))"
