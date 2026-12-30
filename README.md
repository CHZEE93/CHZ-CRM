# CHZ CRM

업종 중립 B2B CRM입니다. 범용 제조업 운영·시뮬레이션 플랫폼(CRM → ERP → MES/POP → WMS)의 첫 시스템입니다.

- **처음 넘겨받는다면:** [인수인계서](docs/HANDOVER.md) — 설치·계정·기능·검증·남은 일
- 저장소: <https://github.com/CHZEE93/CHZ-CRM>
- 상태: **PHASE 7 완료, 2026-12-30 개발 마감** — 제품 코드 기준 `90c401d6` (2026-12-29, 보안·데이터 보완과 사용성 개선, 오너 승인), 그 뒤는 문서만 바뀜

## 목차

1. [프로젝트 소개](#1-프로젝트-소개)
2. [주요 기능](#2-주요-기능)
3. [기술 스택·아키텍처 요약](#3-기술-스택아키텍처-요약)
4. [빠른 시작](#4-빠른-시작)
5. [저장소 구조](#5-저장소-구조)
6. [개발 흐름](#6-개발-흐름)
7. [품질 현황](#7-품질-현황)
8. [알려진 한계와 백로그](#8-알려진-한계와-백로그)
9. [문서 링크 모음](#9-문서-링크-모음)

---

## 1. 프로젝트 소개

### 목적

CHZ CRM은 여러 업종이 함께 쓸 수 있는 **B2B CRM 핵심 기능**을 만드는 프로젝트입니다. 제조업 전용 기능이 아니라 고객·담당자·상품·영업기회·견적 같은 공통 개념을 중심으로 합니다.

영업 담당자는 신규 문의부터 고객 수락까지 진행하고, 영업 관리자는 단계·실패 사유·견적 승인·팀 실적을 관리하며, ERP 담당자는 같은 조건으로 판매주문을 인수할 수 있게 하는 것이 목표입니다.

설계 원칙(마스터 프롬프트 §2): 업종 비종속, 모듈형 구조, 설정 기반 확장, 데이터 정합성·추적성, 확장 가능한 구조.

근거: [master-prompt.md](docs/project/master-prompt.md) §1·§2, [product-vision.md](docs/requirements/product-vision.md), [architecture.md](docs/architecture/architecture.md) §1

### 상태

| 단계 | `main` 병합 | 내용 |
|---|---|---|
| PHASE 5 MVP 인수 | `98ec9d4` (2026-12-16) | [MVP 인수 안내](docs/project/mvp-acceptance.md) |
| PHASE 6 사용성 보완 | `5fbfa2bd` (2026-12-27) | 역할·권한 편집, 파이프라인 단계 관리, ERP 매핑 점검, 사용자 전환 보안 수정 — [P6 설계](docs/project/tasks/P6-roles-stages.md) |
| PHASE 7 보안·사용성 | `90c401d6` (2026-12-29, = develop `0b196a02`) | 세션·로그인 보안, 저장하지 않은 입력 보호, 동시 수정 보호 — [P7 설계](docs/project/tasks/P7-security-usability.md) |

사용법은 [사용자 매뉴얼](docs/manual/README.md)(v1.2.1), 남은 일은 [백로그](docs/project/backlog.md)에 있습니다.

### 비전

CRM → ERP → MES/POP → WMS 순으로 **독립 시스템**을 만들고 서로 연동해, 다양한 제조업 기업을 가상으로 만들어 고객관리부터 수주·구매·생산·재고·물류·원가·회계까지 시뮬레이션하는 플랫폼을 지향합니다. CHZ CRM은 그 첫 번째 프로젝트입니다.

---

## 2. 주요 기능

### 2-1. 기능 단위

| 단위 | 기능 | 화면 경로 |
|---|---|---|
| V1 고객 | 고객사·담당자·주소, 보관·재활성화, 중복 확인, 소유자 이관 | `/accounts`, `/accounts/:id`, `/contacts`, `/contacts/:id` |
| V2 Lead | Lead 상태 전이, 전환, 부적격·재개 | `/leads`, `/leads/:id` |
| V3 영업기회 | 단계 이동·이력, 실패·재개, 이관, 테이블·Kanban | `/opportunities`, `/opportunities/:id` |
| V4 활동·Task | 활동 기록, Task·지연 | `/activities`, `/tasks`, 홈 `/` |
| V5 카탈로그 | 상품·단위·가격 | `/products`, `/products/:id` |
| V6 견적 | 금액 계산, 계보·개정·라인, 승인·발송·수락 | `/quotes`, `/quotes/:lineageId`, `/quotes/approvals` |
| V7 ERP 요청 | 수주 요청 큐·Worker·Mock ERP·재개·매핑 정정, 매핑 점검 | `/admin/integrations`, `/admin/erp-mapping` |
| V8 대시보드 | 파이프라인·실적·견적 현황 집계 | `/dashboard` |
| V9 관리 | 사용자, 역할·권한, 기업 설정, 공통 코드, 파이프라인 단계, Audit Log | `/admin/users`, `/admin/roles`, `/admin/company`, `/admin/codes`, `/admin/pipeline`, `/admin/audit-log` |

PHASE 6·7에서 더해진 것:

- **역할·권한 편집**(`/admin/roles`): 역할 복사, 이름 변경, 권한·범위 수정, 비활성화, 기본값 복원. 담당자가 자기 거래를 못 보게 되는 변경은 경고합니다.
- **파이프라인 단계 관리**(`/admin/pipeline`): 진행 단계 추가·이름·순서·비활성화, 견적 발송 가능 여부.
- **로그인 보호**: 연속 실패 5회 1분, 10회 5분, 15회부터 5회마다 15분 잠금. 운영 관리자가 사용자 화면에서 로그인 잠금을 풀 수 있습니다.
- **세션 보호**: 만료되면 요청이 없어도 화면을 가리고 로그인 창을 띄웁니다. 다른 탭에서 사용자가 바뀌면 이 탭도 다시 엽니다.
- **입력 보호**: 다른 사람이 먼저 저장하면 덮어쓰지 않고 `최신 내용 불러오기`를 안내합니다. 저장하지 않은 입력이 사라지면 알립니다.
- **담당자와 권한**: 재개할 때 담당자가 비활성이면 새 담당자를 고릅니다. 볼 권한이 없는 Lead·영업기회의 이름은 Task·활동·홈에서 숨깁니다.

화면 동작 규칙의 정본은 [화면 명세](docs/ux/screen-spec-draft.md) §9·§10입니다.

### 2-2. 역할별로 할 수 있는 일

처음에는 기본 역할 4종이 있고, 운영 관리자가 복사해 새 역할을 만들거나 권한을 바꿀 수 있습니다(운영 관리자 역할의 권한은 바꿀 수 없습니다). 기본 권한표의 단일 원천은 [api-conventions.md](docs/architecture/api-conventions.md) §3.2입니다. 아래는 기본값 요약입니다.

| 역할 | 할 수 있는 일(요약) |
|---|---|
| 영업 담당자 | 자기 소유 고객·담당자·Lead·기회·활동·Task 생성·수정, 견적 작성·승인 요청·발송·수락 기록, 자기 대시보드. 다른 담당자의 고객·담당자는 요약만 조회 |
| 영업 관리자 | 기업 전체 영업 레코드, 견적 승인·반려(자기 제출본 제외), 이관·재개(Lead·기회), Task 재배정, 기업 대시보드 |
| 운영 관리자 | 사용자·역할·권한·기업 설정·공통 코드·파이프라인 단계, 로그인 잠금 해제, 감사 조회, 상품 관리, 보관 고객 재활성화. **영업 레코드(Lead·기회·견적·활동·Task·대시보드) 권한은 없음** |
| 연동 운영자 | ERP 연동 요청 조회·재시도·매핑 등록·정정. 고객·담당자 요약 조회, 상품 조회 |

- 권한이 없으면 403, 범위 밖 레코드는 404입니다.
- 견적 자기 승인 금지 같은 규칙은 권한이 아니라 업무 규칙(409)으로 막습니다.

### 2-3. 화면 목록

- 로그인 `/login`, 개인 환경설정 `/settings`, 첫 로그인 비밀번호 변경 `/password-change`.
- 2-1 표의 모든 경로와 위 세 화면은 실제 화면이 연결돼 있습니다(자리 표시 화면은 없습니다).

업무 흐름(상품 등록 → 고객 → Lead 전환 → 기회 → 견적 승인·발송·수락 → ERP 요청 → 대시보드)은 [mvp-acceptance.md](docs/project/mvp-acceptance.md) §4에 단계별로 있습니다.

---

## 3. 기술 스택·아키텍처 요약

### 3-1. 구조

- **모듈형 모놀리스**: 백엔드 이미지 하나에 진입점 두 개 — **API**(FastAPI)와 **Worker**(ERP 연동 요청 전달). Worker는 여러 개 떠도 리더 잠금으로 1개만 폴링합니다.
- **PostgreSQL 단일 DB**: 공유 스키마 + `company_id` + **RLS**(행 수준 보안)로 기업 데이터를 격리합니다. DB 역할은 3종(`crm_owner` 마이그레이션 / `crm_app` api / `crm_worker` worker)입니다.
- **연동**: 수주 요청 큐 + Outbox + 단일 Worker + Mock ERP 어댑터. 판매주문은 ERP 소유입니다.
- 메시지 브로커·Redis 같은 추가 인프라는 없습니다.

근거: [architecture.md](docs/architecture/architecture.md) §3·§4·§7, [compose.yaml](compose.yaml)

### 3-2. 기술 스택

저장소에 고정된 버전만 적었습니다.

| 영역 | 구성 | 버전(근거 파일) |
|---|---|---|
| 백엔드 언어 | Python | 3.14 (`backend/pyproject.toml`) |
| 웹 프레임워크 | FastAPI · uvicorn | 0.165.0 · 0.55.0 |
| ORM·마이그레이션 | SQLAlchemy 2(동기) · Alembic · psycopg | 2.1.9 · 1.20.1 · 3.3.9 |
| 검증 | Pydantic · pydantic-settings | 2.14.4 · 2.16.3 |
| 비밀번호 해시 | argon2-cffi (Argon2id) | 25.1.0 |
| 패키지 관리 | uv (`backend/uv.lock`) | 0.13.10 (architecture §7) |
| DB | PostgreSQL (RLS) | 18.7 (`compose.yaml` 이미지 `postgres:18.7`) |
| 프론트 | React · TypeScript · Vite | 19.3.1 · 6.0.3 · 8.4.0 (`frontend/package.json`) |
| 데이터·표·라우팅 | TanStack Query · TanStack Table · React Router | 5.108.4 · 9.3.1 · 8.5.3 |
| 폼 | react-hook-form | 7.92.0 |
| API 타입 생성 | @hey-api/openapi-ts (`npm run gen:api`) | 0.99.0 |
| 테스트 | pytest(실제 PostgreSQL) · Vitest · Playwright | 9.2.0 · 5.1.2 · 1.65.1 |
| Node | Node.js | 24 이상(`engines`), 24.12.0에서 확인(`frontend/README.md`) |

### 3-3. 디자인 시스템

- **Web_Design_Pallet**의 `pallet.css` 원본(수정 없음) + 배치용 **Tailwind**(4.3.5)를 씁니다.
- 스킬의 톤(색 토큰·컨트롤·밀도·상태 표현·대비·다크 모드)만 쓰고, 화면 골격은 CRM 레이아웃 원칙을 따릅니다.
- **라이트·다크** 테마를 모두 지원합니다. 오너·Frontend 결정에 따른 대비 예외는 [contrast-exceptions.md](frontend/docs/contrast-exceptions.md)에 있습니다.

근거: [design-system-mapping.md](docs/ux/design-system-mapping.md), [crm-layout-principles.md](docs/ux/crm-layout-principles.md), [frontend/README.md](frontend/README.md)

### 3-4. 백엔드 모듈

`backend/src/chz_crm/modules/` 아래 9개 모듈입니다. 책임은 [architecture.md](docs/architecture/architecture.md) §4.1 기준입니다.

| 모듈 | 책임 |
|---|---|
| `iam` | 기업(테넌트), 사용자, 팀, 역할·권한, 기업 설정, 공통 코드, 사용자 정의 필드 정의, 채번 |
| `customer` | 고객사·담당자, 분류·속성, 주소, 중복 검사 |
| `sales` | Lead, 전환, 파이프라인·단계, 영업기회, 단계 이력, 성공·실패 |
| `activity` | 영업활동(전화·이메일·방문·미팅·메모), Task, 지연 상태 |
| `catalog` | 영업용 품목·서비스, 판매 단위, 기준 가격 |
| `quotation` | 견적, 개정 버전, 품목 라인, 금액·세금 계산, 승인·고객 수락 |
| `integration` | Outbox, 연동 요청 추적, 외부 ID 매핑, ERP Port·Adapter |
| `audit` | 변경 이력(append-only), 보안 이벤트 |
| `reporting` | 대시보드 집계(읽기 전용, 테이블 소유 없음) |

### 3-5. 주요 설계 결정 (ADR)

모두 Accepted(오너 승인)입니다. 목록: [docs/architecture/adr/README.md](docs/architecture/adr/README.md)

| ADR | 결정 |
|---|---|
| [ADR-001](docs/architecture/adr/ADR-001-modular-monolith.md) | 모듈형 모놀리스 |
| [ADR-002](docs/architecture/adr/ADR-002-backend-stack.md) | 백엔드: Python + FastAPI + SQLAlchemy 2(동기) + Alembic |
| [ADR-003](docs/architecture/adr/ADR-003-database.md) | PostgreSQL 단일 DB |
| [ADR-004](docs/architecture/adr/ADR-004-frontend-stack.md) | 프론트: React + TS + Vite + TanStack (다크 모드 포함) |
| [ADR-005](docs/architecture/adr/ADR-005-tenancy.md) | 테넌트: 공유 스키마 + company_id + RLS |
| [ADR-006](docs/architecture/adr/ADR-006-custom-fields.md) | 사용자 정의 필드: JSONB + 정의 테이블 (P2) |
| [ADR-007](docs/architecture/adr/ADR-007-configurable-stages.md) | 설정 가능한 단계: 고정 키·범주 + 표시명 설정 |
| [ADR-008](docs/architecture/adr/ADR-008-money-precision.md) | 금액·수량 정밀도와 반올림 |
| [ADR-009](docs/architecture/adr/ADR-009-optimistic-locking.md) | 낙관적 잠금 (version + ETag/If-Match) |
| [ADR-010](docs/architecture/adr/ADR-010-audit-log.md) | 앱 계층 Audit Log |
| [ADR-011](docs/architecture/adr/ADR-011-integration-outbox.md) | 연동: 수주 요청 큐 + Outbox + 단일 Worker + Mock |
| [ADR-012](docs/architecture/adr/ADR-012-authentication.md) | 인증: 서버 세션 쿠키 → 향후 OIDC |
| [ADR-013](docs/architecture/adr/ADR-013-rbac-data-scope.md) | RBAC × 데이터 범위 × 접근 수준 |
| [ADR-014](docs/architecture/adr/ADR-014-identifiers.md) | 식별자: UUIDv7 + 업무 번호 |
| [ADR-015](docs/architecture/adr/ADR-015-catalog-ownership.md) | 카탈로그 소유권과 ERP 품목 매핑 |
| [ADR-016](docs/architecture/adr/ADR-016-sales-order-ownership.md) | 판매주문은 ERP 소유 |

---

## 4. 빠른 시작

자세한 절차와 근거는 [mvp-acceptance.md](docs/project/mvp-acceptance.md) §1, [backend/README.md](backend/README.md), [frontend/README.md](frontend/README.md)에 있습니다. 여기서는 순서만 요약합니다.

> **Windows 바로 실행**: 저장소 루트의 `start-dev.bat`(더블클릭 또는 cmd)이 Docker 기동 → api 대기 → 프론트 창 → 브라우저를 한 번에 합니다. 처음 한 번은 `.env`를 만든 뒤 `start-dev.bat --init`(npm ci + 계정 시드, 비밀번호 `CRM_SEED_ADMIN_PASSWORD`·`CRM_SEED_DEV_PASSWORD`는 `.env`·환경 변수에서만 읽음). `--project 이름`·`--dry-run` 지원.
> **주의(이름 바꿔 띄우기)**: 이미지 태그 `chz-crm-backend:dev`는 `--project`나 `-p`로 이름을 바꿔도 공유됩니다. 다른 이름으로 빌드하면 기존 태그를 덮어씁니다.
> 끝낼 때는 `stop-dev.bat`(`docker compose stop`만 — DB 데이터는 지우지 않습니다). 아래 4-1~4-5는 같은 일을 손으로 하는 절차입니다.

저장소를 먼저 받습니다.

```sh
git clone https://github.com/CHZEE93/CHZ-CRM.git
cd CHZ-CRM
```

### 4-1. 사전 요구

| 항목 | 내용 |
|---|---|
| Docker | Docker Desktop(WSL2). 이 개발 PC에서는 Windows 쪽 Docker 연결이 실패하므로 **WSL root 셸에서 WSL 소켓**을 씁니다(아래) |
| Node.js | 24 이상(`frontend/package.json` engines). 24.12.0 · npm 11.6.2에서 확인 |
| 브라우저 | `http://localhost:5173`으로 엽니다. 세션 쿠키가 `Secure`라 `127.0.0.1`·PC 이름으로 열면 로그인이 유지되지 않습니다 |

```sh
wsl -u root
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
cd /mnt/c/<clone한 폴더>        # 예: C:\work\CHZ-CRM → /mnt/c/work/CHZ-CRM
```

### 4-2. `.env` 만들기

```sh
cp .env.example .env
```

아래 값은 **직접 정해서** 바꿉니다. 예시 파일 값은 로컬용 자리표시자이고, `.env`는 커밋하지 않습니다.

| 변수 | 내용 |
|---|---|
| `POSTGRES_DB` · `POSTGRES_USER` · `POSTGRES_PASSWORD` | DB 부트스트랩 슈퍼유저(마이그레이션용) |
| `CRM_LOGIN_THROTTLE_KEY` | 로그인 실패 제한 키. 32자 이상, 없으면 api가 시작하지 않음. 만드는 방법은 `.env.example` 주석 |
| `CRM_DB_OWNER_PASSWORD` · `CRM_DB_APP_PASSWORD` · `CRM_DB_WORKER_PASSWORD` | DB 역할 3종 비밀번호 |
| `CRM_SEED_ADMIN_PASSWORD` | 최초 관리자 비밀번호(12자 이상). `start-dev.bat --init`을 쓸 때 `.env`에 필요 |
| `CRM_SEED_DEV_PASSWORD` | 개발 사용자 3명 공통 비밀번호(12자 이상) |

나머지는 기본값이 있습니다(`CRM_ENV=dev`, `CRM_ERP_ADAPTER=mock`, `CRM_ERP_MOCK_SCENARIO=ACCEPT`, api 포트 8000 등). 전체 목록은 [.env.example](.env.example)에 있습니다.

`start-dev.bat`은 `.env`의 `CRM_API_HOST_PORT`를 쓰지 않습니다. 포트를 바꾸려면 cmd에서 `set CRM_API_HOST_PORT=…`, `set CRM_FRONT_PORT=…` 뒤에 실행합니다.

### 4-3. 백엔드 기동

```sh
docker compose up -d --build                # db → migrate(일회성 alembic upgrade head) → api, worker
curl http://127.0.0.1:8000/api/v1/health    # {"status":"ok","database":"ok"}
```

`up` 직후 몇 초는 응답이 없을 수 있습니다. 잠시 뒤 다시 실행합니다.

`migrate` 서비스가 마이그레이션을 먼저 끝내야 `api`·`worker`가 뜹니다. `compose.yaml`에 프론트 서비스는 없습니다.

### 4-4. 시드: 최초 관리자 → 개발 사용자 (순서 그대로)

아래 명령은 비밀번호를 환경 변수로 넘깁니다. `start-dev.bat --init`은 `.env`에서도 읽습니다. 저장소에 고정 계정·비밀번호는 없습니다.

```sh
read -rs CRM_SEED_ADMIN_PASSWORD && export CRM_SEED_ADMIN_PASSWORD   # 12자 이상, 직접 정함
docker compose run --rm -e CRM_SEED_ADMIN_EMAIL=admin@example.invalid -e CRM_SEED_ADMIN_PASSWORD \
  migrate python -m chz_crm.provisioning admin        # 기업 + 기준 정보 + 역할 4종 + 최초 관리자

read -rs CRM_SEED_DEV_PASSWORD && export CRM_SEED_DEV_PASSWORD       # 12자 이상, 직접 정함
docker compose run --rm -e CRM_SEED_ADMIN_EMAIL=admin@example.invalid -e CRM_SEED_DEV_PASSWORD \
  migrate python -m chz_crm.provisioning dev-users    # 영업 담당자·영업 관리자·연동 운영자
```

| 계정 | 역할 |
|---|---|
| `admin@example.invalid`(위에서 정한 이메일) | 운영 관리자 |
| `sales-manager@example.invalid` | 영업 관리자 |
| `sales-rep@example.invalid` | 영업 담당자 |
| `integration-operator@example.invalid` | 연동 운영자 |

- `dev-users`는 `CRM_ENV=prod`에서 거부됩니다.
- 다른 역할로 보려면 로그아웃한 뒤 그 계정으로 다시 로그인합니다.

### 4-5. 프론트 실행

```sh
cd frontend && npm ci && npm run dev        # http://localhost:5173
```

개발 서버는 `/api` 요청을 `http://127.0.0.1:8000`으로 넘깁니다.

### 4-6. 첫 로그인 비밀번호 변경

- `/admin/users`에서 만든 사용자와 재설정 CLI로 비밀번호를 바꾼 사용자는 첫 로그인 때 `/password-change`로 이동합니다. 바꾸기 전까지 업무 API는 403 `PASSWORD_CHANGE_REQUIRED`입니다.
- 시드로 만든 최초 관리자·개발 사용자는 이 절차가 없습니다.

### 4-7. 비밀번호 재설정 CLI

```sh
read -rs CRM_RESET_PASSWORD && export CRM_RESET_PASSWORD             # 12자 이상
docker compose run --rm -e CRM_RESET_PASSWORD migrate python -m chz_crm.reset_password --email user@example.invalid
```

해당 사용자의 세션을 모두 무효화하고 로그인 잠금을 풉니다. 대상이 없으면 종료 코드 1입니다.

### 4-8. 모의 ERP ID 형식

기본 Mock 시나리오(`ACCEPT`)에서 매핑에 쓰는 ID 규칙입니다. **Mock 전용**이며 실제 ERP 계약이 아닙니다.

| 대상 | 형식 | 예 |
|---|---|---|
| 고객 | `ERP-C-` + 숫자 4~8자리 | `ERP-C-0001` |
| 품목 | `ERP-I-<판매 단위>-` + 숫자 4~8자리 | `ERP-I-EA-0001` |

규칙에 맞지 않으면 `UNMAPPED_CUSTOMER`·`UNMAPPED_ITEM`, 단위가 다르면 `UOM_MISMATCH`가 됩니다. 정정 후 재개하면 모의 주문 `SO-MOCK-000001…`이 생깁니다. 근거: [integration-contract.md](docs/architecture/integration-contract.md) §6, [backend/README.md](backend/README.md) "ERP 연동"

---

## 5. 저장소 구조

### 5-1. 최상위

| 경로 | 내용 |
|---|---|
| [backend/](backend/README.md) | API·Worker(Python). `src/chz_crm/`(모듈·Worker·시드 CLI), `migrations/`(Alembic), `tests/`, `openapi/openapi.json`(API 계약 스냅샷), `scripts/`(`check-all.sh`, 성능 측정 `perf/`) |
| [frontend/](frontend/README.md) | React SPA. `src/`, `tests/`(Vitest·실서버 대조 `live-*`), `scripts/`(화면 점검·생성 스크립트), `docs/`(화면 작업 기록·점검 결과) |
| [docs/](docs/README.md) | 설계·요구사항·UX·QA·프로젝트 문서 |
| [mockups/](mockups/README.md) | 정적 HTML 목업 2차(FE-01b). 화면 점검의 계산 스타일 대조 원천 |
| `scripts/` | `ci.sh`(한 명령 전체 검증), `compose-smoke.sh`(Compose 기동 스모크), `dev-seed.sh`, 매뉴얼용 `manual-backend.sh`·`build-manual.mjs`, `lib/` |
| [compose.yaml](compose.yaml) | 개발 환경: `db`·`migrate`·`api`·`worker`, `test` 프로필 |
| [.env.example](.env.example) | 환경 변수 예시 |
| [AGENTS.md](AGENTS.md) | 에이전트 공통 운영 규칙(`CLAUDE.md`가 참조) |

### 5-2. docs 지도

| 폴더 | 내용 |
|---|---|
| `docs/project/` | 마스터 프롬프트, 통합 계획, PHASE 2·3 실행 계획, MVP 인수 안내, [백로그](docs/project/backlog.md), Task 명세(`tasks/`, PHASE 6·7 설계 포함) |
| `docs/requirements/` | 제품 비전, 도메인 조사, MVP 범위, 기능 요구사항, 업무 시나리오, 백로그 초안 |
| `docs/architecture/` | 아키텍처, 오너 결정표, 데이터 모델, 트랜잭션·정합성 규칙, API 규약, ERP 연동 계약, ADR |
| `docs/backend/` | 구현 위험 검토, 기술 사실 확인, RLS 스파이크, CI 경계, 리뷰 체크리스트 |
| `docs/ux/` | 레이아웃 원칙, 디자인 시스템 매핑, 사이트맵, 화면 명세, 사용자 흐름 |
| `docs/qa/` | 테스트 계획·시나리오·RTM, `scenarios/`(PHASE 6·7), `reports/`(QA·성능 보고서와 증거) |
| `docs/manual/` | 사용자 매뉴얼 원본(`content/manual.yaml`)·화면 캡처·다시 만드는 법 |

전체 색인은 [docs/README.md](docs/README.md)에 있습니다.

---

## 6. 개발 흐름

### 6-1. 브랜치 규칙

```
task/<ID>-<이름>  또는  docs/<주제>   (develop에서 분기, 각자 worktree)
        │  검수 통과 → PM 병합
        ▼
     develop   (통합 브랜치)
        │  단계 종료 시 오너 승인 → PM 병합
        ▼
      main
```

- `main`·`develop`에 직접 커밋하지 않습니다.
- `main` 병합은 오너 승인 뒤 PM만 합니다.
- 설계 이탈은 커밋 메시지와 완료 보고에 "설계 이탈"로 표시하고 Architect 검수를 받습니다.

근거: [AGENTS.md](AGENTS.md) §4, [phase2-execution-plan.md](docs/project/phase2-execution-plan.md) "브랜치·병합 규칙"

### 6-2. 테스트·검증

원격 CI가 없어서 **`scripts/ci.sh` 한 명령이 CI 역할**을 합니다. 한 단계라도 실패하면 종료 코드 1이고, 실패해도 나머지 단계는 끝까지 돕니다.

```sh
CRM_CI_PROJECT=<고유 이름> bash scripts/ci.sh      # 전체
bash scripts/ci.sh mypy pytest                     # 백엔드 일부 단계만
bash scripts/ci.sh frontend                        # 프론트엔드(화면 점검 포함)
bash scripts/ci.sh screen                          # 화면 점검만
bash scripts/ci.sh live                            # 실서버 대조만
```

| 단계 | 내용 |
|---|---|
| 백엔드 | ruff, ruff format 검사, mypy, import-linter, 업무 시각 검사, float 검사, 직접 SQL 검사, OpenAPI 변경 검출, 마이그레이션 검사, pytest(실제 PostgreSQL) |
| 프론트엔드 | lint, typecheck, test(Vitest), check:api(생성 타입 diff), check:contrast(토큰 대비), build |
| 화면 점검 | Playwright 이미지에서 `npm run checks`(`*-check` 스크립트, 목업 대조 포함) |
| 실서버 대조(live) | 빈 볼륨으로 db → migrate → 시드(admin → dev-users) → api·Worker(Mock ERP)를 띄우고 `frontend/tests/live-*.test.ts` 실행. 통과 수가 기준(274)보다 적거나 건너뛴 테스트가 있으면 실패 |

- 여러 작업이 같은 PC·Docker 엔진을 쓰므로 `CRM_CI_PROJECT`는 작업마다 고유하게 정합니다.
- 반복 중에는 관련 단계만 돌리고, `ci.sh` 전체는 병합 요청 직전 1회 돌립니다.
- OpenAPI를 바꾸면 같은 브랜치에서 `npm run gen:api` 결과도 갱신합니다.
- 변수 목록은 [scripts/ci.sh](scripts/ci.sh) 머리말, Compose 스모크는 [scripts/compose-smoke.sh](scripts/compose-smoke.sh)에 있습니다.

에이전트 운영 규칙(문서 지도·메시지 형식·속도 규칙)은 [AGENTS.md](AGENTS.md)를 봅니다.

---

## 7. 품질 현황

### 7-1. 최종 `ci.sh` (`1245f9a`, 제품 코드는 `main` `90c401d6`과 같음)

| 항목 | 결과 |
|---|---|
| 종료 코드 | **0** (2026-12-29, 약 61분) |
| backend pytest | 6,327 통과 · 0 실패 · 2,035 건너뜀 |
| frontend 단위(Vitest) | 3,075 통과 · 0 실패 · 282 건너뜀 |
| 화면 점검 | 19종 PASS |
| live(실서버 대조) | 274 통과 · 0 실패 · 0 건너뜀 |

실행 로그는 저장소 밖에 있습니다.

### 7-2. QA 판정

| 보고서 | 판정 |
|---|---|
| [QA-P7-security-usability.md](docs/qa/reports/QA-P7-security-usability.md) | PHASE 7 판정 **CONDITIONAL PASS**, 열린 결함 0건. |
| [QA-P6-roles-stages.md](docs/qa/reports/QA-P6-roles-stages.md) | CONDITIONAL PASS. 남긴 낮음 결함은 PHASE 7에서 처리 |
| [QA-P5-ui-a11y.md](docs/qa/reports/QA-P5-ui-a11y.md) | 전체 화면 디자인·접근성: CONDITIONAL PASS(P5-11 백로그) |
| [QA-P4-integration.md](docs/qa/reports/QA-P4-integration.md) · [QA-P4-final-recheck.md](docs/qa/reports/QA-P4-final-recheck.md) | MVP 인수: CONDITIONAL PASS, 필수 기능 PASS 11/11 |

확인하지 못한 것:

- PC 절전 복귀·시계 변경 뒤의 세션 만료
- Firefox. WebKit은 `1245f9a`에서 돌리지 않았습니다.

영업기회 등록 창의 403·404는 2026-12-30에 Chromium에서 각 3/3 통과했습니다. 404는 QA 전용 DB에서 고객사 행을 지워 만든 조건입니다.

### 7-3. 성능

목표: 대표 목록·집계 각각 **p95 ≤ 2초**(DE-2 규모: 기업당 고객 1만·기회 5만·활동 20만, 동시 25명).

| 측정 | 결과 |
|---|---|
| 순차(1명) 169개 변형 | 통과 168 · 주의 1 · FAIL 0 |
| 동시 10명 | 통과 52 · 주의 2 · FAIL 0, 최대 p95 1,102ms |
| 동시 25명 | 통과 9 · 주의 44 · FAIL 1(2,214ms) |

- FAIL 1건은 PC 부하가 클 때 측정한 값입니다. 조용한 시점에 16개 변형을 다시 재니 모두 2초 이하(최대 1,520ms)였습니다.
- 여유가 작은 주된 원인은 api가 단일 uvicorn 프로세스라는 점입니다.
- 인덱스 3개 적용 후(마이그레이션 0022) 담당자 목록 깊은 쪽 p95가 778ms → 67ms로 줄었습니다.
- 측정은 단일 PC·WSL에서, 다른 작업이 함께 돌 때 했습니다.
- MVP(PHASE 4) 때의 측정이며 PHASE 6·7 뒤에는 다시 재지 않았습니다.

출처: [perf-p4.md](docs/qa/reports/perf-p4.md), [mvp-acceptance.md](docs/project/mvp-acceptance.md) §5

---

## 8. 알려진 한계와 백로그

### 8-1. 알려진 한계 (요약)

- **운영 시작 불가**: 실제 ERP 연동과 운영 배포는 아직 범위 밖입니다. `CRM_ENV=prod`에서 mock 어댑터면 api·Worker가 시작하지 않고, 실제 어댑터(`http`)는 구현되지 않았습니다.
- **배포 서버 조건**: HTML에 `no-store`를 붙이지 않으면 뒤로 가기 때 앞사람 화면이 한 장면 보일 수 있습니다.
- **요청 제한**(로그인 IP 제한, 사용자 등록 거절 제한)은 api 프로세스 메모리에 있어 재시작하면 초기화되고, 인스턴스마다 따로 셉니다.
- **목록 덮어쓰기**: 사용자 역할이나 고객사 주소를 두 사람이 함께 고치면 나중에 저장한 목록 전체가 남습니다.
- **다른 기업 이메일**: 등록 거절 문구를 중립으로 바꾸고 횟수를 제한했지만, 짐작할 여지는 남습니다.
- 화면 대비 예외: [contrast-exceptions.md](frontend/docs/contrast-exceptions.md)

### 8-2. 백로그

남은 일은 [docs/project/backlog.md](docs/project/backlog.md) 한 곳에 정리합니다(운영 배포 전 필수 / 데이터·보안 / 사용성 / 시험·코드 정리).

### 8-3. 다음 시스템(ERP) 연계 기준 문서

[integration-contract.md](docs/architecture/integration-contract.md), [ADR-011](docs/architecture/adr/ADR-011-integration-outbox.md) · [ADR-015](docs/architecture/adr/ADR-015-catalog-ownership.md) · [ADR-016](docs/architecture/adr/ADR-016-sales-order-ownership.md), [data-model.md](docs/architecture/data-model.md) §3.4, [api-conventions.md](docs/architecture/api-conventions.md) §6~§8, [transaction-and-consistency-rules.md](docs/architecture/transaction-and-consistency-rules.md)

---

## 9. 문서 링크 모음

| 분류 | 문서 |
|---|---|
| 인수·사용 | [MVP 인수 안내](docs/project/mvp-acceptance.md) · [사용자 매뉴얼](docs/manual/README.md) · [백로그](docs/project/backlog.md) |
| 목표·계획 | [마스터 프롬프트](docs/project/master-prompt.md) · [통합 계획](docs/project/integrated-plan.md) · [PHASE 2 실행 계획](docs/project/phase2-execution-plan.md) · [PHASE 3 실행 계획](docs/project/phase3-execution-plan.md) · [P6 설계](docs/project/tasks/P6-roles-stages.md) · [P7 설계](docs/project/tasks/P7-security-usability.md) |
| 요구사항 | [제품 비전](docs/requirements/product-vision.md) · [MVP 범위](docs/requirements/mvp-scope.md) · [기능 요구사항](docs/requirements/functional-requirements.md) · [업무 시나리오](docs/requirements/business-scenarios.md) |
| 설계 | [아키텍처](docs/architecture/architecture.md) · [오너 결정표](docs/architecture/owner-decisions.md) · [트랜잭션·정합성 규칙](docs/architecture/transaction-and-consistency-rules.md) |
| 데이터 모델 | [data-model.md](docs/architecture/data-model.md) |
| API | [API 규약](docs/architecture/api-conventions.md) · [OpenAPI 스냅샷](backend/openapi/openapi.json) |
| 연동 계약 | [ERP 연동 계약](docs/architecture/integration-contract.md) |
| ADR | [ADR 목록](docs/architecture/adr/README.md) |
| UX | [레이아웃 원칙](docs/ux/crm-layout-principles.md) · [디자인 시스템 매핑](docs/ux/design-system-mapping.md) · [사이트맵](docs/ux/ui-sitemap.md) · [화면 명세](docs/ux/screen-spec-draft.md) · [사용자 흐름](docs/ux/user-flows.md) |
| QA | [테스트 계획](docs/qa/test-plan.md) · [테스트 시나리오](docs/qa/test-scenarios.md) · [보고서 폴더](docs/qa/reports/) · [성능 보고서](docs/qa/reports/perf-p4.md) |
| 구현 안내 | [backend/README.md](backend/README.md) · [frontend/README.md](frontend/README.md) |
| 운영 규칙 | [AGENTS.md](AGENTS.md) |
