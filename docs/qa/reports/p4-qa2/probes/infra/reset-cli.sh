#!/usr/bin/env bash
# README "관리자 비밀번호 재설정" 운영 명령을 qa2 스택에서 그대로 실행. 새 비밀번호는 secrets 파일의 RESET_PW(출력하지 않음).
# 사용: bash reset-cli.sh <email>
SP=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad
. $SP/qa2.secrets
export CRM_RESET_PASSWORD="$RESET_PW"
bash $SP/qa2.sh cmd run --rm -T -e CRM_RESET_PASSWORD migrate python -m chz_crm.reset_password --email "$1" 2>&1 | grep -vE "Container|Creating|Created|Starting|Started|Running|Waiting|Healthy"
echo "exit=${PIPESTATUS[0]}"
