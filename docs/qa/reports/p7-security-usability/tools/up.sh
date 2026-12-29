#!/bin/bash
# 검수 전용 환경(백엔드만). WSL root로 실행: wsl -u root -- env QA_INST=qa2 bash /mnt/c/…/tools/up.sh <명령>
# QA_INST: qa2(기본) 또는 qa2b(함께 돌릴 두 번째). 이 둘 말고는 건드리지 않는다
#   up [N|E|L|D]   빈 볼륨 확인 → 이미지 빌드 → 마이그레이션 → 기업 A·개발 사용자·기업 B → api·worker
#   mode <N|E|L|D> DB는 그대로 두고 api·worker만 다른 설정으로 다시 띄운다(08의 거절 횟수도 0이 된다)
#   oldvar         P7-QA-06 9단계: 옛 환경 변수를 남긴 채 api를 띄워 본다(종료 코드를 출력)
#   ps | logs | down(= down -v, 그 환경만)
# QA_SRC: 제품 소스 worktree(기본 = 이 worktree). 판정 때는 최종 HEAD를 꺼낸 폴더의 /mnt/c 경로
set -euo pipefail
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
H="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$H/../../../../.." && pwd)"; SRC="${QA_SRC:-$ROOT}"
P="${QA_INST:-qa2}"
case "$P" in qa2) EF="$ROOT/.env"; PRE="$ROOT/.env.qa-" ;; qa2b) EF="$ROOT/.env.qa2b"; PRE="$ROOT/.env.qa2b-" ;; *) echo "모르는 환경: $P"; exit 1 ;; esac
MF="${PRE}mode"; set -a; . "$EF"; set +a
MODE="$(cat "$MF" 2>/dev/null || echo N)"
[ "${1:-up}" = up ] && MODE="${2:-N}"; [ "${1:-}" = mode ] && MODE="$2"
[ -f "$H/qa2-$MODE.yaml" ] || { echo "모르는 설정: $MODE"; exit 1; }
dc() { docker compose -p "$P" --env-file "$EF" --project-directory "$SRC" -f "$SRC/compose.yaml" -f "$H/qa2-$MODE.yaml" "$@"; }
prov() { dc run --rm -T -e CRM_SEED_ADMIN_EMAIL -e CRM_SEED_ADMIN_PASSWORD -e CRM_SEED_COMPANY_NAME -e CRM_SEED_DEV_PASSWORD migrate python -m chz_crm.provisioning "$1"; }
case "${1:-up}" in
  up)
    [ -z "$(docker volume ls -q --filter label=com.docker.compose.project="$P")" ] || { echo "$P 볼륨이 이미 있다 - 먼저 down"; exit 1; }
    dc build migrate
    dc up -d --wait db
    dc run --rm -T migrate
    CRM_SEED_ADMIN_EMAIL=admin-a@example.invalid CRM_SEED_COMPANY_NAME='QA7A 기업' prov admin
    CRM_SEED_ADMIN_EMAIL=admin-a@example.invalid prov dev-users
    CRM_SEED_ADMIN_EMAIL=admin-b@example.invalid CRM_SEED_COMPANY_NAME='QA7B 기업' prov admin
    dc up -d --wait api worker; echo "$MODE" > "$MF"; dc ps; echo "UP_DONE $MODE" ;;
  mode) dc up -d --wait --force-recreate --no-deps api worker; echo "$MODE" > "$MF"; echo "MODE_DONE $MODE" ;;
  oldvar)
    set +e; timeout 40 docker compose -p "$P" --env-file "$EF" --project-directory "$SRC" -f "$SRC/compose.yaml" -f "$H/qa2-L.yaml" run --rm -T --no-deps -e CRM_LOGIN_MAX_FAILURES=5 api 2>&1 | tail -15 | cut -c1-300
    echo "exit=${PIPESTATUS[0]}" ;;   # 124 = 40초 동안 살아 있었다(= 시작했다)
  ps) dc ps -a ;;
  logs) dc logs --no-color --timestamps --since "${2:-10m}" ${3:-api} ;;
  down) dc down -v; rm -f "$MF" "${PRE}state.json"; echo -n "남은 $P 볼륨: "; docker volume ls -q --filter label=com.docker.compose.project="$P" | wc -l ;;
  *) echo "명령: up mode oldvar ps logs down"; exit 1 ;;
esac
