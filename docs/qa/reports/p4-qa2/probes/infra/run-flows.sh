#!/usr/bin/env bash
# qa2: HEAD(5f4706d) frontend 사본에서 실서버 브라우저 흐름 스크립트를 순서대로 1회씩 실행한다.
SP=C:/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad
EV=C:/Users/user/orca/workspaces/chz-crm/qa2-p4-integration/docs/qa/reports/p4-qa2/e2e
mkdir -p "$EV"
DEV_PW=$(grep '^DEV_PW=' $SP/qa2.secrets | cut -d= -f2)
export CRM_DEV_API=http://127.0.0.1:18727 CRM_FLOW_PORT=17727
export CRM_LIVE_ADMIN_EMAIL=qa2-admin2@example.invalid CRM_LIVE_ADMIN_PASSWORD="$DEV_PW" CRM_LIVE_DEV_PASSWORD="$DEV_PW" CRM_LIVE_USER_PASSWORD="$DEV_PW"
export CRM_LIVE_REP_EMAIL=sales-rep@example.invalid CRM_LIVE_REP2_EMAIL=qa2-rep2@example.invalid CRM_LIVE_MANAGER_EMAIL=sales-manager@example.invalid CRM_LIVE_OPERATOR_EMAIL=integration-operator@example.invalid
cd $SP/fe/frontend
FLOWS="${FLOWS:-customer customer-lookups lead opportunity kanban-move row-move activity catalog quotation quotation-transition integration dashboard admin}"
TAG="${TAG:-r1}"
for f in $FLOWS; do
  start=$(date +%s)
  echo "=== $f start $(date -u +%FT%TZ)" >> "$EV/runs.log"
  timeout 900 node scripts/live-$f-flow.mjs > "$EV/$f.$TAG.log" 2>&1
  rc=$?
  echo "=== $f end rc=$rc dur=$(( $(date +%s) - start ))s tag=$TAG" >> "$EV/runs.log"
  sleep 61   # 로그인 IP 제한(20회/60초) 창을 비운다
done
echo "ALL DONE $TAG" >> "$EV/runs.log"
