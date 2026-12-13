#!/usr/bin/env bash
# 읽기 전용 DB 대조: 사용자 ID별 열린 소유 레코드 6종(문서 api §3.3 v1.0.22 정의) + 전체 소유 건수(닫힌 것 포함). JSON 한 줄.
# 사용: bash dbcount.sh <user_id>   (부트스트랩 계정 SELECT만, 쓰기 없음)
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
U="$1"
[[ "$U" =~ ^[0-9a-f-]{36}$ ]] || { echo '{"error":"bad uuid"}'; exit 2; }
docker exec qa2-db-1 psql -U crm_bootstrap -d chz_crm -At -c "
select json_build_object(
 'leads',(select count(*) from lead where owner_user_id='$U' and status in ('NEW','CONTACTING','QUALIFIED')),
 'accounts',(select count(*) from account where owner_user_id='$U' and status='ACTIVE'),
 'contacts',(select count(*) from contact c join account a on a.id=c.account_id where c.owner_user_id='$U' and c.status='ACTIVE' and a.status='ACTIVE'),
 'opportunities',(select count(*) from opportunity where owner_user_id='$U' and status='OPEN'),
 'quotations',(select count(*) from quotation where owner_user_id='$U' and latest_status in ('DRAFT','PENDING_APPROVAL','APPROVED','SENT')),
 'tasks',(select count(*) from task where owner_user_id='$U' and status='OPEN'),
 'all',json_build_object('leads',(select count(*) from lead where owner_user_id='$U'),'accounts',(select count(*) from account where owner_user_id='$U'),'contacts',(select count(*) from contact where owner_user_id='$U'),'opportunities',(select count(*) from opportunity where owner_user_id='$U'),'quotations',(select count(*) from quotation where owner_user_id='$U'),'tasks',(select count(*) from task where owner_user_id='$U'))
);"
