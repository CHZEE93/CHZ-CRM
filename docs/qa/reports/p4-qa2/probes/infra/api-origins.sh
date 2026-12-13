#!/usr/bin/env bash
# live-admin-flow 머리 주석의 전제(CRM_AUTH_ALLOWED_ORIGINS에 흐름 vite 출처)를 맞춰 qa2 api만 다시 만든다.
SP=/mnt/c/Users/user/AppData/Local/Temp/claude/e214696d90a8ff6f/6c05910e-05c3-4d71-8977-c823515b4880/scratchpad
export CRM_AUTH_ALLOWED_ORIGINS='["http://localhost:17727","http://127.0.0.1:18727"]'
bash $SP/qa2.sh cmd up -d --no-deps api
for i in $(seq 1 60); do curl -sf http://127.0.0.1:18727/api/v1/health >/dev/null && break; sleep 1; done
DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock docker exec qa2-api-1 printenv CRM_AUTH_ALLOWED_ORIGINS
