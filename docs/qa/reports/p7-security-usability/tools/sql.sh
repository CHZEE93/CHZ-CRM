#!/bin/bash
# 검수 DB(QA_INST, 기본 qa2)에 표준 입력의 SQL을 보낸다. ro = 읽기 전용(기본), rw = 시험 자료 변경(시나리오 문서 §3-5가 정한 곳만)
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
O=""; [ "${1:-ro}" = rw ] || O="-c default_transaction_read_only=on"
case "${QA_INST:-qa2}" in qa2|qa2b) ;; *) echo "모르는 환경"; exit 1 ;; esac
exec docker exec -i -e PGOPTIONS="$O" "${QA_INST:-qa2}-db-1" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "|" -v ON_ERROR_STOP=1'
