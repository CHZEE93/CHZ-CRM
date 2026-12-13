#!/usr/bin/env bash
# qa2 api를 유휴 1분 설정으로 잠시 바꿔 실행 → 확인 → 원래 api 복구
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
SP=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad
S=$SP/qa2.sh
case "$1" in
  start)
    bash $S cmd stop api
    bash $S cmd run -d --rm --no-deps --service-ports -e CRM_SESSION_IDLE_TIMEOUT_MINUTES=1 --name qa2-api-idle1 api
    for i in $(seq 1 60); do curl -sf http://127.0.0.1:18727/api/v1/health >/dev/null && break; sleep 1; done
    docker exec qa2-api-idle1 printenv CRM_SESSION_IDLE_TIMEOUT_MINUTES
    ;;
  stop)
    docker stop qa2-api-idle1
    bash $S cmd start api
    for i in $(seq 1 60); do curl -sf http://127.0.0.1:18727/api/v1/health >/dev/null && break; sleep 1; done
    docker exec qa2-api-1 printenv CRM_SESSION_IDLE_TIMEOUT_MINUTES || echo "(기본값 30)"
    ;;
esac
