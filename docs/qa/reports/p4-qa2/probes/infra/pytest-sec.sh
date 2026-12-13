#!/usr/bin/env bash
# qa2: 보안 관련 백엔드 테스트(고정 시계 등)만 qa2 test 이미지에서 실행
S=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad/qa2.sh
OUT=/mnt/c/Users/user/orca/workspaces/chz-crm/qa2-p4-integration/docs/qa/reports/p4-qa2/pytest-security.txt
bash "$S" cmd --profile test build test > /tmp/qa2-build.log 2>&1 || { echo "build failed"; tail -30 /tmp/qa2-build.log; exit 1; }
start=$(date +%s)
bash "$S" cmd --profile test run --rm -T test python -m pytest -q -rs --tb=short -p no:cacheprovider \
  tests/f04 tests/f03 tests/f06 tests/rbac tests/admin tests/test_erp_adapter_prod_guard.py tests/customer/test_contacts.py 2>&1 \
  | grep -vE "Container|Creating|Created|Starting|Started|Running|Waiting|Healthy" > "$OUT"
echo "exit=${PIPESTATUS[0]} dur=$(( $(date +%s) - start ))s" >> "$OUT"
tail -5 "$OUT"
