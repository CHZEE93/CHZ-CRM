#!/usr/bin/env bash
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
cd /mnt/c/Users/user/orca/workspaces/chz-crm/qa2-p4-integration
OUT=docs/qa/reports/p4-qa2/ci-live-281168b.txt
echo "HEAD=$(git rev-parse HEAD) start=$(date -u +%FT%TZ)" > "$OUT"
CRM_CI_PROJECT=qa2ci CRM_CI_DB_HOST_PORT=55729 CRM_CI_LIVE_DB_PORT=55728 CRM_CI_LIVE_API_PORT=18728 bash scripts/ci.sh live >> "$OUT" 2>&1
echo "exit=$? end=$(date -u +%FT%TZ)" >> "$OUT"
