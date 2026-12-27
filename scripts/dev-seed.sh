#!/usr/bin/env bash
# start-dev.bat --init 이 WSL 안에서 부르는 시드 도우미. README §4-4 와 같은 명령(최초 관리자 → 개발 사용자)을 실행한다.
#
#   bash scripts/dev-seed.sh [compose 프로젝트 이름]     (비우면 기본 프로젝트)
#
# 비밀번호는 환경 변수 CRM_SEED_ADMIN_PASSWORD · CRM_SEED_DEV_PASSWORD 에서만 읽고, 없으면 저장소 루트 .env 의 같은 이름 줄에서 읽는다.
# 값은 화면에 찍지 않는다. 둘 중 하나라도 없으면 변수 이름만 안내하고 종료 코드 2.
# 선택: CRM_SEED_ADMIN_EMAIL (환경 변수 → .env → 기본 admin@example.invalid). DOCKER_HOST 는 부르는 쪽(bat)이 준다.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="${1:-}"

read_env() {  # read_env <이름> : 환경 변수 → .env 순으로 값을 돌려준다(없으면 빈 문자열)
  local name="$1" v="${!1:-}"
  if [ -z "$v" ] && [ -f "$ROOT/.env" ]; then
    v="$(grep -E "^${name}=" "$ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d '\r' || true)"
    v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  fi
  printf '%s' "$v"
}

CRM_SEED_ADMIN_PASSWORD="$(read_env CRM_SEED_ADMIN_PASSWORD)"
CRM_SEED_DEV_PASSWORD="$(read_env CRM_SEED_DEV_PASSWORD)"
CRM_SEED_ADMIN_EMAIL="$(read_env CRM_SEED_ADMIN_EMAIL)"
CRM_SEED_ADMIN_EMAIL="${CRM_SEED_ADMIN_EMAIL:-admin@example.invalid}"

missing=()
[ -n "$CRM_SEED_ADMIN_PASSWORD" ] || missing+=(CRM_SEED_ADMIN_PASSWORD)
[ -n "$CRM_SEED_DEV_PASSWORD" ] || missing+=(CRM_SEED_DEV_PASSWORD)
if [ "${#missing[@]}" -gt 0 ]; then
  echo "[시드] 필요한 변수가 없습니다(환경 변수 또는 .env 에 12자 이상으로 직접 정해 둡니다): ${missing[*]}" >&2
  exit 2
fi
export CRM_SEED_ADMIN_PASSWORD CRM_SEED_DEV_PASSWORD CRM_SEED_ADMIN_EMAIL

pflag=()
[ -n "$PROJECT" ] && pflag=(-p "$PROJECT")

cd "$ROOT"
docker compose "${pflag[@]}" run --rm -T -e CRM_SEED_ADMIN_EMAIL -e CRM_SEED_ADMIN_PASSWORD \
  migrate python -m chz_crm.provisioning admin
docker compose "${pflag[@]}" run --rm -T -e CRM_SEED_ADMIN_EMAIL -e CRM_SEED_DEV_PASSWORD \
  migrate python -m chz_crm.provisioning dev-users
echo "[시드] 완료 — 관리자 ${CRM_SEED_ADMIN_EMAIL}, 개발 사용자 3명(README §4-4 표)"
