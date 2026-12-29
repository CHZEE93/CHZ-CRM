# CHZ CRM MVP 인수 안내 (PHASE 5)

작성 2026-12-14 · 기준 develop `9ce112c` · 대상: 오너(Project Owner)

갱신 2026-12-27 · P6 문서 묶음 — §3에 PHASE 6 구현 화면을 덧붙임(인수 당시 기록은 그대로), §7-1 백로그 4번

갱신 2026-12-28 · P7 문서 묶음 — PHASE 7에서 달라진 기준을 §3·§6·§7-1에 덧붙임(인수 당시 기록은 그대로)

위에서부터 순서대로 따라 하면 MVP를 띄우고 업무 흐름을 끝까지 확인할 수 있습니다. 저장소 문서·스크립트·보고서에 있는 내용만 적었습니다. 저장소 밖 근거(Frontend 보고·PM 결정)를 쓴 곳은 그 출처를 따로 적었습니다.

---

## 1. 실행 방법

### 1-1. Docker 연결 (WSL)

이 PC에서는 Windows 쪽 Docker 연결이 실패합니다. 처음부터 WSL root 셸에서 WSL 소켓으로 실행합니다.

```sh
wsl -u root
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
cd /mnt/c/Users/user/orca/projects/chz-crm        # 저장소 경로
```

### 1-2. `.env` 만들기

```sh
cp .env.example .env
```

`.env`에서 아래 값을 **직접 정해서** 바꿉니다. 예시 파일의 값은 로컬용 자리표시자입니다. `.env`는 커밋하지 않습니다.

| 변수 | 내용 |
|---|---|
| `POSTGRES_DB` · `POSTGRES_USER` · `POSTGRES_PASSWORD` | DB 부트스트랩 슈퍼유저. 마이그레이션에 씁니다 |
| `CRM_LOGIN_THROTTLE_KEY` | 로그인 실패 제한 키. 32자 이상이며, 없으면 api가 시작하지 않습니다. 만드는 방법은 `.env.example` 주석에 있습니다 |
| `CRM_DB_OWNER_PASSWORD` · `CRM_DB_APP_PASSWORD` · `CRM_DB_WORKER_PASSWORD` | DB 역할 3종 비밀번호 |
| `CRM_SEED_DEV_PASSWORD` | 개발 사용자 3명이 함께 쓰는 비밀번호. 12자 이상 |

나머지 값은 모두 기본값이 있습니다(기본 `CRM_ERP_ADAPTER=mock`, `CRM_ERP_MOCK_SCENARIO=ACCEPT`, api 포트 8000).

### 1-3. 백엔드 기동 (db → 마이그레이션 → api·worker)

```sh
docker compose up -d --build                # db → migrate(일회성 alembic upgrade head) → api, worker
curl http://127.0.0.1:8000/api/v1/health    # {"status":"ok","database":"ok"}
```

마이그레이션은 `migrate` 서비스가 자동으로 먼저 실행합니다. api·worker는 마이그레이션이 성공한 뒤에 뜹니다.

### 1-4. 시드: 최초 관리자 → 개발 사용자 (이 순서 그대로)

비밀번호는 환경 변수로만 넘깁니다. 코드·저장소·`.env`에 두지 않습니다.

```sh
read -rs CRM_SEED_ADMIN_PASSWORD && export CRM_SEED_ADMIN_PASSWORD   # 12자 이상, 직접 정함
docker compose run --rm -e CRM_SEED_ADMIN_EMAIL=admin@example.invalid -e CRM_SEED_ADMIN_PASSWORD \
  migrate python -m chz_crm.provisioning admin        # 기업 + 기준 정보 + 역할 4종 + 최초 관리자
read -rs CRM_SEED_DEV_PASSWORD && export CRM_SEED_DEV_PASSWORD       # 12자 이상, 직접 정함
docker compose run --rm -e CRM_SEED_ADMIN_EMAIL=admin@example.invalid -e CRM_SEED_DEV_PASSWORD \
  migrate python -m chz_crm.provisioning dev-users    # 영업 담당자·영업 관리자·연동 운영자
```

명령은 끝날 때 기업별 요약을 출력합니다. 0인 항목이 있으면 종료 코드 1입니다. `dev-users`는 `CRM_ENV=prod`에서는 거부됩니다.

### 1-5. 비밀번호 재설정 (필요할 때)

```sh
read -rs CRM_RESET_PASSWORD && export CRM_RESET_PASSWORD             # 12자 이상
docker compose run --rm -e CRM_RESET_PASSWORD migrate python -m chz_crm.reset_password --email user@example.invalid
```

이 명령은 해당 사용자의 세션을 모두 무효화하고 로그인 잠금을 풉니다. 대상이 없으면 종료 코드 1입니다. 재설정한 사용자는 다음 로그인 때 비밀번호를 바꿔야 합니다(1-7).

### 1-6. 프론트 실행

```sh
cd frontend && npm ci && npm run dev        # Node 24 이상(package.json engines)
```

브라우저에서 **`http://localhost:5173`** 으로 엽니다. 세션 쿠키가 `Secure`라 `127.0.0.1`이나 PC 이름으로 열면 로그인이 유지되지 않습니다. 개발 서버는 `/api` 요청을 `http://127.0.0.1:8000`으로 넘깁니다.

### 1-7. 첫 로그인 비밀번호 변경

- 운영 관리자가 `/admin/users`에서 만든 사용자와 재설정 CLI로 비밀번호를 바꾼 사용자는 첫 로그인 때 `/password-change` 화면으로 이동합니다. 비밀번호를 바꾸기 전까지 업무 API는 403 `PASSWORD_CHANGE_REQUIRED`를 돌려줍니다.
- 시드로 만든 최초 관리자·개발 사용자는 이 절차가 없습니다(`must_change_password = false`).

근거: `.env.example`, `compose.yaml`, `backend/README.md`(실행 / 시드 절차 / 관리자 비밀번호 재설정), `frontend/README.md`(실제 백엔드에 붙여 개발하기), `frontend/package.json`, `AGENTS.md` §4-1, `docs/backend/f09-boundaries-ci.md`, `docs/architecture/api-conventions.md` §9, `frontend/src/auth/paths.ts`

---

## 2. 계정·역할

| 역할 | 할 수 있는 일(요약) | 시드 계정 |
|---|---|---|
| 운영 관리자 | 사용자·역할·기업 설정·공통 코드, 감사 조회, 상품 관리, 보관 고객 재활성화. 영업 레코드 권한은 없습니다 | `admin@example.invalid` (1-4에서 직접 정한 이메일·비밀번호) |
| 영업 관리자 | 기업 전체 영업 레코드(고객·Lead·기회·활동·견적·대시보드), 견적 승인·반려(자기 제출본 제외), 이관·재개 | `sales-manager@example.invalid` |
| 영업 담당자 | 자기 소유 영업 레코드 생성·수정, 견적 작성·승인 요청·발송·수락 기록. 다른 담당자 고객은 요약만 볼 수 있습니다 | `sales-rep@example.invalid` |
| 연동 운영자 | ERP 연동 요청 조회·재시도·매핑 등록·정정. 고객 요약 조회, 상품 조회 | `integration-operator@example.invalid` |

- 개발 사용자 3명은 같은 비밀번호(`CRM_SEED_DEV_PASSWORD`, 1-4에서 직접 정함)를 씁니다. 저장소에 고정 계정·비밀번호는 없습니다. 잊었으면 재설정 CLI(1-5)로 다시 정합니다.
- 다른 역할로 보려면 로그아웃한 뒤 그 계정으로 다시 로그인합니다.

근거: `docs/architecture/api-conventions.md` §3.2, `backend/src/chz_crm/modules/iam/application/seed_dev_users.py`, `backend/README.md`(시드 절차), `frontend/README.md`

---

## 3. 기능 목록과 화면 경로

| 단위 | 기능 | 화면 경로 |
|---|---|---|
| V1 고객 | 고객사·담당자·주소, 보관·재활성화, 중복 확인 | `/accounts`, `/accounts/:id`, `/contacts`, `/contacts/:id` |
| V2 Lead | Lead 상태 전이, 전환 | `/leads`, `/leads/:id` |
| V3 영업기회 | 단계 이동·이력, Lost·재개, 이관, 테이블·Kanban | `/opportunities`, `/opportunities/:id` |
| V4 활동·Task | 활동 기록, Task·지연 | `/activities`, `/tasks`, 홈 `/` |
| V5 카탈로그 | 상품·단위·가격 | `/products`, `/products/:id` |
| V6 견적 | 금액 계산, 계보·개정·라인, 승인·발송·수락 | `/quotes`, `/quotes/:lineageId`, `/quotes/approvals` |
| V7 ERP 요청 | 수주 요청 큐·Worker·Mock ERP·재개·매핑 정정 | `/admin/integrations` |
| V8 대시보드 | 파이프라인·실적·견적 현황 집계 | `/dashboard` |
| V9 관리 | 사용자·역할 배정, 기업 설정, 공통 코드, Audit Log | `/admin/users`, `/admin/company`, `/admin/codes`, `/admin/audit-log` |
| MVP 추가 ① | 구성원 비활성화 시 소유 레코드 이관 | `/admin/users` |
| MVP 추가 ② | 첫 로그인 비밀번호 변경 강제 | `/password-change` |
| MVP 추가 ②a | 비밀번호 변경 오입력 제한(20회 뒤 429) | `/password-change` |

- PHASE 7에서 달라진 것(2026-12-28 덧붙임, [P7-security-usability.md](tasks/P7-security-usability.md)):
  - 로그인·비밀번호 변경 오입력 잠금은 5회 1분, 10회 5분, 15회부터 5회마다 15분입니다. 위 표의 20회는 인수 당시 값입니다. 로그인 잠금은 운영 관리자가 사용자 관리 화면에서 풀 수 있습니다.
  - Lead·영업기회를 재개할 때 담당자가 비활성이면 새 담당자를 고릅니다.
  - Task·활동·홈에서 볼 권한이 없는 Lead·영업기회의 이름은 숨깁니다.

- 로그인 화면은 `/login`, 개인 환경설정은 `/settings`입니다.
- 관리 메뉴의 아래 세 화면은 메뉴와 경로는 있지만 **자리 표시**입니다. 열면 "이후 작업에서 만듭니다" 안내만 나옵니다. 화면 코드 대응표에 연결된 실제 화면이 없습니다.

  | 경로 | 상태 | 대신 쓰는 곳 |
  |---|---|---|
  | `/admin/roles` 역할·권한 | 자리 표시 | 역할은 고정 4종입니다. 역할 배정은 `/admin/users`에서 합니다 |
  | `/admin/pipeline` 파이프라인 단계 | 자리 표시 | 단계 관리 화면은 백로그 4번(공통 코드 트리·단계 관리 화면)입니다 |
  | `/admin/erp-mapping` ERP 매핑 점검 | 자리 표시 | 매핑 정정은 `/admin/integrations` 행 서랍에서 합니다 |

- 위 세 경로를 뺀 표의 모든 경로와 `/settings`는 실제 화면이 연결돼 있습니다.
- **덧붙임(2026-12-27)**: 위 표는 MVP 인수 당시의 기록입니다. 역할·권한 화면(`/admin/roles`)과 파이프라인 단계 관리 화면(`/admin/pipeline`)은 **PHASE 6에서 구현됨**. 설계: [P6-roles-stages.md](tasks/P6-roles-stages.md) A(역할·권한), B(단계 관리). ERP 매핑 점검 화면(`/admin/erp-mapping`)도 PHASE 6에서 구현됐습니다([api-conventions §10.2](../architecture/api-conventions.md)).
- MVP 추가 3건의 이름은 QA 보고서의 표기를 따랐습니다. PHASE 4 계획 문서는 저장소에 없습니다.

근거: `docs/project/phase3-execution-plan.md`(단계와 작업), `frontend/src/app/screens.ts`, `frontend/src/app/routes.tsx`(화면 연결·자리 표시), `frontend/src/app/menu.ts`, `frontend/src/admin/index.ts`, `frontend/src/pages/states.tsx`, `frontend/docs/v9-fe-admin.md`, `frontend/docs/v7-fe-integration.md`, `docs/qa/reports/QA-P4-integration.md` §10·§11·§13

---

## 4. 업무 시나리오 (한 줄 흐름)

| # | 단계 | 역할 | 화면 |
|---|---|---|---|
| 0 | 상품 등록(견적 라인에 필요) | 운영 관리자 | `/products` |
| 1 | 고객사·담당자 등록 | 영업 담당자 | `/accounts` → 등록 모달, `/accounts/:id` |
| 2 | Lead 등록 → 적격 → 전환 | 영업 담당자 | `/leads` → `/leads/:id`의 전환 모달 |
| 3 | 영업기회 단계 진행 | 영업 담당자 | `/opportunities/:id` 또는 `/opportunities` Kanban |
| 4 | 활동 기록·Task | 영업 담당자 | 레코드 상세의 활동 기록 모달, `/tasks` |
| 5 | 견적 작성(라인) → 승인 요청 | 영업 담당자 | `/quotes/:lineageId` |
| 6 | 승인 | 영업 관리자 | `/quotes/approvals` |
| 7 | 발송 기록 | 영업 담당자 | `/quotes/:lineageId` |
| 8 | 고객 수락 기록. 기회 성공과 ERP 수주 요청이 함께 생성됩니다 | 영업 담당자 | `/quotes/:lineageId` |
| 9 | ERP 요청 확인 → 매핑 정정 → 재개 | 연동 운영자 | `/admin/integrations` → 행 서랍 |
| 10 | 대시보드 확인 | 영업 관리자 | `/dashboard` |

- **견적 발송은 기회가 제안(PROPOSAL)이나 협상(NEGOTIATION) 단계일 때만 됩니다**(`allows_quote_send = true`). 견적 작성·개정·승인 요청은 진행 중인 단계면 어디서나 됩니다. 다른 단계에서 발송하면 409로 막힙니다(QA2 §2 #6). 그러니 7단계 전에 기회를 제안이나 협상 단계로 옮겨 둡니다.
- **Mock ERP ID 규칙**(기본 시나리오 `ACCEPT`에서도 재현됩니다):
  - 고객: `ERP-C-` + 숫자 4~8자리 (예: `ERP-C-0001`)
  - 품목: `ERP-I-<판매 단위>-` + 숫자 4~8자리 (예: `ERP-I-EA-0001`은 EA 품목)
- **미매핑 재현**: 매핑이 없거나 규칙에 맞지 않는 ID(예: 숫자가 3자리 이하인 `ERP-C-12`)를 넣으면 `UNMAPPED_CUSTOMER` 또는 `UNMAPPED_ITEM`(조치 필요)이 됩니다. 품목 ID의 단위가 보낼 단위와 다르면 `UOM_MISMATCH`가 됩니다. 규칙에 맞는 ID로 정정한 뒤 재개(사유 입력)하면 모의 주문 `SO-MOCK-000001…`이 생깁니다.
- 이 ID 규칙은 Mock 전용입니다. 실제 ERP의 계약이 아닙니다.

근거: `docs/architecture/integration-contract.md` §6, `docs/architecture/data-model.md` §3.2(`allows_quote_send`), `backend/README.md`(ERP 연동), `docs/ux/ui-sitemap.md` §2.3·§4, `docs/architecture/api-conventions.md` §3.2, `docs/qa/reports/QA-P4-integration.md` §2

---

## 5. 품질 근거

| 항목 | 값 | 출처 |
|---|---|---|
| QA 판정 1 | **CONDITIONAL PASS**. 8a88585 기준, 미해결 Critical·High·Medium 제품 결함 0건. 범위 1~3, 필수 11종, MVP 추가 ①·②·②a 모두 PASS | `docs/qa/reports/QA-P4-integration.md` §8 |
| QA 판정 2(독립 재검수) | **필수 기능 PASS 11/11, 종합 CONDITIONAL PASS**, 제품 결함 0건 | `docs/qa/reports/QA-P4-final-recheck.md` |
| ci.sh live(실서버 대조) | 238 통과 · 0 실패 · 0 건너뜀, 종료 코드 0 (8a88585) | QA-P4-integration.md §13 T-7, `p4-qa2/ci-live-8a88585.txt` |
| 백엔드 보안 시험 부분 | pytest f04·f06·admin·rbac 2549 passed · 0 failed (4cf1b4b) | QA-P4-integration.md §7-5 |
| ci.sh 전체 | 9921b3e 병합 시점 기록: 백엔드 3607 passed, live 229, 결과 통과. QA는 이 값을 참고로만 두고 판정 근거로 쓰지 않았습니다(QA2 §2) | `docs/qa/reports/p4-day1/ci.txt` |
| **ci.sh 전체(최종, develop 9ce112c)** | 2026-12-13 18:09~18:39(약 31분), **종료 코드 0**. backend pytest 3,685 통과 · 0 실패(819 건너뜀), vitest 1,300 통과, 화면 점검 18종 PASS, live 238 통과 · 0 실패 · 0 건너뜀 | Frontend 보고(PM item 151). 로그는 저장소 밖 작업 공간에서 실행해 보관하지 않았습니다 |

**성능 요약** (목표: 대표 목록·집계 각각 p95 ≤ 2초. DE-2 규모, 동시 25명)

- 순차(1명) 169개 변형: 통과 168 · 주의 1 · FAIL 0
- 동시 10명: 통과 52 · 주의 2 · FAIL 0. 최대 p95 1,102ms
- 동시 25명: 통과 9 · 주의 44 · FAIL 1(2,214ms)
  - FAIL 1건은 PC 부하가 클 때 측정한 값입니다. 조용한 시점에 16개 변형을 다시 재니 모두 2초 이하였습니다(최대 1,520ms).
  - 여유가 작은 주된 원인은 api가 단일 uvicorn 프로세스라는 점입니다.
- 인덱스 3개 적용 후(마이그레이션 0022) 담당자 목록 깊은 쪽 p95가 778ms에서 67ms로 줄었습니다.
- 측정 환경 한계: 단일 PC·WSL에서 측정했고, 다른 작업이 동시에 돌고 있었습니다.

근거: `docs/qa/reports/QA-P4-integration.md`, `docs/qa/reports/QA-P4-final-recheck.md`, `docs/qa/reports/perf-p4.md` §1·§5·§7, Frontend 보고(PM item 151, 최종 ci.sh)

---

## 6. 알려진 한계·미검증 항목·수용 예외

**QA가 실행하지 않은 항목** (별도 증거로 판정)

- 성능(DE-2) QA 판정. 측정값은 5절 성능 보고서에 있습니다.
- 감사 기록 1년 보존
- 전 화면 디자인·접근성(390px·다크 모드의 429 표시 포함)
- 오입력 제한 24시간 창 경계: 실서버에서는 실행하지 않았고, 고정 시계 시험으로만 확인했습니다.

**수용 예외·관찰**

- 재활성화 시 소유자 재지정: MVP 이후로 미뤘습니다(수용 예외).
- OBS-1: `CRM_ENV=prod` + `CRM_ERP_ADAPTER=http`이면 api는 뜨고 Worker만 실패합니다. 수용했고 후속은 PM item 136입니다.
- OBS-2: 일괄 이관 요약이 감사 조회에 나오지 않습니다. 수용했고 후속은 PM item 136입니다.
- OBS-3: 비밀번호 변경 422가 두 단계로 나뉩니다. 수용했고 변경하지 않습니다.

**남은 위험**

- 비밀번호 변경에는 IP 기준 제한이 없습니다. 사용자 기준 제한만 있습니다.

**운영 관련 한계**

- 실제 ERP 연동과 운영 배포는 MVP 범위 밖입니다.
- `CRM_ENV=prod`에서 mock 어댑터를 쓰면 api·Worker가 시작하지 않습니다. 실제 어댑터(`http`)는 아직 구현되지 않아, 지금은 운영을 시작할 수 없습니다.
- 로그인 IP 시도 제한은 api 프로세스 메모리에 있습니다. 재시작하면 초기화되고, 인스턴스가 여럿이면 인스턴스마다 따로 셉니다.
- `EMAIL_ALREADY_REGISTERED` 응답은 다른 기업에 등록된 이메일인지도 드러냅니다. 다기업 운영 전에 대책이 필요합니다(P1). — PHASE 7에서 중립 문구, 거절 횟수 제한, 기록을 더했습니다. 자기 기업 목록에 없는데 거절되면 짐작할 여지는 남습니다(2026-12-28 덧붙임).

**화면 대비 예외**

- 오너·Frontend 결정에 따른 대비 예외가 9건(해소 1건 별도) 있습니다. 목록: `frontend/docs/contrast-exceptions.md`

근거: `docs/qa/reports/QA-P4-integration.md` §5·§7·§8·§10·§11, `docs/qa/reports/QA-P4-final-recheck.md` §5, `docs/project/phase3-execution-plan.md`(범위 밖), `backend/README.md`(인증·세션 / ERP 연동), `docs/architecture/api-conventions.md` §6.2, `frontend/docs/contrast-exceptions.md`

---

## 7. MVP 이후 백로그와 ERP 연계 기준 문서

### 7-1. 백로그 (PM 목록)

1. 실제 ERP 어댑터, 운영 결정(prod+http 시 api 일관성. OBS-1, PM item 136)
2. 동시 사용자 확장(다중 프로세스·연결 풀·로그인 IP 제한 공유. perf-p4 §4.1, backend README)
3. 견적 ERP 상태 자동 갱신
4. 공통 코드 트리·단계 관리 화면(v9-fe-admin "만들지 않은 것") — 단계 관리는 PHASE 6에서 구현됨(2026-12-27 덧붙임, §3)
5. 재개 시 소유자 지정(수용 예외) — Lead·영업기회 재개는 PHASE 7에서 구현됨(2026-12-28 덧붙임, P7 §7)
6. 일괄 이관 요약 감사 노출(OBS-2, PM item 136)
7. 다기업 이메일 노출(api-conventions §6.2) — PHASE 7에서 중립 문구·횟수 제한으로 완화(2026-12-28 덧붙임, P7 §4). 초대 방식은 하지 않음
8. 감사 키 표기 통일(api-conventions v1.0.21 "`changes` 키 표기 결정 대기")
9. 비밀번호 변경 누진 잠금 — PHASE 7에서 구현됨(2026-12-28 덧붙임, P7 §3)
10. outbox DEAD 재처리 API
11. 관리자 비밀번호 재설정 API(api-conventions §9: "관리자용 재설정 API는 없다(P1)")

3·9·10번은 저장소 문서에 기록이 없습니다. 근거는 PM 결정(2026-12-12~13, PM item 136)입니다.

### 7-2. 다음 시스템(ERP) 연계 기준 문서

- [integration-contract.md](../architecture/integration-contract.md): ERP 연동 계약(이벤트·상태·재시도·매핑·Mock)
- [ADR-011 Outbox](../architecture/adr/ADR-011-integration-outbox.md) · [ADR-015 카탈로그 소유](../architecture/adr/ADR-015-catalog-ownership.md) · [ADR-016 수주 소유](../architecture/adr/ADR-016-sales-order-ownership.md)
- [data-model.md §3.4 Integration · Audit](../architecture/data-model.md)
- [api-conventions.md](../architecture/api-conventions.md): §6 오류 코드, §7 동시성(If-Match), §8 멱등성
- [transaction-and-consistency-rules.md](../architecture/transaction-and-consistency-rules.md): §1·§2 RLS·DB 역할(Worker 접근), §7 멱등, §9 Worker 실행(Outbox 처리 순서)

근거: `docs/qa/reports/QA-P4-integration.md`, `docs/qa/reports/perf-p4.md`, `frontend/docs/v9-fe-admin.md`, PM 결정(2026-12-12~13, PM item 136), `docs/architecture/api-conventions.md`, `docs/architecture/adr/`
