#!/usr/bin/env bash
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
SP=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad
. $SP/qa2.secrets
for c in qa2-api-1 qa2-worker-1 qa2-db-1; do
  docker logs $c > /tmp/qa2-$c.log 2>&1
  echo "$c lines=$(wc -l < /tmp/qa2-$c.log)"
  for pair in "DEV_PW:$DEV_PW" "ADMIN_PW:$ADMIN_PW" "evidence-tag:QA2-EVID-SECRET" "contact-email:secret681131213@example.invalid" "contact-phone:010-9681-1312" "lead-phone:010-1111-0101" "cookie-name:crm_session=" "csrf-word:csrfToken" "password-word:password"; do
    name=${pair%%:*}; val=${pair#*:}
    echo "  $name: $(grep -aF -c -- "$val" /tmp/qa2-$c.log)"
  done
done
