#!/usr/bin/env bash
# 읽기 전용: membership.deactivate 감사 행의 context(extra) 원문 확인
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
docker exec qa2-db-1 psql -U crm_bootstrap -d chz_crm -At -c "select occurred_at, entity_id, changes, context from audit_log where action='membership.deactivate' order by occurred_at"
