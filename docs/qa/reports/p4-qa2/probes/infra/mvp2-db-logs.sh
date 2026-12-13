#!/usr/bin/env bash
# 읽기 전용: 비밀번호 변경 보안 이벤트 건수·필드 키, must_change_password 분포, 컨테이너 로그·DB 보안 이벤트에 비밀번호 원문이 있는지(건수만)
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
SP=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad
. $SP/qa2.secrets
CHG=$(sed -n 's/.*"chgPw":"\([^"]*\)".*/\1/p' $SP/mc-state.json)
q() { docker exec qa2-db-1 psql -U crm_bootstrap -d chz_crm -At -c "$1"; }
echo "[security_event 종류별]"; q "select event_type, reason, count(*) from security_event where event_type like 'PASSWORD%' group by 1,2 order by 1,2"
echo "[PASSWORD_CHANGED 행 컬럼 키 예시]"; q "select row_to_json(s)::jsonb - 'id' - 'company_id' from security_event s where event_type='PASSWORD_CHANGED' limit 1"
echo "[must_change_password 분포]"; q "select must_change_password, count(*) from app_user group by 1"
echo "[비밀번호 원문 검색 건수: security_event·audit_log 텍스트]"
for pair in "DEV_PW:$DEV_PW" "RESET_PW:$RESET_PW" "ADMIN_PW:$ADMIN_PW" "CHG:$CHG" "CHG12:${CHG%z}"; do
  name=${pair%%:*}; val=${pair#*:}
  a=$(q "select count(*) from security_event s where row_to_json(s)::text like '%' || \$\$${val}\$\$ || '%'")
  b=$(q "select count(*) from audit_log a where row_to_json(a)::text like '%' || \$\$${val}\$\$ || '%'")
  echo "  $name security_event=$a audit_log=$b"
done
echo "[컨테이너 로그 검색 건수]"
for c in qa2-api-1 qa2-worker-1 qa2-db-1; do
  docker logs $c > /tmp/qa2-$c.log 2>&1
  for pair in "DEV_PW:$DEV_PW" "RESET_PW:$RESET_PW" "ADMIN_PW:$ADMIN_PW" "CHG:$CHG" "CHG12:${CHG%z}"; do
    name=${pair%%:*}; val=${pair#*:}; echo "  $c $name=$(grep -aFc -- "$val" /tmp/qa2-$c.log)"
  done
done
