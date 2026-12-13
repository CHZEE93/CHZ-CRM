#!/usr/bin/env bash
# qa2 전용 스택 조작: bash qa2.sh <up|seed|down|cmd ...>
set -euo pipefail
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
ROOT=/mnt/c/Users/user/orca/workspaces/chz-crm/qa2-p4-integration
PROJECT=qa2
export CRM_DB_HOST_PORT=55727 CRM_API_HOST_PORT=18727
source "$ROOT/scripts/lib/compose.sh"
compose_init >/dev/null
SECRETS=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad/qa2.secrets
c() { compose_cmd "$@"; }
case "${1:-}" in
  up)
    c build migrate
    c up -d db migrate
    c up -d api worker
    ;;
  seed)
    # shellcheck disable=SC1090
    source "$SECRETS"
    export CRM_SEED_ADMIN_PASSWORD="$ADMIN_PW" CRM_SEED_DEV_PASSWORD="$DEV_PW"
    c run --rm -T -e CRM_SEED_ADMIN_EMAIL=qa2-admin-a@example.invalid -e CRM_SEED_ADMIN_PASSWORD -e CRM_SEED_COMPANY_NAME="QA2 가상기업 A" migrate python -m chz_crm.provisioning admin
    c run --rm -T -e CRM_SEED_ADMIN_EMAIL=qa2-admin-a@example.invalid -e CRM_SEED_DEV_PASSWORD migrate python -m chz_crm.provisioning dev-users
    c run --rm -T -e CRM_SEED_ADMIN_EMAIL=qa2-admin-b@example.invalid -e CRM_SEED_ADMIN_PASSWORD -e CRM_SEED_COMPANY_NAME="QA2 가상기업 B" migrate python -m chz_crm.provisioning admin
    ;;
  down)
    c down -v --remove-orphans
    ;;
  cmd)
    shift; c "$@"
    ;;
  *) echo "usage"; exit 2 ;;
esac
