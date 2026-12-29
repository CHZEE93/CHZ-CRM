#!/bin/bash
# Git Bash에서 실행. 내 정적 서버(serve.mjs)와 https 앞단(tls.mjs)만 자기 PID로 띄우고 내린다.
#   start = 최종 HEAD 빌드($QA_SRC/frontend/dist)   base = 수정 전 빌드($QA_BASE_DIST, 양성 대조)   tls   stop
H="$(cd "$(dirname "$0")" && pwd)"; R="$(cd "$H/../../../../.." && pwd)"; case "${QA_INST:-qa2}" in qa2) PRE="$R/.env.qa-" ;; qa2b) PRE="$R/.env.qa2b-" ;; *) echo "모르는 환경"; exit 1 ;; esac; P="${PRE}pid"
kill_mine() { [ -f "$P-$1" ] && { taskkill //PID "$(cat "$P-$1")" //F >/dev/null 2>&1; rm -f "$P-$1"; sleep 1; }; true; }
run() { node "$H/$1.mjs" "${@:2}" > "$P-$1.log" 2>&1 & for i in 1 2 3 4 5 6 7 8 9 10; do sleep 0.5; grep -q pid= "$P-$1.log" && break; done; sed -n 's/.*pid=\([0-9]*\).*/\1/p' "$P-$1.log" > "$P-$1"; [ -s "$P-$1" ] && echo "$1 pid $(cat "$P-$1")" || { echo "$1 시작 실패"; cat "$P-$1.log"; exit 1; }; }
case "$1" in
  start) kill_mine serve; run serve ;;
  base) kill_mine serve; [ -n "$QA_BASE_DIST" ] || { echo "QA_BASE_DIST가 필요하다"; exit 1; }; QA_DIST="$QA_BASE_DIST" run serve ;;
  tls) kill_mine tls; D="${PRE}tls"; mkdir -p "$D"
    [ -f "$D/key.pem" ] || MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj /CN=localhost -keyout "$(cygpath -m "$D")/key.pem" -out "$(cygpath -m "$D")/cert.pem" 2>/dev/null
    run tls "$(cygpath -m "$D")" ;;
  stop) kill_mine tls; kill_mine serve; rm -f "$P"-*.log; echo 내림 ;;
  *) echo "start base tls stop"; exit 1 ;;
esac
