# PHASE 4 성능 측정 도구 (p95 2초 확인)

제품 코드·마이그레이션을 건드리지 않고 **자기 전용 compose 프로젝트**에서 대량 데이터를 만든 뒤 실제 HTTP로 잰다.
결과 보고서: [docs/qa/reports/perf-p4.md](../../../docs/qa/reports/perf-p4.md), 결과 원본 JSON은 저장소에 두지 않는다(`backend/scripts/perf/out/`, gitignore) — 재실행 스크립트로 다시 생성한다.

| 파일 | 역할 |
|---|---|
| `perf.sh` | 진행기: `up` · `provision` · `seed` · `measure` · `down` · `psql` · `all` |
| `compose.perf.yaml` | compose 덮어쓰기 — 전용 이미지 이름, db에 `pg_stat_statements`, api 로그인 IP 제한만 상향 |
| `seed.sh` / `seed.sql` | 대량 시드(psql, 관리자 연결, 결정적). 기업 A = DE-2 규모, 기업 B = 1/10(격리 확인용) |
| `measure.py` | 측정(표준 라이브러리만): 순차 표본 + 동시 N명, 요청당 쿼리 수·DB 시간, 기업 격리 확인 |

## 실행 (저장소 루트, WSL root)

```sh
export PERF_DEV_PASSWORD=...        # 개발 사용자 공통 비밀번호(12자 이상). 기본은 .env 의 CRM_SEED_DEV_PASSWORD
export PERF_ADMIN_PASSWORD=...      # 관리자 비밀번호(기본: 위와 같음)
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
export PERF_PROJECT=perfp4a1 CRM_DB_HOST_PORT=55911 CRM_API_HOST_PORT=18911   # 남의 스택과 겹치지 않게
bash backend/scripts/perf/perf.sh all      # up → provision → seed(약 4분) → measure(--isolation)
bash backend/scripts/perf/perf.sh down     # 끝나면 자기 프로젝트만 down -v
```

- 단계별: `perf.sh up` → `provision`(기업 A·B와 개발 사용자) → `seed` → `measure [인자]`.
  `measure` 인자: `--n 200`(순차 표본) `--warmup 20` `--conc 10,25`(동시 사용자) `--conc-n 300` `--only 키조각,…`
  `--skip-writes` `--isolation`. 예: `perf.sh measure --only accounts.list --n 50 --conc ""`.
- 시드는 **빈 DB 전제**다(이미 시드된 기업이면 중단). 다시 하려면 `down` 후 처음부터. 같은 변수면 같은 데이터가 나온다
  (id·값 모두 `md5(tag, 용도, 번호)` 기반, 난수 없음). 기준 시각은 `PERF_ANCHOR`(기본 오늘 03:00 UTC).
- 측정은 api 컨테이너와 같은 compose 네트워크의 컨테이너에서 HTTP로 한다(Windows 포트 포워딩 제외). 런타임 역할 `crm_app`
  + RLS, 실제 로그인 세션(역할별 영업 담당자 REP·영업 관리자 MGR·연동 운영자 INTEG·관리자 ADMIN, 동시 측정은 사용자마다 세션).
- 부하가 낮을 때 재려면 `PERF_WAIT_QUIET=900`(최대 대기 초)·`PERF_QUIET_LOAD=3`. PC 상태는 결과 옆 `*-env.txt`에 남는다.
- 쓰기 변형(고객 생성·단계 변경·견적 저장)은 데이터를 바꾼다(순차 측정 맨 끝에서 실행, 동시 측정에는 포함하지 않는다).
- 비밀번호·키는 환경 변수·`.env`(gitignore)로만 받는다. 스크립트에 값이 없다.
- 린트: `docker compose --profile test run --rm test ruff check scripts/perf && ruff format --check scripts/perf`.
