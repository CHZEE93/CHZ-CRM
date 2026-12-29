#!/bin/bash
# 이미지 안의 제품 소스가 QA_SRC와 같은지(줄바꿈 차이 제외)
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
P='find . -name "*.py" | LC_ALL=C sort | while read f; do echo "$f $(tr -d "\r" < $f | sha256sum | cut -c1-64)"; done'
for c in qa2-api-1 qa2b-api-1; do docker exec $c sh -c "cd \$(python -c 'import chz_crm,os;print(os.path.dirname(chz_crm.__file__))') && $P" | tr -d '\r' > /tmp/i-$c; diff <(cd "$QA_SRC/backend/src/chz_crm" && eval "$P") /tmp/i-$c > /tmp/d-$c && echo "$c: 소스 $(wc -l < /tmp/i-$c)개 같음" || { echo "$c: 다름"; head -5 /tmp/d-$c; }; done
