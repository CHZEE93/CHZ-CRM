#!/usr/bin/env bash
# CRM_ENV × CRM_ERP_ADAPTER 조합별 api·worker 시작 결과 (qa2 이미지, 일회용 컨테이너, 45초 상한)
S=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad/qa2.sh
run() {  # run <svc> <label> <env...>
  local svc=$1 label=$2; shift 2
  local args=()
  for e in "$@"; do args+=(-e "$e"); done
  echo "----- $svc · $label"
  timeout 45 bash "$S" cmd run --rm --no-deps -T "${args[@]}" "$svc" > /tmp/qa2-pg.out 2>&1
  local rc=$?
  echo "exit=$rc (124=45초 동안 계속 실행 = 시작됨)"
  grep -vE "Container|Creating|Created|Starting|Started|Running|Waiting|Healthy" /tmp/qa2-pg.out | grep -iE "erp|adapter|mock|prod|error|Uvicorn running|startup|worker|refus|거부|fail" | tail -6
}
run api "prod + 어댑터 미지정(기본 mock)" CRM_ENV=prod
run api "prod + mock 명시" CRM_ENV=prod CRM_ERP_ADAPTER=mock
run api "prod + http" CRM_ENV=prod CRM_ERP_ADAPTER=http
run api "dev + mock (대조)" CRM_ENV=dev CRM_ERP_ADAPTER=mock
run worker "prod + 어댑터 미지정(기본 mock)" CRM_ENV=prod
run worker "prod + mock 명시" CRM_ENV=prod CRM_ERP_ADAPTER=mock
run worker "prod + http" CRM_ENV=prod CRM_ERP_ADAPTER=http
run worker "dev + mock (대조)" CRM_ENV=dev CRM_ERP_ADAPTER=mock
run worker "PROD 대문자 + mock" CRM_ENV=PROD CRM_ERP_ADAPTER=mock
run api "prod + MOCK 대문자" CRM_ENV=prod CRM_ERP_ADAPTER=MOCK
