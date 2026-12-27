#!/usr/bin/env bash
# 사용자 매뉴얼 캡처용 백엔드(db → migrate → README 시드 → api + 전달 Worker)를 독립 Compose 프로젝트로 올리고 내린다.
# docs/manual/README.md 의 "2. 백엔드 준비"가 이 스크립트를 쓴다. 제품 코드·compose.yaml은 건드리지 않는다.
#
#   bash scripts/manual-backend.sh up     # 빈 DB로 시작 → 시드 → api·Worker 헬스 대기
#   bash scripts/manual-backend.sh down   # 이 프로젝트의 컨테이너·볼륨만 삭제
#
# 필요한 환경 변수(값은 이 파일·저장소에 두지 않는다):
#   CRM_MANUAL_ADMIN_PASSWORD   최초 관리자 비밀번호(12자 이상)
#   CRM_MANUAL_USER_PASSWORD    영업 담당자·영업 관리자·연동 운영자가 함께 쓰는 비밀번호(12자 이상)
# 선택:
#   CRM_MANUAL_PROJECT (기본 manual) · CRM_MANUAL_DB_PORT (기본 55471) · CRM_MANUAL_API_PORT (기본 18171)
#   CRM_MANUAL_ADMIN_EMAIL (기본 admin@example.invalid) · CRM_MANUAL_ORIGIN (기본 http://localhost:5199, 프론트 개발 서버 출처)
#   DOCKER_HOST (Docker 엔진 주소가 필요한 환경만 — AGENTS.md §4-1: WSL root 셸에서 WSL 소켓)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="${CRM_MANUAL_PROJECT:-manual}"
ADMIN_EMAIL="${CRM_MANUAL_ADMIN_EMAIL:-admin@example.invalid}"
ORIGIN="${CRM_MANUAL_ORIGIN:-http://localhost:5199}"
export CRM_DB_HOST_PORT="${CRM_MANUAL_DB_PORT:-55471}"
export CRM_API_HOST_PORT="${CRM_MANUAL_API_PORT:-18171}"
export CRM_AUTH_ALLOWED_ORIGINS="[\"${ORIGIN}\"]"
# shellcheck source=lib/compose.sh
source "$ROOT/scripts/lib/compose.sh"
compose_init

wait_for() {  # wait_for <설명> <명령...> : 120초 안에 성공할 때까지 1초 간격 재시도
  local what="$1"; shift
  local i
  for i in $(seq 1 120); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "[manual] 시간 초과: $what" >&2
  return 1
}
migrate_exited() { [ -n "$(compose_cmd ps -a -q --status exited migrate)" ]; }
api_health() {
  compose_cmd exec -T api python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=3).status == 200 else 1)"
}
worker_running() { [ "$(compose_cmd ps -q --status running worker | wc -l)" -ge 1 ]; }

case "${1:-}" in
  up)
    : "${CRM_MANUAL_ADMIN_PASSWORD:?CRM_MANUAL_ADMIN_PASSWORD 가 필요하다(12자 이상)}"
    : "${CRM_MANUAL_USER_PASSWORD:?CRM_MANUAL_USER_PASSWORD 가 필요하다(12자 이상)}"
    compose_cmd down -v --remove-orphans >/dev/null 2>&1 || true
    compose_cmd build migrate
    compose_cmd up -d db migrate
    wait_for "migrate 종료" migrate_exited
    CRM_SEED_ADMIN_PASSWORD="$CRM_MANUAL_ADMIN_PASSWORD" compose_cmd run --rm -T \
      -e CRM_SEED_ADMIN_EMAIL="$ADMIN_EMAIL" -e CRM_SEED_ADMIN_PASSWORD \
      -e CRM_SEED_COMPANY_NAME="가나다 테크" \
      migrate python -m chz_crm.provisioning admin
    CRM_SEED_DEV_PASSWORD="$CRM_MANUAL_USER_PASSWORD" compose_cmd run --rm -T \
      -e CRM_SEED_ADMIN_EMAIL="$ADMIN_EMAIL" -e CRM_SEED_DEV_PASSWORD \
      migrate python -m chz_crm.provisioning dev-users
    compose_cmd up -d --no-deps api
    wait_for "api 헬스" api_health
    compose_cmd up -d --no-deps worker
    wait_for "worker 기동" worker_running
    echo "[manual] 준비 완료 — 프로젝트 $PROJECT · api http://127.0.0.1:${CRM_API_HOST_PORT}"
    ;;
  down)
    compose_cmd down -v --remove-orphans
    ;;
  *)
    echo "사용: bash scripts/manual-backend.sh up|down" >&2
    exit 2
    ;;
esac
