#!/usr/bin/env bash
# PHASE 4 성능 측정 진행기. WSL(root)에서 실행한다 — Docker는 WSL 소켓으로 접근(AGENTS §4-1).
#   bash backend/scripts/perf/perf.sh all          # 전체(빈 프로젝트에서 시작): up → provision → seed → measure
#   bash backend/scripts/perf/perf.sh up|provision|seed|measure [measure.py 인자…]|down|psql
# 환경: PERF_PROJECT(기본 perfp4a1, 반드시 perfp4 로 시작), CRM_DB_HOST_PORT(55911), CRM_API_HOST_PORT(18911),
#       PERF_DEV_PASSWORD(기본: .env의 CRM_SEED_DEV_PASSWORD), PERF_ADMIN_PASSWORD(기본: 개발 비밀번호와 같음),
#       PERF_RESULTS(결과 JSON 경로, 기본 backend/scripts/perf/out/perf-p4-results.json(gitignore))
# 자기 compose 프로젝트만 만들고 지운다. 다른 프로젝트·컨테이너는 건드리지 않는다.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
PROJECT="${PERF_PROJECT:-perfp4a1}"
case "$PROJECT" in perfp4*) ;; *) echo "PERF_PROJECT는 perfp4 로 시작해야 한다(남의 프로젝트 보호)"; exit 2 ;; esac
export DOCKER_HOST="${DOCKER_HOST:-unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock}"
export CRM_DB_HOST_PORT="${CRM_DB_HOST_PORT:-55911}" CRM_API_HOST_PORT="${CRM_API_HOST_PORT:-18911}"
export PERF_PROJECT="$PROJECT"
[ -f "$repo/.env" ] || cp "$repo/.env.example" "$repo/.env"   # .env 는 gitignore, 값은 로컬 자리표시자
env_val() { grep -E "^$1=" "$repo/.env" | head -1 | cut -d= -f2-; }
export PERF_DEV_PASSWORD="${PERF_DEV_PASSWORD:-$(env_val CRM_SEED_DEV_PASSWORD)}"
export PERF_ADMIN_PASSWORD="${PERF_ADMIN_PASSWORD:-$PERF_DEV_PASSWORD}"
PG_USER="$(env_val POSTGRES_USER)"; PG_DB="$(env_val POSTGRES_DB)"; PG_PW="$(env_val POSTGRES_PASSWORD)"
dc() { docker compose -p "$PROJECT" -f "$repo/compose.yaml" -f "$here/compose.perf.yaml" "$@"; }
dbq() { docker exec -i "${PROJECT}-db-1" psql -U "$PG_USER" -d "$PG_DB" "$@"; }

cmd_up() {
  dc build migrate
  dc up -d db migrate api
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "${PROJECT}-api-1" 2>/dev/null)" = healthy ] && break
    sleep 2
  done
  dbq -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
}

cmd_provision() {
  local mig=(run --rm -T -e CRM_SEED_ADMIN_PASSWORD="$PERF_ADMIN_PASSWORD" -e CRM_SEED_DEV_PASSWORD="$PERF_DEV_PASSWORD")
  dc "${mig[@]}" -e CRM_SEED_ADMIN_EMAIL=admin-a@example.invalid -e CRM_SEED_COMPANY_NAME='성능A기업' migrate python -m chz_crm.provisioning admin
  dc "${mig[@]}" -e CRM_SEED_ADMIN_EMAIL=admin-a@example.invalid migrate python -m chz_crm.provisioning dev-users
  dc "${mig[@]}" -e CRM_SEED_ADMIN_EMAIL=admin-b@example.invalid -e CRM_SEED_COMPANY_NAME='성능B기업' migrate python -m chz_crm.provisioning admin
  dc "${mig[@]}" -e CRM_SEED_ADMIN_EMAIL=admin-b@example.invalid \
    -e CRM_SEED_SALES_REP_EMAIL=sales-rep-b@example.invalid -e CRM_SEED_SALES_MANAGER_EMAIL=sales-manager-b@example.invalid \
    -e CRM_SEED_INTEGRATION_OPERATOR_EMAIL=integration-op-b@example.invalid migrate python -m chz_crm.provisioning dev-users
}

cmd_seed() { bash "$here/seed.sh"; }

# PC 상태 기록(코어·메모리·부하·다른 컨테이너). 측정 전후에 results 옆 *-env.txt 에 남긴다.
env_snapshot() {
  {
    echo "== $1 $(date -u +%FT%TZ)"
    echo "nproc=$(nproc)"; free -m | sed -n 1,2p; echo "loadavg=$(cat /proc/loadavg)"
    docker stats --no-stream --format "{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}}"
  } >> "$2"
}

# 다른 작업의 부하가 낮아질 때까지 기다린다(PERF_WAIT_QUIET=최대 대기 초, 기본 0=기다리지 않음). 1분 평균 < PERF_QUIET_LOAD(기본 3).
wait_quiet() {
  local max="${PERF_WAIT_QUIET:-0}" limit="${PERF_QUIET_LOAD:-3}" waited=0
  while [ "$waited" -lt "$max" ]; do
    awk -v l="$limit" '{exit !($1 < l)}' /proc/loadavg && return 0
    sleep 15; waited=$((waited + 15))
  done
  return 0
}

cmd_measure() {
  local results="${PERF_RESULTS:-$repo/backend/scripts/perf/out/perf-p4-results.json}"
  mkdir -p "$(dirname "$results")"
  wait_quiet
  env_snapshot 측정시작 "${results%.json}-env.txt"
  local host_here="${here/#\/mnt\//\/run\/desktop\/mnt\/host\/}"   # 엔진 쪽 경로(Docker Desktop 바인드 마운트)
  docker run --rm --network "${PROJECT}_default" -v "$host_here:/perf:ro" \
    -e PERF_DEV_PASSWORD -e PERF_ADMIN_PASSWORD \
    -e PERF_DSN="postgresql://${PG_USER}:${PG_PW}@db:5432/${PG_DB}" \
    "${PERF_IMAGE:-chz-crm-perf-backend:p4}" \
    python /perf/measure.py --base http://api:8000 "$@" > "$results"
  env_snapshot 측정종료 "${results%.json}-env.txt"
  echo "결과: $results"
}

cmd_down() { dc down -v; }

case "${1:-}" in
  up) cmd_up ;;
  provision) cmd_provision ;;
  seed) cmd_seed ;;
  measure) shift; cmd_measure "$@" ;;
  down) cmd_down ;;
  psql) shift; dbq "$@" ;;
  all) cmd_up; cmd_provision; cmd_seed; cmd_measure --isolation ;;
  *) echo "사용법: perf.sh all|up|provision|seed|measure [인자]|down|psql"; exit 2 ;;
esac
