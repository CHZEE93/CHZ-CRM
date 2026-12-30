# CHZ CRM 인수인계서

작성 2026-12-30. 개발 마감 시점의 상태를 적었습니다.

이 문서는 이 프로젝트를 처음 넘겨받는 개발자 겸 운영자를 위한 것입니다. 이 문서만 읽고 PC에 띄우고, 계정을 만들고, 기능을 이해하고, 고치고, 검증할 수 있게 썼습니다. 더 깊은 규칙은 링크한 원본 문서를 보면 됩니다.

- 화면에 보이는 이름은 「」로 적었습니다.
- 문서와 코드가 다르면 **코드가 맞습니다**.
- 「2026-12-30 별도 시험 환경에서 확인」은 개발 데이터와 분리한 Compose 프로젝트에서 직접 돌려 본 명령입니다(계정 만들기, 5장, `compose.override.yaml`). `start-dev.bat --init`과 비밀번호 재설정 명령은 같은 날 QA가 새로 받은 폴더에서 확인했습니다. 전체 검증(`ci.sh`)은 이 문서를 쓰면서 돌리지 않았습니다.

## 목차

1. [한눈에 보기](#1-한눈에-보기)
2. [시스템 구성](#2-시스템-구성)
3. [실행 환경](#3-실행-환경)
4. [계정과 비밀번호](#4-계정과-비밀번호)
5. [데이터 관리](#5-데이터-관리)
6. [기능 설명](#6-기능-설명)
7. [역할과 권한](#7-역할과-권한)
8. [공통 동작 규칙](#8-공통-동작-규칙)
9. [코드 구조](#9-코드-구조)
10. [시험과 검증](#10-시험과-검증)
11. [ERP 연동](#11-erp-연동)
12. [문제 해결](#12-문제-해결)
13. [알려진 한계와 남은 일](#13-알려진-한계와-남은-일)
14. [문서 안내와 인수 확인 체크리스트](#14-문서-안내와-인수-확인-체크리스트)

---

## 1. 한눈에 보기

CHZ CRM은 기업 간 거래(B2B)를 위한 고객관리 시스템입니다. 특정 업종에 묶이지 않습니다.

업무 흐름은 이렇습니다. 신규 문의(「Lead」)를 받습니다. 검토해서 고객사·담당자·영업기회로 바꿉니다. 견적을 만들어 승인받고 보냅니다. 고객이 수락하면 ERP(전사 자원 관리 시스템)에 수주 요청을 보냅니다. 지금 ERP는 **진짜가 아니라 모의 ERP**입니다.

| 항목 | 내용 |
|---|---|
| 저장소 | <https://github.com/CHZEE93/CHZ-CRM> |
| 기준 버전 | 제품 코드 기준 `90c401d6`(2026-12-29), 그 뒤는 문서만 바뀜(`.env.example`은 주석 한 줄). 2026-12-30 개발 마감 |
| 상태 | 개발 마감. 로컬 개발 환경에서 동작합니다. **운영(실서비스) 시작은 아직 불가**합니다([13장](#13-알려진-한계와-남은-일)) |
| 용어 | **PHASE**: 개발 단계 번호(1~7까지 끝남). **Task**: 앱 안의 할 일 기능. 문서에 나오는 「PM」「Architect」「QA」「Bot」은 개발 당시의 역할 이름입니다 |

### 바로 할 일 5줄

1. 저장소를 받고 `.env.example`을 `.env`로 복사해 비밀번호와 로그인 제한 키를 직접 정합니다([3.3](#33-env-변수)).
2. Windows라면 `start-dev.bat --init`을 한 번 실행합니다([3.4](#34-처음-설치)).
3. 브라우저에서 `http://localhost:5173`을 엽니다. `127.0.0.1`로 열면 안 됩니다.
4. 관리자 계정과 개발 사용자 3명으로 로그인해 봅니다([4장](#4-계정과-비밀번호)).
5. [14장 체크리스트](#14-문서-안내와-인수-확인-체크리스트)를 따라 업무 흐름을 끝까지 확인합니다.

---

## 2. 시스템 구성

### 2.1 그림

```mermaid
flowchart LR
  B["브라우저<br/>localhost:5173"] --> V["화면<br/>Vite 개발 서버<br/>(컨테이너 아님)"]
  V -- "/api 전달" --> A["api<br/>FastAPI :8000"]
  subgraph D["Docker Compose (프로젝트 chz-crm)"]
    M["migrate<br/>DB 구조 적용 후 종료"] --> P[("db<br/>PostgreSQL<br/>PC의 55432")]
    A --> P
    W["worker<br/>ERP 요청 전달"] --> P
  end
  P --- Vol[("볼륨 chz-crm_db-data")]
  W -. "지금은 모의 ERP" .-> E["ERP"]
```

### 2.2 구성 요소

| 이름 | 하는 일 | 포트(PC에서) | 실행 방식 |
|---|---|---|---|
| 화면(프론트) | 사용자가 보는 웹 화면. `/api` 요청을 api로 넘김 | 5173 | PC의 Node로 `npm run dev`. `compose.yaml`에 없음 |
| `api` | 업무 API | 8000 (이 PC에서만 열림) | Compose |
| `worker` | ERP 수주 요청과 알림 전달, 만료된 중복 방지 기록 정리 | 없음 | Compose. api와 같은 이미지 |
| `migrate` | DB 구조를 최신으로 만들고 종료. 계정 생성 명령도 이 서비스로 실행 | 없음 | Compose 일회성 |
| `db` | PostgreSQL | 55432 (이 PC에서만 열림) | Compose |
| `test` | 백엔드 시험 실행 | 없음 | `--profile test`일 때만 |

- worker는 여러 개를 띄워도 DB 잠금을 쥔 하나만 일합니다.
- api와 worker는 `migrate`가 성공한 뒤에 뜹니다.
- **데이터는 모두 Docker 볼륨 `chz-crm_db-data`에 있습니다.** 컨테이너 안 경로는 `/var/lib/postgresql`입니다. Compose 프로젝트 이름을 바꾸면 볼륨 이름도 `<프로젝트>_db-data`로 바뀝니다.
- 메시지 브로커나 Redis 같은 추가 서버는 없습니다.

### 2.3 기술 스택

| 영역 | 구성과 버전 |
|---|---|
| 백엔드 | Python 3.14, FastAPI 0.165.0, uvicorn 0.55.0, SQLAlchemy 2.1.9, Alembic 1.20.1, psycopg 3.3.9, Pydantic 2.14.4, argon2-cffi 25.1.0(비밀번호 해시) |
| 패키지 관리 | uv 0.13.10 (`backend/uv.lock`) |
| DB | PostgreSQL 18.7 |
| 화면 | React 19.3.1, TypeScript 6.0.3, Vite 8.4.0, TanStack Query 5.108.4, TanStack Table 9.3.1, React Router 8.5.3, react-hook-form 7.92.0, Tailwind 4.3.5 |
| 시험 | pytest 9.2.0, Vitest 5.1.2, Playwright 1.65.1 |

---

## 3. 실행 환경

### 3.1 필요한 프로그램

| 프로그램 | 버전·조건 | 비고 |
|---|---|---|
| Docker Desktop | WSL2(리눅스 하위 시스템) 사용 | Python과 PostgreSQL은 PC에 설치하지 않아도 됩니다. 컨테이너 안에서 돕니다 |
| Node.js | 24 이상 (24.12.0, npm 11.6.2에서 확인) | 화면 실행용 |
| Git | 버전 제한 없음 | 저장소 받기, `scripts/ci.sh` 실행용 bash |
| 브라우저 | Chrome·Edge 계열 권장 | Firefox·Safari는 일부만 확인했거나 확인하지 않았습니다([13장](#13-알려진-한계와-남은-일)) |

### 3.2 내려받기

```sh
git clone https://github.com/CHZEE93/CHZ-CRM.git
cd CHZ-CRM
```

### 3.3 .env 변수

`.env`는 저장소 루트의 설정 파일입니다. `.env.example`을 복사해 만듭니다. **커밋하지 않습니다.**

```sh
cp .env.example .env
```

#### 직접 정해야 하는 값

예시 파일의 값은 자리표시자입니다. 모두 바꿉니다. 비밀번호에 `$` 같은 특수 문자를 쓰면 Compose가 다르게 읽을 수 있으니 영문과 숫자를 권합니다.

| 변수 | 뜻 | 필수 | 기본값 |
|---|---|---|---|
| `POSTGRES_DB` | DB 이름 | 필수 | 없음(예시 `chz_crm`) |
| `POSTGRES_USER` | DB 최고 관리자 계정. 마이그레이션과 계정 생성에만 씀 | 필수 | 없음(예시 `crm_bootstrap`) |
| `POSTGRES_PASSWORD` | 위 계정 비밀번호 | 필수 | 없음 |
| `CRM_DB_OWNER_PASSWORD` | 테이블 소유 역할 `crm_owner` 비밀번호 | 필수 | 없음 |
| `CRM_DB_APP_PASSWORD` | api가 쓰는 역할 `crm_app` 비밀번호 | 필수 | 없음 |
| `CRM_DB_WORKER_PASSWORD` | worker가 쓰는 역할 `crm_worker` 비밀번호 | 필수 | 없음 |
| `CRM_LOGIN_THROTTLE_KEY` | 로그인 실패 횟수를 세는 비밀 키. 32자 이상 | 필수(없으면 api가 시작 안 함) | 없음 |
| `CRM_SEED_ADMIN_PASSWORD` | 최초 관리자 비밀번호(12자 이상) | `start-dev.bat --init`을 쓸 때 | 없음(예시 파일에는 주석) |
| `CRM_SEED_DEV_PASSWORD` | 개발 사용자 3명의 공통 비밀번호(12자 이상) | 개발 사용자를 만들 때 | 예시 자리표시자 |

로그인 제한 키는 이렇게 만듭니다. PC에 Python이 없으면 긴 무작위 문자열을 직접 넣어도 됩니다.

```sh
python3 -c "import secrets; print(secrets.token_urlsafe(48))"
```

#### 선택 값 (`.env`에 적으면 적용되는 것)

`compose.yaml`이 읽어서 컨테이너에 넘기는 값은 아래가 전부입니다.

| 변수 | 뜻 | 기본값 |
|---|---|---|
| `CRM_ENV` | 실행 환경 `dev`·`test`·`prod` | `dev` |
| `CRM_LOG_LEVEL` | 로그 수준 | `INFO` |
| `CRM_API_HOST_PORT` | PC에서 api를 여는 포트 | `8000` |
| `CRM_DB_HOST_PORT` | PC에서 DB를 여는 포트 | `55432` |
| `CRM_AUTH_ALLOWED_ORIGINS` | 로그인을 허용할 화면 주소 목록(JSON). 비우면 요청 자신의 주소만 | `[]` |

`CRM_SEED_ADMIN_EMAIL`(최초 관리자 이메일)은 `scripts/dev-seed.sh`(= `start-dev.bat --init`)가 읽습니다. 기본값은 `admin@example.invalid`입니다.

#### 주의: `.env`에 적어도 적용되지 않는 값

`.env.example`에는 아래 값들도 있습니다. 코드는 이 환경 변수를 읽지만, **`compose.yaml`이 컨테이너에 넘기지 않습니다.** 그래서 `.env`만 고치면 아무것도 바뀌지 않고 기본값으로 돕니다.

| 변수 | 뜻 | 코드 기본값 |
|---|---|---|
| `CRM_DOCS_ENABLED` | API 문서 화면(`/docs`) 켜기 | `prod`가 아니면 켬 |
| `CRM_SESSION_IDLE_TIMEOUT_MINUTES` | 조작 없을 때 로그인 만료(분) | 30 |
| `CRM_SESSION_ABSOLUTE_TIMEOUT_HOURS` | 로그인 최대 유지(시간) | 12 |
| `CRM_SESSION_COOKIE_NAME` | 세션 쿠키 이름 | `crm_session` |
| `CRM_LOGIN_LOCK_STEPS` | 단계별 잠금 `[[횟수,초],…]` | `[[5,60],[10,300],[15,900]]` |
| `CRM_LOGIN_THROTTLE_STALE_HOURS` | 실패 횟수 초기화 시간 | 24 |
| `CRM_LOGIN_IP_MAX_ATTEMPTS` · `CRM_LOGIN_IP_WINDOW_SECONDS` | 같은 IP 로그인 시도 제한 | 20회 / 60초 |
| `CRM_USER_CREATE_REJECT_MAX` · `CRM_USER_CREATE_REJECT_WINDOW_SECONDS` | 사용자 등록 거절 제한 | 10건 / 3600초 |
| `CRM_AUTH_CLIENT_IP_HEADER` | 프록시가 넣는 접속자 IP 헤더 | 비움 |
| `CRM_DB_POOL_*` · `CRM_DB_AUX_POOL_*` | DB 연결 수 | 코드 참조 |
| `CRM_SECURITY_EVENT_ALERT_AFTER_FAILURES` | 보안 기록 실패 경보 기준 | 3 |
| `CRM_WORKER_*` · `CRM_IDEMPOTENCY_*` | worker 주기, 중복 요청 방지 | 코드 참조 |
| `CRM_ERP_ADAPTER` | ERP 연결 방식 `mock`·`http`(미구현) | `mock` |
| `CRM_ERP_MOCK_SCENARIO` | 모의 ERP 동작 | `ACCEPT` |
| `CRM_INTEGRATION_*` | 재시도 간격, 점유 만료, 한 번에 처리할 건수 | `[60,300,900]`초 등 |

바꾸려면 저장소 루트에 `compose.override.yaml`을 만들어 해당 서비스의 `environment`에 넣는 방법이 있습니다. `docker compose`를 `-f` 없이 실행하면 이 파일을 자동으로 읽습니다(2026-12-30 별도 시험 환경에서 확인). 이 파일은 `.gitignore`에 없으니 커밋하지 않게 주의합니다.

```yaml
# compose.override.yaml (예: 모의 ERP가 거절하게 만들기)
services:
  worker:
    environment:
      CRM_ERP_MOCK_SCENARIO: REJECT
```

파일을 만든 뒤 적용하고 확인합니다. `REJECT`가 나오면 컨테이너에 들어간 것입니다.

```sh
docker compose up -d
docker compose exec -T worker printenv CRM_ERP_MOCK_SCENARIO
```

되돌리려면 넣은 줄을 지우고 `docker compose up -d`를 다시 실행합니다.

전체 설정 목록의 정본은 `backend/src/chz_crm/shared/config.py`입니다.

### 3.4 처음 설치

#### Windows에서 한 번에

1. Docker Desktop을 켭니다.
2. `.env`를 만들고 [직접 정해야 하는 값](#직접-정해야-하는-값)을 모두 채웁니다. `CRM_SEED_ADMIN_PASSWORD`도 넣습니다.
3. 저장소 루트에서 실행합니다.

```bat
start-dev.bat --init
```

순서는 다음과 같습니다. Docker 연결 확인 → 백엔드 빌드·기동 → api 응답 대기(최대 3분) → `npm ci`와 계정 생성 → 화면 서버 새 창 → 브라우저 열기. `--dry-run`을 붙이면 명령만 보여 줍니다.

#### 손으로 (위와 같은 일)

Windows의 Docker 연결이 안 되는 PC에서는 WSL root 셸에서 WSL 소켓을 씁니다. 리눅스 쪽에 Docker가 바로 연결되면 `export DOCKER_HOST` 줄은 필요 없습니다.

```sh
wsl -u root
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
cd /mnt/c/<저장소를 받은 폴더>
docker compose up -d --build
curl http://127.0.0.1:8000/api/v1/health    # {"status":"ok","database":"ok"}
```

`up` 직후 몇 초는 응답이 없을 수 있습니다.

그다음 계정을 만듭니다([4.1](#41-계정-만들기시드)). 마지막으로 화면을 띄웁니다. 이 명령은 Node를 설치한 쪽(보통 Windows)에서 실행합니다.

```sh
cd frontend
npm ci
npm run dev
```

### 3.5 평소에 켜고 끄기

| 할 일 | Windows | 손으로 (WSL, 저장소 루트) |
|---|---|---|
| 켜기 | `start-dev.bat` | `docker compose up -d --build` 후 `cd frontend && npm run dev` |
| 상태 보기 | — | `docker compose ps -a` |
| 로그 보기 | — | `docker compose logs --tail 80 api worker migrate` |
| 끄기 | `stop-dev.bat`, 그리고 화면 서버 창에서 Ctrl+C | `docker compose stop` |

- `stop-dev.bat`은 컨테이너만 멈춥니다. 데이터는 남습니다.
- `start-dev.bat` 옵션: `--project 이름`(또는 환경 변수 `CRM_DEV_PROJECT`), `--dry-run`, `--init`, `--no-pause`, `--help`.
- 코드를 받은 뒤에는 `start-dev.bat`을 다시 실행하면 이미지를 다시 빌드하고 DB 구조도 자동으로 올립니다. 화면 패키지가 바뀌었으면 `frontend`에서 `npm ci`를 먼저 합니다.

### 3.6 포트 바꾸기

`start-dev.bat`은 `.env`의 `CRM_API_HOST_PORT`를 **읽지 않습니다**(기본 8000으로 덮어씁니다). cmd에서 이렇게 합니다.

```bat
set CRM_API_HOST_PORT=8100
set CRM_FRONT_PORT=5180
set CRM_DB_HOST_PORT=55500
start-dev.bat
```

`stop-dev.bat`은 포트 설정이 필요 없습니다.

손으로 띄울 때는 `.env`에 `CRM_API_HOST_PORT`를 적고, 화면 서버에 api 주소를 알려 줍니다. PowerShell 예:

```powershell
$env:CRM_DEV_API = 'http://127.0.0.1:8100'
npm run dev -- --port 5180
```

화면 포트를 바꿔도 브라우저가 `localhost:<포트>`로 직접 열고 개발 서버가 `/api`를 넘기면 로그인 주소 확인은 그대로 통과합니다.

### 3.7 이름을 바꿔 하나 더 띄우기

`--project 이름`이나 `docker compose -p 이름`을 쓰면 별도의 컨테이너와 볼륨이 생깁니다. 포트도 겹치지 않게 바꿔야 합니다.

**주의:** 이미지 태그 `chz-crm-backend:dev`는 이름을 바꿔도 **공유됩니다.** 다른 코드로 빌드하면 기존 태그를 덮어씁니다.

---

## 4. 계정과 비밀번호

저장소에는 고정 계정과 비밀번호가 없습니다. 직접 만듭니다.

### 4.1 계정 만들기(시드)

「시드」는 처음 필요한 데이터를 넣는 일입니다. 순서는 **관리자 먼저, 개발 사용자 다음**입니다. WSL 셸에서 저장소 루트 기준입니다. 아래 두 `docker compose run` 명령은 2026-12-30 별도 시험 환경에서 확인했습니다.

```sh
read -rs CRM_SEED_ADMIN_PASSWORD && export CRM_SEED_ADMIN_PASSWORD   # 12자 이상
docker compose run --rm -e CRM_SEED_ADMIN_EMAIL=admin@example.invalid -e CRM_SEED_ADMIN_PASSWORD \
  migrate python -m chz_crm.provisioning admin

read -rs CRM_SEED_DEV_PASSWORD && export CRM_SEED_DEV_PASSWORD       # 12자 이상
docker compose run --rm -e CRM_SEED_ADMIN_EMAIL=admin@example.invalid -e CRM_SEED_DEV_PASSWORD \
  migrate python -m chz_crm.provisioning dev-users
```

| 계정 | 역할 | 만드는 명령 |
|---|---|---|
| `admin@example.invalid`(직접 정한 이메일) | 운영 관리자 | `admin` |
| `sales-manager@example.invalid` | 영업 관리자 | `dev-users` |
| `sales-rep@example.invalid` | 영업 담당자 | `dev-users` |
| `integration-operator@example.invalid` | 연동 운영자 | `dev-users` |

- `admin`은 기업(데이터를 나누는 단위), 공통 코드, 세율, 단위, 파이프라인 단계, 역할 4종도 함께 만듭니다.
- 기업 이름은 `CRM_SEED_COMPANY_NAME`(기본 「기본 기업」), 표시 이름은 `CRM_SEED_ADMIN_DISPLAY_NAME`(기본 「관리자」)으로 정합니다. `-e`로 넘깁니다.
- `dev-users`는 `CRM_ENV=prod`에서 거부됩니다.
- 여러 번 실행해도 중복되지 않습니다. 있는 사용자의 비밀번호는 덮어쓰지 않습니다.
- 명령 끝에 기업별 요약이 나옵니다. 0인 항목이 있으면 종료 코드 1입니다.
- 시드로 만든 계정은 첫 로그인 때 비밀번호를 바꾸지 않아도 됩니다.

### 4.2 역할별 계정을 더 만들기

1. 운영 관리자로 로그인합니다.
2. 「관리」 → 「사용자」 → 「＋ 사용자 등록」.
3. 「이메일」, 「표시명」, 「초기 비밀번호」(12자 이상)를 넣고 역할을 하나 이상 고릅니다.
4. 「등록」을 누릅니다.

- 이메일은 등록 후 바꿀 수 없습니다.
- 초기 비밀번호는 직접 전달합니다. 사용자는 첫 로그인에서 비밀번호를 바꿔야 합니다.

### 4.3 비밀번호 재설정

화면에는 관리자가 남의 비밀번호를 재설정하는 기능이 없습니다. 명령줄로 합니다.

```sh
read -rs CRM_RESET_PASSWORD && export CRM_RESET_PASSWORD             # 12자 이상
docker compose run --rm -e CRM_RESET_PASSWORD migrate python -m chz_crm.reset_password --email user@example.invalid
```

- 그 사용자의 로그인 세션이 모두 끝나고 로그인 잠금이 풀립니다.
- 다음 로그인에서 비밀번호를 바꿔야 합니다.
- 종료 코드: 0 성공, 1 대상 없음(또는 시스템 사용자), 2 비밀번호가 없거나 12자 미만.

### 4.4 로그인 잠금

같은 계정(이메일)에서 연속으로 틀리면 잠깁니다.

| 연속 실패 | 잠금 시간 |
|---|---|
| 5회 | 1분 |
| 10회 | 5분 |
| 15회, 그 뒤 5회마다 | 15분 |

- 잠긴 동안에는 맞는 비밀번호도 거절됩니다. 그때의 시도는 세지 않습니다.
- 횟수는 로그인 성공, 비밀번호 재설정, 관리자의 잠금 해제, 마지막 실패 뒤 24시간 경과로 초기화됩니다.
- 같은 IP에서 1분에 20회를 넘겨도 거절됩니다. 이 기록은 api 메모리에 있어 재시작하면 없어집니다.
- **잠금 해제:** 「사용자」에서 그 사람을 열고 「로그인 잠금 해제」. 잠겼는지는 화면에 표시되지 않습니다.
- 비밀번호 변경 화면에서 현재 비밀번호를 계속 틀려 생긴 잠금은 이 버튼으로 풀리지 않습니다. 시간이 지나길 기다리거나 4.3 명령을 씁니다.
- 관리자 자신이 잠겼고 다른 관리자가 없으면 4.3 명령을 씁니다.

### 4.5 세션 만료

- 조작이 없으면 **30분**, 로그인한 뒤 **12시간**이면 만료됩니다. 먼저 닿는 쪽입니다.
- 만료되면 요청이 없어도 화면을 가리고 로그인 창을 띄웁니다. 같은 사용자로 로그인하면 입력하던 내용이 남아 있습니다.
- 다른 사용자로 로그인하면 이전 화면과 입력은 버립니다.

---

## 5. 데이터 관리

저장소에는 백업·복원 스크립트와 자동화가 **없습니다.** 손으로 하는 아래 명령은 2026-12-30 별도 시험 환경에서 확인했습니다. 시드 계정과 고객사·Lead 몇 건을 넣고 백업한 뒤, 볼륨을 지우고 새 빈 볼륨에 복원했습니다. 다음이 복원 전후에 같았습니다.

- 테이블 38개의 건수와 소유자(모두 `crm_owner`)
- RLS(회사별 데이터 분리) 정책 37개, 테이블 권한, DB 역할 속성과 비밀번호
- api 상태 확인, 4개 계정 로그인, 고객사·Lead 목록

다른 PC로 옮기는 것은 직접 해 보지 않았습니다. 실제 자료를 넣기 전에 한 번 연습해 보십시오.

모든 명령은 WSL 셸의 저장소 루트 기준입니다. 백업 파일은 저장소 밖에 둡니다. 개인정보가 들어 있습니다.

### 5.1 백업

2026-12-30 별도 시험 환경에서 확인. `db`가 켜져 있어야 합니다.

```sh
# 데이터베이스
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > ../chz_crm.dump
# DB 역할(crm_owner·crm_app·crm_worker). 비밀번호 해시가 들어 있으니 안전하게 보관
docker compose exec -T db sh -c 'pg_dumpall -U "$POSTGRES_USER" --globals-only' > ../chz_crm_roles.sql
```

`.env`도 따로 안전하게 보관합니다. DB 비밀번호와 로그인 제한 키가 필요합니다.

### 5.2 복원

2026-12-30 별도 시험 환경에서 확인. 다른 PC라면 저장소, 백업할 때의 `.env`, 백업 파일 두 개가 필요합니다.

> ⚠ **경고:** 첫 줄의 `down -v`는 지금 DB의 **모든 데이터를 지웁니다.** 되돌릴 수 없습니다. 백업 파일이 있는지 먼저 확인하십시오.

```sh
docker compose down -v                      # ⚠ 지금 데이터 삭제
docker compose up -d db                     # 빈 DB
until docker compose exec -T db pg_isready -h 127.0.0.1 -q; do sleep 2; done   # DB 준비 대기
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < ../chz_crm_roles.sql
docker compose exec -T db sh -c 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < ../chz_crm.dump
docker compose up -d --build                # migrate가 남은 구조 변경을 적용한 뒤 api·worker 기동
```

- 역할 복원 때 `ERROR:  role "crm_bootstrap" already exists` 한 줄은 예상되는 것입니다(계정 이름은 `POSTGRES_USER`).
- `pg_restore`는 아무것도 출력하지 않고 끝나면 성공입니다. 오류가 나면 거기서 멈춥니다. 그때는 `down -v`부터 다시 합니다.
- 대기 줄의 `-h 127.0.0.1`은 빼지 않습니다. 처음 만드는 DB가 준비를 끝내기 전의 임시 서버를 건너뛰기 위한 것입니다.
- `.env`의 `POSTGRES_*`는 백업할 때와 같게 둡니다. 역할 SQL이 비밀번호를 백업 시점 값으로 되돌리므로 `CRM_DB_*_PASSWORD`도 같게 둡니다.
- 복원 뒤에는 로그인, 목록 건수, 견적 번호를 확인합니다.

### 5.3 초기화

2026-12-30 별도 시험 환경에서 확인. 지운 뒤 빈 DB가 만들어지고 계정 만들기가 다시 됐습니다.

> ⚠ **경고:** 아래 명령은 **모든 데이터를 지웁니다.**

```sh
docker compose down -v      # ⚠ 컨테이너, 네트워크, 볼륨 chz-crm_db-data 삭제
docker compose up -d --build
# 그다음 4.1의 계정 만들기를 다시 실행
```

- `docker compose stop`이나 `docker compose down`(`-v` 없음)은 데이터를 지우지 않습니다.
- `docker volume rm chz-crm_db-data`, `docker volume prune`도 ⚠ 데이터를 지울 수 있습니다.

### 5.4 DB 직접 들여다보기

2026-12-30 별도 시험 환경에서 확인. 나올 때는 `\q`를 칩니다.

```sh
docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

부트스트랩 계정은 모든 기업의 데이터를 봅니다. 읽기만 하고, 고치지 않는 것을 권합니다. 화면 밖에서 고치면 감사 기록이 남지 않습니다.

---

## 6. 기능 설명

### 6.0 화면 지도와 업무 전체 흐름

#### 메뉴

| 메뉴 | 경로 | 보려면 필요한 권한 |
|---|---|---|
| 「홈」 | `/` | 「홈」 참조(6.1) |
| 「대시보드」 | `/dashboard` | `report.read` |
| 「Lead」 | `/leads`, `/leads/:id` | `lead.read` |
| 「영업기회」 | `/opportunities`, `/opportunities/:id` | `opportunity.read` |
| 「고객」 → 「고객사」 | `/accounts`, `/accounts/:id` | `account.read` |
| 「고객」 → 「담당자」 | `/contacts`, `/contacts/:id` | `contact.read` |
| 「활동」 → 「Task」 | `/tasks` | `task.read` |
| 「활동」 → 「활동 기록」 | `/activities` | `activity.read` |
| 「견적」 → 「견적 목록」 | `/quotes`, `/quotes/:lineageId` | `quotation.read` |
| 「견적」 → 「승인함」 | `/quotes/approvals` | `quotation.approve` |
| 「상품」 | `/products`, `/products/:id` | `catalog.read` |
| 「관리」 → 「사용자」 | `/admin/users` | `admin.user.manage` |
| 「관리」 → 「역할·권한」 | `/admin/roles` | `admin.role.manage` |
| 「관리」 → 「기업 설정」 | `/admin/company` | `admin.company.manage` |
| 「관리」 → 「공통 코드」 | `/admin/codes` | `admin.code.manage` |
| 「관리」 → 「파이프라인 단계」 | `/admin/pipeline` | `admin.pipeline.manage` |
| 「관리」 → 「ERP 연동 요청」 | `/admin/integrations` | `integration.read` |
| 「관리」 → 「ERP 매핑 점검」 | `/admin/erp-mapping` | `integration.read` |
| 「관리」 → 「Audit Log」 | `/admin/audit-log` | `audit.read` |
| 「환경설정」(왼쪽 아래) | `/settings` | 로그인만 |

그 밖에 로그인 `/login`, 비밀번호 변경 `/password-change`가 있습니다. 화면 경로의 정본은 `frontend/src/app/screens.ts`입니다.

화면 공통 구성은 왼쪽 「주 메뉴」, 위쪽 제목 줄, 본문입니다. 위쪽의 「통합 검색」 칸과 알림(종 모양) 버튼은 **자리만 있고 동작하지 않습니다.** 검색은 각 목록의 검색 칸을 씁니다.

목록의 검색·필터·정렬·페이지는 주소(URL)에 남습니다. 상세에서 돌아오면 그대로입니다.

#### Lead에서 수주 요청까지

```mermaid
flowchart TD
  S0["준비: 상품 등록(운영 관리자)"] --> S1["Lead 등록"]
  S1 --> S2["접촉중 → 적격"]
  S2 --> S3["전환: 고객사 + 담당자 + 영업기회 생성"]
  S3 --> S4["영업기회에서 견적 작성, 품목 입력"]
  S4 --> S5["승인 요청"]
  S5 --> S6["영업 관리자 승인"]
  S6 --> S7["영업기회를 제안 또는 협상으로 이동 후 발송 기록"]
  S7 --> S8["고객 수락 기록"]
  S8 --> S9["견적 수락됨 + 영업기회 성공 + ERP 수주 요청 생성"]
  S9 --> S10["worker가 모의 ERP에 전달"]
  S10 --> S11["ERP 성공, 또는 ERP 조치 필요 → 매핑 정정 후 재시도"]
```

처음부터 끝까지 따라 하면 이렇습니다.

1. **운영 관리자**: 「상품」에서 「＋ 신규 상품」으로 상품을 하나 이상 만듭니다. 「판매 가능」을 체크합니다.
2. **영업 담당자**: 「Lead」에서 「＋ 신규 Lead」. 「회사」, 「담당자 이름」, 연락처, 「출처」를 넣습니다.
3. Lead 상세의 진행 바에서 「접촉중」, 이어서 「적격」을 누릅니다.
4. 「▶ 전환」. 고객사(새로 등록 또는 기존 연결), 담당자, 「기회명」·「예상 금액」·「예상 종료일」을 확인하고 「전환」.
5. 만들어진 영업기회를 열고 「더보기」 → 「＋ 견적 작성」. 「유효 기한」을 넣고 「작성」.
6. 품목을 검색해 추가하고 수량·단가·할인을 넣은 뒤 「임시 저장」.
7. 「▶ 승인 요청」.
8. **영업 관리자**: 「견적」 → 「승인함」에서 열어 「승인」. 자기가 제출한 견적은 승인할 수 없습니다.
9. **영업 담당자**: 영업기회 진행 바에서 「제안」으로 옮깁니다.
10. 견적에서 「▶ 발송 기록」. 시스템이 메일을 보내는 것이 아니라 보낸 사실만 기록합니다.
11. 「▶ 고객 수락 기록」. 고객 담당자, 받은 방법, 실제 수락 시각, 「증빙 참조」를 넣고 「수락 기록」. 되돌릴 수 없습니다.
12. **연동 운영자**: 「ERP 연동 요청」을 봅니다. 새 고객과 상품은 매핑이 없으므로 「ERP 조치 필요」가 됩니다. 고객 매핑(`ERP-C-0001`)과 품목 매핑(`ERP-I-EA-0001`)을 등록하고 「재시도」합니다([11장](#11-erp-연동)).
13. 「ERP 성공」과 `SO-MOCK-000001` 같은 모의 주문 번호가 보이면 끝입니다.

### 6.1 홈

**목적:** 로그인 직후 다음에 할 일을 봅니다. 경로 `/`.

| 영역 | 내용 | 필요한 권한 |
|---|---|---|
| 「오늘 할 일」 | 내가 담당이고 기한이 오늘이며 아직 안 지난 Task | `task.read` |
| 「지난 할 일」 | 내가 담당이고 기한이 지난 Task | `task.read` |
| 「승인 대기」 | 승인을 기다리는 견적 | `quotation.approve`와 `quotation.read` |
| 「조치 필요」 | 조치가 필요한 ERP 연동 요청 | `integration.read` |

- 영역마다 5건까지 보입니다. 더 있으면 전체 보기 링크가 나옵니다.
- 저절로 바뀌지 않습니다. 새로 고침 버튼으로 다시 읽습니다.
- 볼 수 있는 영역이 하나도 없는 사용자(예: 운영 관리자)는 홈 메뉴가 없고 첫 메뉴 화면이 열립니다.

### 6.2 고객사

**목적:** 거래처를 관리합니다. 경로 `/accounts`, `/accounts/:id`.

**할 수 있는 일**

- 목록: 「활성」·「보관」, 고객 코드·표시명·도메인 검색, 분류 필터.
- 「＋ 신규 고객사」: 「표시명」, 「등록번호」(사업자 등록번호), 「웹 도메인」, 「전화」, 주소.
- 상세: 「수정」, 「더보기」에서 담당자 추가·「보관」·「재활성화」·소유자 이관. 「개요」·「담당자」·「활동」 등의 탭.

**상태**

| 상태 | 뜻 | 바꾸는 방법 |
|---|---|---|
| 활성(`ACTIVE`) | 정상 | 「보관」 → 보관 |
| 보관(`ARCHIVED`) | 조회만 가능. 수정·담당자 추가·기회 생성 불가 | 「재활성화」 → 활성 |

**규칙과 제한**

- 고객 코드는 `C-000001` 형식으로 자동 부여됩니다. 빈 번호가 생길 수 있습니다.
- 등록번호가 같은 고객이 있으면(보관 고객 포함) 등록할 수 없습니다. 지금 검사 형식이 정해진 것은 한국 사업자 등록번호입니다.
- 이름 등이 비슷한 후보가 있으면 새로 만드는 사유를 적어야 합니다.
- 진행 중인 영업기회나 유효한 미결 견적이 있으면 보관할 수 없습니다.
- 내 소유가 아닌 고객은 영업 담당자에게 「요약 보기」로만 열립니다.
- 주소 목록은 통째로 저장됩니다. 두 사람이 함께 고치면 나중 저장이 목록 전체를 덮습니다.
- 소유자 이관은 고객사의 소유자를 바꿉니다. 보관 고객은 이관할 수 없습니다.

**권한:** `account.read` / `create` / `update` / `archive` / `reactivate` / `transfer`. 재활성화는 기본으로 운영 관리자만, 이관은 영업 관리자만 합니다.

### 6.3 담당자

**목적:** 고객사에 속한 사람을 관리합니다. 경로 `/contacts`, `/contacts/:id`.

- 담당자는 고객사 상세의 「더보기」 → 「＋ 담당자 추가」로 만듭니다. 「이름」, 「업무 이메일」, 「직책」, 「업무 전화」.
- 상태는 활성(`ACTIVE`)과 비활성(`INACTIVE`)입니다. 비활성 담당자는 견적 수락 기록에서 고를 수 없습니다.
- 담당자는 한 고객사에만 속합니다.
- 담당자에게도 소유자가 있어, 내 것이 아니면 영업 담당자에게는 요약만 보입니다.

**권한:** `contact.read` / `create` / `update` / `transfer` / `deactivate` / `reactivate`. 비활성화는 소유자나 영업 관리자, 재활성화와 이관은 영업 관리자가 합니다.

### 6.4 Lead

**목적:** 새 문의를 검토해 고객과 영업기회로 바꿉니다. 경로 `/leads`, `/leads/:id`.

**상태 흐름**

```mermaid
stateDiagram-v2
  [*] --> 신규
  신규 --> 접촉중
  접촉중 --> 적격
  적격 --> 전환 : 전환
  신규 --> 부적격
  접촉중 --> 부적격
  적격 --> 부적격
  부적격 --> 접촉중 : 재개
  전환 --> [*]
```

코드 값은 `NEW`, `CONTACTING`, `QUALIFIED`, `CONVERTED`, `DISQUALIFIED`입니다.

**할 수 있는 일:** 등록, 수정, 진행 바로 상태 이동, 「▶ 전환」, 「부적격 처리」, 「재개」, 소유자 이관, 「활동」 기록, Task 추가.

**규칙과 제한**

- 「신규」에서 「적격」으로 바로 갈 수 없습니다. 이전 단계로 되돌릴 수 없습니다.
- 전환은 「적격」에서만 됩니다. 고객사·담당자·영업기회가 한 번에 만들어지며 영업기회는 빠질 수 없습니다.
- 전환한 Lead는 끝난 상태입니다. 새 Task를 만들 수 없습니다. 활동 기록은 됩니다.
- 부적격 사유(「필요 없음」·「연락 불가」·「중복」·「기타」)를 고릅니다. 「기타」는 비고가 필수입니다.
- 재개는 영업 관리자만 합니다. 사유가 필요합니다. 담당자가 비활성이면 새 담당자를 골라야 합니다.

**권한:** `lead.read` / `create` / `update` / `transition` / `convert` / `reopen` / `transfer`.

### 6.5 영업기회

**목적:** 진행 중인 거래를 단계별로 관리합니다. 경로 `/opportunities`, `/opportunities/:id`.

**상태와 단계**

상태는 「진행중」(`OPEN`), 「성공」(`WON`), 「실패」(`LOST`)입니다. 「진행중」 안에 단계가 있습니다. 처음 설치의 단계는 아래와 같고 관리자가 바꿀 수 있습니다.

| 단계 | 키 | 분류 | 견적 발송 |
|---|---|---|---|
| 「자격 확인」 | `QUALIFICATION` | 진행 | 불가 |
| 「제안」 | `PROPOSAL` | 진행 | 가능 |
| 「협상」 | `NEGOTIATION` | 진행 | 가능 |
| 「성공」 | `WON` | 성공 | — |
| 「실패」 | `LOST` | 실패 | — |

```mermaid
stateDiagram-v2
  [*] --> 진행중
  진행중 --> 진행중 : 단계 이동
  진행중 --> 성공 : 견적 수락 기록
  진행중 --> 실패 : 실패 처리
  실패 --> 진행중 : 재개
  성공 --> [*]
```

**할 수 있는 일**

- 「테이블」·「Kanban」 보기. Kanban은 카드를 끌거나 「⋯」로 단계를 옮깁니다.
- 「＋ 신규 영업기회」(「기회명」, 「고객사」, 「예상 공급가액」 등).
- 상세: 진행 바, 「단계 이력」 탭, 견적 작성, 「실패 처리」, 「재개」, 소유자 이관.

**규칙과 제한**

- 「성공」은 직접 옮길 수 없습니다. 견적 수락 기록으로만 됩니다. 성공한 금액은 수락 견적의 공급가액입니다.
- 앞 단계로 되돌리려면 「역행 사유」가 필요합니다.
- 「실패 처리」에는 「실패 사유」가 필요합니다. 기본 사유는 「예산/가격」·「경쟁사」·「프로젝트 보류·취소」·「요구 불일치」·「무응답」·「기타」이고 「기타」는 메모가 필수입니다.
- 진행 중인 견적이 있으면 철회 사유를 함께 넣어야 실패 처리됩니다. 그 견적은 철회됩니다.
- 성공·실패한 영업기회는 수정할 수 없습니다. 소유자 이관은 상태와 상관없이 됩니다.
- 재개는 영업 관리자만 합니다. 직전 단계를 쓸 수 없으면 단계를 고릅니다.
- 영업기회 하나에는 견적 계보(개정을 묶은 것)가 하나만 있습니다.
- 번호는 `O-2026-000001` 형식입니다.

**권한:** `opportunity.read` / `create` / `update` / `change_stage` / `lose` / `reopen` / `transfer`.

### 6.6 견적

**목적:** 견적을 만들고 승인·발송·수락까지 기록합니다. 경로 `/quotes`, `/quotes/:lineageId`, `/quotes/approvals`.

**개정:** 견적 번호 하나(`Q-2026-000001`) 아래에 「개정 1」, 「개정 2」…가 쌓입니다. 내용을 바꿔야 하면 새 개정을 만듭니다. 이전 개정은 읽기 전용으로 남습니다.

**상태 흐름**

```mermaid
stateDiagram-v2
  [*] --> 작성중
  작성중 --> 승인대기 : 승인 요청
  승인대기 --> 승인됨 : 승인
  승인대기 --> 반려됨 : 반려
  승인됨 --> 발송됨 : 발송 기록
  발송됨 --> 수락됨 : 고객 수락 기록
  발송됨 --> 거절됨 : 거절 기록
  작성중 --> 철회됨 : 철회
  승인대기 --> 철회됨 : 철회
  승인됨 --> 철회됨 : 철회
  발송됨 --> 철회됨 : 철회
  승인대기 --> 만료됨 : 유효기한 지남
  승인됨 --> 만료됨 : 유효기한 지남
  발송됨 --> 만료됨 : 유효기한 지남
  수락됨 --> [*]
```

| 상태 | 코드 | 편집 | 다음에 할 수 있는 일 |
|---|---|---|---|
| 작성중 | `DRAFT` | 가능 | 「임시 저장」, 「▶ 승인 요청」, 「철회」 |
| 승인대기 | `PENDING_APPROVAL` | 불가 | 「승인」, 「반려」, 「철회」 |
| 승인됨 | `APPROVED` | 불가 | 「▶ 발송 기록」, 「철회」 |
| 발송됨 | `SENT` | 불가 | 「▶ 고객 수락 기록」, 「거절 기록」, 「철회」, 「개정 작성」 |
| 수락됨 | `ACCEPTED` | 불가(끝) | ERP 상태 확인 |
| 반려됨·거절됨·철회됨·만료됨 | `REJECTED`·`DECLINED`·`WITHDRAWN`·`EXPIRED` | 불가 | 「개정 작성」 |

**규칙과 제한**

- 모든 견적은 승인을 거칩니다. **제출한 사람은 승인·반려할 수 없습니다.**
- 승인 요청 조건: 품목 1개 이상, 유효 기한이 지나지 않음, 비활성·판매 불가 품목 없음, 저장을 마친 상태.
- 발송 기록은 영업기회가 발송 가능한 단계(기본 「제안」·「협상」)일 때만 됩니다. 「방법 메모」는 30자까지입니다.
- 유효 기한이 지난 「작성중」 견적은 「만료됨」이 되지 않습니다. 기한을 고치면 그대로 씁니다.
- 승인대기·승인됨·발송됨은 기한이 지나면 「만료됨」으로 보입니다. DB 기록은 다음 변경 명령 때 남습니다.
- 「발송됨」에서 「개정 작성」을 하면 기존 것을 철회하고 새 초안을 만듭니다.
- 고객 수락 기록: 고객 담당자는 그 고객사의 활성 담당자여야 합니다. 방법은 「이메일」·「서명문서」·「구매주문서」·「기타」(사유 필수). 실제 수락 시각은 발송 이후, 지금 이전이어야 합니다. 「증빙 참조」는 문서 번호나 URL 한 줄이며 파일은 올리지 않습니다.
- 수락하면 한 번의 처리로 견적 「수락됨」, 영업기회 「성공」, ERP 수주 요청이 함께 만들어집니다.
- 품목은 200행까지입니다. 세율은 행에서 바꿀 수 없습니다(기본 부가세 10%). 견적 전체 할인은 없고 행 할인만 있습니다. 금액 계산은 [8장](#8-공통-동작-규칙).
- 견적 품목 표 편집은 화면 폭 1100px 이상에서만 됩니다.

**권한:** `quotation.read` / `create`(작성·개정) / `submit` / `withdraw` / `approve`(승인·반려) / `send` / `accept`(수락·거절) / `quotation.evidence.read`(증빙 참조 보기).

### 6.7 활동

**목적:** 고객과 나눈 일을 기록합니다. 경로 `/activities`와 각 상세의 「활동」 탭.

- 「＋ 활동 기록」: 유형 「통화」·「이메일」·「방문」·「미팅」·「메모」, 「제목」, 「내용」, 「발생 시각」(비우면 지금).
- 고객사·담당자·Lead·영업기회 중 하나 이상에 연결해야 합니다.
- 끝난 Lead·영업기회에도 활동은 기록할 수 있습니다. 보관 고객에는 안 됩니다.
- 영업 담당자는 자기 활동과, 자기 소유 영업기회·Lead에 연결된 활동을 봅니다. 고객사를 같이 쓴다는 것만으로는 보이지 않습니다.
- 볼 권한이 없는 Lead·영업기회는 「접근 권한이 없는 거래」로 보입니다.

**권한:** `activity.read` / `create` / `update`.

### 6.8 Task

**목적:** 해야 할 일과 기한을 관리합니다. 경로 `/tasks`. 행을 누르면 오른쪽 창이 열립니다.

```mermaid
stateDiagram-v2
  [*] --> 열림
  열림 --> 완료 : 완료 처리
  열림 --> 취소 : 취소
  완료 --> [*]
  취소 --> [*]
```

코드 값은 `OPEN`, `DONE`, `CANCELLED`입니다. 「지연」은 상태가 아니라 열린 Task의 기한이 지났다는 표시입니다.

- 「＋ Task」: 「제목」, 「기한」(「날짜만」 또는 「날짜와 시각」), 담당자, 연결 대상.
- 「날짜만」이면 기업 시간대 다음 날 0시부터 지연입니다.
- 목록: 「열림」·「완료」·「취소」·「전체」, 「지연」·「오늘」·「이번 주」·「이후」. 한 주는 월요일에 시작합니다.
- 완료·취소한 Task는 다시 열 수 없습니다. 완료할 때 「후속 Task 만들기」를 체크할 수 있습니다.
- 전환·부적격 Lead와 성공·실패 영업기회에는 새 Task를 만들 수 없습니다.
- 영업 담당자는 자기에게만 배정합니다. 재배정은 영업 관리자가 합니다.

**권한:** `task.read` / `create` / `update` / `complete` / `cancel` / `change_due` / `reassign`.

### 6.9 상품·가격

**목적:** 견적에 쓰는 품목과 서비스, 기준 가격을 관리합니다. 경로 `/products`, `/products/:id`.

- 「＋ 신규 상품」: 「코드」, 「명칭」, 유형(품목 `GOODS`·서비스 `SERVICE`), 「판매 단위」, 「기준가」, 「판매 가능」.
- 처음 단위: 개(`EA`), 세트(`SET`), 박스(`BOX`), 시간(`HOUR`), 킬로그램(`KG`). 단위·세율 관리 화면은 없습니다.
- 「비활성」으로 바꾸면 새 견적 품목으로 고를 수 없고, 그 품목이 든 견적은 승인 요청을 할 수 없습니다. 다시 활성화할 수 있습니다. 삭제는 없습니다.
- 견적 행은 작성 시점의 이름·단위·가격을 복사해 둡니다. 상품을 고쳐도 기존 행은 바뀌지 않습니다.

**권한:** `catalog.read`(네 역할 모두), `catalog.manage`(기본으로 운영 관리자).

### 6.10 대시보드

**목적:** 파이프라인과 실적을 봅니다. 경로 `/dashboard`.

| 카드 | 내용 | 기간 기준 |
|---|---|---|
| 「파이프라인 현황」 | 진행 중 영업기회 건수·예상 공급가액, 단계별 | 예상 수주일 |
| 「성공·실패 요약」 | 성공·실패 건수, 성공 금액, 성공률 | 종료일 |
| 「담당자별 실적」 | 종료 시 담당자 기준 성공 건수·금액, 현재 진행 건수 | 종료일 |
| 「견적 현황」 | 견적별 최신 개정의 상태 건수 | 현재 시점(기간 필터 미적용) |

- 기간: 「월별」·「분기별」·「직접 입력」·「전체」. 기업 시간대 기준입니다.
- 성공률 = 성공 / (성공 + 실패). 분모가 0이면 「자료 없음」입니다.
- 성공 금액은 수락 견적의 공급가액입니다. ERP 주문 금액과 별개입니다.
- 재개한 실패는 빠집니다.
- 영업 담당자는 자기 것만, 영업 관리자는 기업 전체를 봅니다.

**권한:** `report.read`.

### 6.11 ERP 연동 요청

**목적:** 수락 견적의 수주 요청 전달 상태를 보고 문제를 풉니다. 경로 `/admin/integrations`.

```mermaid
stateDiagram-v2
  [*] --> 대기
  대기 --> 처리중
  처리중 --> 성공
  처리중 --> 재시도대기 : 일시 오류
  재시도대기 --> 처리중 : 시간 도달
  처리중 --> 조치필요 : 매핑 문제, 거절, 재시도 소진
  조치필요 --> 대기 : 재시도
  재시도대기 --> 대기 : 재시도
  성공 --> [*]
```

코드 값은 `PENDING`, `PROCESSING`, `SUCCEEDED`, `RETRYABLE_FAILURE`, `ACTION_REQUIRED`입니다.

| 조치 필요 사유 | 코드 | 할 일 |
|---|---|---|
| 고객 미매핑 | `UNMAPPED_CUSTOMER` | 고객 매핑 등록·정정 후 「재시도」 |
| 품목 미매핑 | `UNMAPPED_ITEM` | 품목 매핑 등록·정정 후 「재시도」 |
| 단위 불일치 | `UOM_MISMATCH` | 같은 판매 단위로 매핑 정정. 수량 환산이 필요하면 처리할 수 없음 |
| 금액 불일치 | `AMOUNT_MISMATCH` | ERP 쪽 계산을 확인한 뒤 「재시도」 |
| ERP 거절 | `REJECTED` | 거절 사유 해소 후 「재시도」 |
| 재시도 소진 | `RETRY_EXHAUSTED` | 연결 상태 확인 후 「재시도」 |

- 목록: 상태별 탭, 「연동 요청 검색」(견적번호·고객·외부 참조). 줄을 누르면 상세 창에 매핑, 「시도 이력」, 「재시도」가 있습니다.
- 「재시도」에는 사유를 적습니다. 화면은 자동으로 새로 고쳐지지 않으니 다시 열어 확인합니다.
- 연동이 실패해도 견적 「수락됨」과 영업기회 「성공」은 그대로입니다.
- 견적·영업기회 화면에도 ERP 상태가 보입니다. 대기 중에는 자동으로 갱신하다가 10분이 지나면 멈춥니다.

**권한:** `integration.read` / `integration.retry` / `integration.mapping.manage`. 기본으로 연동 운영자만 가집니다.

### 6.12 ERP 매핑 점검

**목적:** CRM의 고객·품목이 ERP의 어떤 ID인지 미리 확인하고 등록합니다. 경로 `/admin/erp-mapping`.

- 대상 「품목」(처음 값)·「고객」, 검색, 「전체」·「미매핑」·「정상」.
- 줄의 번호나 이름을 누르면 등록·정정 창이 열립니다. 권한이 없으면 조회만 됩니다.
- 한 번 등록한 매핑은 이후 요청에도 적용됩니다. **해제 기능은 없고 정정만 됩니다.**

### 6.13 사용자

**목적:** 로그인할 사람을 관리합니다. 경로 `/admin/users`.

- 「＋ 사용자 등록」, 「이름 수정」, 「역할 변경」, 「비활성」·다시 활성화, 「로그인 잠금 해제」.
- 상태는 활성(`ACTIVE`)·비활성(`INACTIVE`)입니다. 삭제는 없습니다.
- 역할을 바꾸면 그 사용자의 세션이 모두 끝납니다.
- 자기 자신의 역할은 바꿀 수 없고 자기를 비활성화할 수 없습니다. 마지막 운영 관리자는 없앨 수 없습니다.
- 열린 거래를 가진 사용자를 비활성화하면 「열린 소유 레코드가 있습니다.」 창이 뜹니다. 「이관받을 사용자」를 고르고 「이관하고 비활성화」합니다. 한 번에 옮길 수 있는 것은 500건까지입니다(견적 제외. 견적은 영업기회를 따라갑니다).
- 비활성화 뒤에 재개된 레코드는 따로 이관해야 합니다.
- 역할 변경 후 담당자가 자기 거래를 못 보게 되면 저장 직후에만 건수 경고가 보입니다.
- 이메일 등록 거절이 1시간에 10건이 되면 잠시 등록이 제한됩니다.

**권한:** `admin.user.manage`.

### 6.14 역할·권한

**목적:** 역할별로 할 수 있는 일을 정합니다. 경로 `/admin/roles`. 규칙은 [7장](#7-역할과-권한).

- 「이 역할 복사」로 새 역할을 만듭니다. 「이름 변경」, 「권한 저장」, 「되돌리기」, 「비활성화」, 「기본값 복원」.

**권한:** `admin.role.manage`.

### 6.15 기업 설정

경로 `/admin/company`. 「기업명」, 「시간대」, 「기준 통화」, 「로캘」을 고치고 「변경사항 저장」.

- 기한과 날짜는 이 시간대로 계산합니다. 처음 값은 `Asia/Seoul`, `KRW`, `ko-KR`입니다.
- 금액 데이터가 있으면 기준 통화를 바꿀 수 없습니다.
- 기업을 새로 추가하는 화면은 없습니다. 시드 명령으로 만듭니다.

**권한:** `admin.company.manage`.

### 6.16 공통 코드

경로 `/admin/codes`. 선택 목록의 값을 관리합니다.

| 코드 그룹 | 쓰이는 곳 | 종류 |
|---|---|---|
| 「손실 사유」 | 영업기회 실패 | 시스템 |
| 「부적격 사유」 | Lead 부적격 | 시스템 |
| 「리드 출처」 | Lead 등록 | 일반 |
| 「고객 분류」 | 고객사 | 일반 |

- 「＋ 코드 추가」, 「편집」, 「사용 안 함으로 바꾸기」, 「삭제」.
- 시스템 코드 값은 코드와 「메모 필수」를 바꿀 수 없고 삭제할 수 없습니다. 표시명·순서·사용 여부는 바꿀 수 있습니다.
- 사용 중인 코드는 삭제할 수 없습니다.

**권한:** `admin.code.manage`.

### 6.17 파이프라인 단계

경로 `/admin/pipeline`. 영업기회의 단계를 관리합니다.

- 「＋ 단계 추가」(진행 단계 맨 뒤에 붙음), 「편집」(표시명, 「이 단계에서 견적 발송 가능」), 순서 바꾸기(끌기 또는 「⋯」, 바로 저장), 「비활성화」.
- 진행 중인 영업기회가 있는 단계는 비활성화할 수 없습니다.
- 「성공」·「실패」 단계는 표시명만 바꿉니다. 단계 삭제는 없습니다.

**권한:** `admin.pipeline.manage`. 다른 화면에서 단계 목록을 읽는 것은 로그인만 하면 됩니다.

### 6.18 감사 기록

경로 `/admin/audit-log`(화면 이름 「Audit Log」). 누가 언제 무엇을 바꿨는지 봅니다.

- 「시작일」·「종료일」·「행위자」·「대상 종류」로 좁힙니다.
- 열: 「시각」, 「대상」, 「변경 요약」, 「사유」, 「요청 참조」 등. 일부 값은 시스템 값(`DRAFT` 등) 그대로 보입니다.
- 조회만 됩니다. 고치거나 지울 수 없습니다.
- 로그인 실패·잠금 같은 **보안 기록**은 이 화면에 없습니다. DB의 `security_event` 테이블에 있고 조회 화면은 없습니다.

**권한:** `audit.read`.

### 6.19 개인 설정

경로 `/settings`(「환경설정」). 「화면 테마」만 있습니다. 「시스템 설정 따름」·「라이트」·「다크」. 그 브라우저에만 저장됩니다.

자기 비밀번호를 스스로 바꾸는 메뉴는 이 화면에 없습니다. 비밀번호 변경 화면(`/password-change`)은 변경이 필요한 계정의 로그인 때 열립니다.

---

## 7. 역할과 권한

### 7.1 용어

- **권한**: `account.read`처럼 「대상.행위」 하나입니다.
- **범위**: 「본인」(`OWN`, 내가 소유·담당한 것) 또는 「기업 전체」(`COMPANY`). 팀 범위는 아직 없습니다.
- **요약**: 코드·이름·연락처 같은 제한된 항목만 보입니다.

권한이 없으면 403, 범위 밖이거나 없는 대상이면 404입니다. 메뉴는 권한에 따라 보입니다. 권한은 요청마다 DB에서 다시 읽습니다.

### 7.2 기본 역할 4종

표의 기호: **본** 본인, **전** 기업 전체, **요** 기업 전체 요약, **본+요** 본인 것은 전체·남의 것은 요약, **—** 없음. 정본은 `backend/src/chz_crm/modules/iam/domain/rbac.py`입니다.

| 권한 | 뜻 | 영업 담당자 | 영업 관리자 | 운영 관리자 | 연동 운영자 |
|---|---|:-:|:-:|:-:|:-:|
| `account.read` | 고객 조회·검색 | 본+요 | 전 | 전 | 요 |
| `account.create` | 고객 생성 | 본 | 전 | 전 | — |
| `account.update` | 고객 수정 | 본 | 전 | 전 | — |
| `account.archive` | 고객 보관 | 본 | 전 | 전 | — |
| `account.reactivate` | 보관 고객 재활성화 | — | — | 전 | — |
| `account.transfer` | 고객 소유자 이관 | — | 전 | — | — |
| `contact.read` | 담당자 조회 | 본+요 | 전 | 전 | 요 |
| `contact.create` | 담당자 생성 | 본 | 전 | 전 | — |
| `contact.update` | 담당자 수정 | 본 | 전 | 전 | — |
| `contact.transfer` | 담당자 소유자 이관 | — | 전 | — | — |
| `contact.deactivate` | 담당자 비활성화 | 본 | 전 | — | — |
| `contact.reactivate` | 담당자 재활성화 | — | 전 | — | — |
| `lead.read` | Lead 조회 | 본 | 전 | — | — |
| `lead.create` | Lead 생성 | 본 | 전 | — | — |
| `lead.update` | Lead 수정 | 본 | 전 | — | — |
| `lead.transition` | 접촉 시작·적격·부적격 | 본 | 전 | — | — |
| `lead.reopen` | 부적격 Lead 재개 | — | 전 | — | — |
| `lead.convert` | Lead 전환 | 본 | 전 | — | — |
| `lead.transfer` | Lead 이관 | — | 전 | — | — |
| `opportunity.read` | 영업기회 조회 | 본 | 전 | — | — |
| `opportunity.create` | 영업기회 생성 | 본 | 전 | — | — |
| `opportunity.update` | 영업기회 수정 | 본 | 전 | — | — |
| `opportunity.change_stage` | 진행 단계 이동 | 본 | 전 | — | — |
| `opportunity.lose` | 실패 처리 | 본 | 전 | — | — |
| `opportunity.reopen` | 실패 건 재개 | — | 전 | — | — |
| `opportunity.transfer` | 영업기회 이관 | — | 전 | — | — |
| `activity.read` | 활동 조회 | 본 | 전 | — | — |
| `activity.create` | 활동 기록 | 본 | 전 | — | — |
| `activity.update` | 활동 수정 | 본 | 전 | — | — |
| `task.read` | Task 조회 | 본 | 전 | — | — |
| `task.create` | Task 생성 | 본 | 전 | — | — |
| `task.update` | Task 제목·설명 수정 | 본 | 전 | — | — |
| `task.complete` | Task 완료 | 본 | 전 | — | — |
| `task.cancel` | Task 취소 | 본 | 전 | — | — |
| `task.change_due` | Task 기한 변경 | 본 | 전 | — | — |
| `task.reassign` | Task 재배정 | — | 전 | — | — |
| `quotation.read` | 견적 조회 | 본 | 전 | — | — |
| `quotation.create` | 견적 작성·개정 | 본 | 전 | — | — |
| `quotation.submit` | 승인 요청 | 본 | 전 | — | — |
| `quotation.withdraw` | 견적 철회 | 본 | 전 | — | — |
| `quotation.approve` | 승인·반려 | — | 전 | — | — |
| `quotation.send` | 발송 기록 | 본 | 전 | — | — |
| `quotation.accept` | 수락·거절 기록 | 본 | 전 | — | — |
| `quotation.evidence.read` | 수락 증빙 참조 조회 | 본 | 전 | — | — |
| `catalog.read` | 상품 조회 | 전 | 전 | 전 | 전 |
| `catalog.manage` | 상품 생성·수정·활성 전환 | — | — | 전 | — |
| `report.read` | 대시보드 | 본 | 전 | — | — |
| `integration.read` | 연동 요청 조회 | — | — | — | 전 |
| `integration.retry` | 연동 재시도 | — | — | — | 전 |
| `integration.mapping.manage` | ERP 매핑 등록·정정 | — | — | — | 전 |
| `audit.read` | 감사 기록 조회 | — | — | 전 | — |
| `admin.user.manage` | 사용자 관리 | — | — | 전 | — |
| `admin.role.manage` | 역할·권한 관리 | — | — | 전 | — |
| `admin.company.manage` | 기업 설정 | — | — | 전 | — |
| `admin.code.manage` | 공통 코드 관리 | — | — | 전 | — |
| `admin.pipeline.manage` | 파이프라인 단계 관리 | — | — | 전 | — |

**운영 관리자는 영업 기록(Lead·영업기회·견적·활동·Task·대시보드)을 볼 수 없습니다.** 필요하면 그 사람에게 영업 역할을 함께 줍니다. 한 사람이 여러 역할을 가질 수 있습니다.

### 7.3 역할 복사·수정 규칙

- 새 역할은 **복사로만** 만듭니다. 운영 관리자 역할은 복사할 수 없습니다. 사용자 배정은 복사되지 않습니다.
- 운영 관리자 역할은 이름도 권한도 바꿀 수 없습니다. 기본 역할 4종은 이름을 바꿀 수 없고 비활성화할 수 없습니다.
- 자신에게 배정된 역할은 바꿀 수 없습니다. 다른 관리자에게 부탁합니다.
- `admin.*`와 `audit.read`는 다른 역할에 줄 수 없습니다.
- 고객·담당자 조회(`account.read`, `contact.read`)는 바꿀 수 없습니다.
- `catalog.*`, `integration.*`는 「기업 전체」만 됩니다.
- 행위 권한의 범위는 같은 대상의 조회 범위를 넘을 수 없습니다. 조회를 빼면 묶인 권한도 함께 빠집니다.
- `report.read`는 `opportunity.read`와 같은 범위여야 합니다.
- `task.read`·`activity.read`는 `lead.read`와 `opportunity.read`가 모두 있어야 줄 수 있습니다. `quotation.read`는 `opportunity.read`가, `quotation.evidence.read`는 `opportunity.read`와 `quotation.read`가 필요합니다.
- 역할은 삭제할 수 없습니다. 새 역할만 비활성화하며, 배정된 사용자가 있으면 안 됩니다.
- 「기본값 복원」은 기본 역할의 권한을 처음 상태로 되돌립니다(운영 관리자 제외).
- 바꾼 권한은 그 역할 사용자의 다음 요청부터 적용됩니다. 화면 메뉴는 새로 고침이나 다시 로그인 뒤에 맞춰집니다.

---

## 8. 공통 동작 규칙

### 8.1 동시에 고칠 때 (version, 412)

- 고칠 수 있는 대상에는 `version` 번호가 있습니다.
- API는 `If-Match` 헤더로 「내가 본 번호」를 받습니다. 그 사이 남이 저장했으면 **412**로 거절합니다. `If-Match`가 없으면 428입니다.
- 화면은 「다른 사용자가 먼저 수정했습니다.」와 「최신 내용 불러오기」를 보여 줍니다. 입력은 지우지 않습니다.
- 불러오면 내가 안 고친 칸은 최신 값이 되고, 고친 칸은 내 입력이 남습니다. 같은 칸을 둘 다 고쳤으면 저장할 때 내 값이 됩니다.
- 예외: 고객사 주소와 사용자 역할 **목록**은 통째로 한 칸이라 나중 저장이 덮습니다.

### 8.2 중복 요청

같은 요청을 두 번 보내도 한 번만 처리되게 `Idempotency-Key` 헤더를 씁니다. 전환·수락·재시도는 필수입니다. 기록은 24시간 보관합니다.

### 8.3 저장하지 않은 입력

- 입력이 있는데 로그아웃하거나 다른 화면으로 가면 확인 창이 뜹니다. 「계속 입력」 또는 「나가기」.
- 수정 중 대상이 없어지거나 볼 권한이 없어지면 창이 닫히고 저장되지 않았다고 알려 줍니다.
- 다른 탭에서 **다른 사용자**가 로그인하면 이 탭은 묻지 않고 입력을 버리고 다시 엽니다.
- 외부 사이트에 갔다 뒤로 오면 새로 읽으므로 입력이 사라집니다.

### 8.4 만료

[4.5](#45-세션-만료)를 봅니다. 견적 만료는 [6.6](#66-견적)을 봅니다.

### 8.5 감사 기록과 보안 기록

- 업무 변경은 같은 DB 처리 안에서 감사 기록(`audit_log`)에 남습니다. 바뀐 항목의 전·후 값만 남기고 비밀번호·토큰은 남기지 않습니다.
- 기록은 추가만 됩니다. api와 worker의 DB 계정에는 수정·삭제 권한이 없습니다.
- 로그인·로그아웃·잠금·권한 거부 등은 `security_event`에 남습니다.

### 8.6 회사별 데이터 분리 (RLS)

- 모든 업무 테이블에 `company_id`(기업 구분)가 있습니다.
- PostgreSQL의 RLS(행 수준 보안: DB가 스스로 다른 기업의 행을 가림)를 켰습니다. 코드가 조건을 빠뜨려도 다른 기업 자료가 나오지 않게 하는 두 번째 방어입니다.
- DB 계정은 셋입니다. `crm_owner`(테이블 소유·마이그레이션), `crm_app`(api), `crm_worker`(worker). 셋 다 RLS를 건너뛸 수 없습니다.
- 사용자·소속·세션 테이블은 RLS 대상이 아니고 정해진 코드만 접근합니다.

### 8.7 금액 계산

```
행 공급가액 = 반올림(수량 × 단가 × (1 − 할인율/100))
행 세액     = 반올림(행 공급가액 × 세율/100)
공급가액 = 행 공급가액의 합,  세액 = 행 세액의 합,  합계 = 공급가액 + 세액
```

- 반올림은 0.5 올림(HALF_UP)이고 통화의 소수 자리까지입니다(KRW 0자리, USD 2자리).
- 수량·단가는 소수 4자리, 할인·세율은 2자리까지입니다.
- 한도: 수량 999,999.9999, 단가 999,999,999.9999, 행과 문서 금액 999,999,999,999.
- **계산은 서버만 합니다.** 화면은 미리보기 API(`POST /api/v1/quotations/calculate`)의 값을 보여 줍니다.
- 코드에서 소수는 `Decimal`만 씁니다. `float`는 검사 도구가 막습니다. API는 금액을 문자열로 주고받습니다.

---

## 9. 코드 구조

### 9.1 폴더

| 경로 | 내용 |
|---|---|
| `backend/` | api·worker(Python). `src/chz_crm/`, `migrations/`, `tests/`, `openapi/openapi.json`, `scripts/` |
| `frontend/` | 화면(React). `src/`, `tests/`, `scripts/`, `docs/` |
| `docs/` | 요구사항·설계·UX·QA·매뉴얼 |
| `mockups/` | 정적 화면 시안. 화면 점검의 비교 기준 |
| `scripts/` | `ci.sh`(전체 검증), `compose-smoke.sh`, `dev-seed.sh`, 매뉴얼용 스크립트 |
| `compose.yaml`, `.env.example`, `start-dev.bat`, `stop-dev.bat` | 개발 환경 |
| `AGENTS.md`, `CLAUDE.md` | AI 에이전트 작업 규칙(사람이 읽어도 됩니다) |

### 9.2 백엔드

`backend/src/chz_crm/`:

| 경로 | 내용 |
|---|---|
| `main.py` | api 시작점. 라우트 등록 |
| `worker/` | worker 시작점, 리더 잠금, 전달 루프 |
| `composition.py` | 모듈 사이 연결(훅) 등록 |
| `shared/` | 공통 기반: 설정, DB, 트랜잭션, 잠금, 오류, 버전 검사, 중복 방지, 감사 헬퍼 |
| `provisioning.py`, `reset_password.py` | 시드·비밀번호 재설정 명령 |
| `devtools/` | 코드 검사 도구 |
| `modules/<이름>/` | 업무 모듈 |

| 모듈 | 책임 | 의존해도 되는 모듈 |
|---|---|---|
| `iam` | 기업, 사용자, 역할, 로그인, 공통 코드, 채번 | 없음 |
| `customer` | 고객사, 담당자 | iam |
| `catalog` | 상품, 단위, 가격 | iam |
| `sales` | Lead, 영업기회, 파이프라인 | customer, iam |
| `activity` | 활동, Task | customer, sales, iam |
| `quotation` | 견적, 금액, 승인, 수락 | sales, customer, catalog, iam |
| `reporting` | 대시보드·홈 집계(읽기) | customer, sales, activity, quotation, iam, catalog |
| `integration` | ERP 요청, 매핑, 어댑터 | customer, quotation, catalog, sales, iam |
| `audit` | 감사·보안 기록 | iam |

**의존 규칙** (`backend/.importlinter`가 자동 검사)

1. 다른 모듈은 `<모듈>.public`만 import합니다.
2. 표의 방향으로만 의존합니다. 위쪽 모듈이 아래쪽에 확인할 일이 있으면 훅(위쪽이 인터페이스를 선언하고 아래쪽이 구현해 `composition.py`에 등록)을 씁니다.
3. 모듈 안은 `api → application → infrastructure → domain` 방향입니다. `api`는 `infrastructure`를 직접 쓰지 않고, `domain`은 HTTP를 모릅니다.

그 밖에 검사가 막는 것: DB의 `now()` 사용(시각은 앱의 Clock), 헬퍼 밖의 직접 SQL, `float`, 권한 선언이 없는 라우트(api가 시작하지 않음).

### 9.3 화면

`frontend/src/`:

| 경로 | 내용 |
|---|---|
| `main.tsx`, `app/` | 시작점. `screens.ts`(경로·제목·권한의 단일 원천), `routes.tsx`, `menu.ts` |
| `shell/` | 왼쪽 메뉴, 위쪽 줄, 레코드 머리 |
| `auth/` | 로그인, 세션 만료, 권한 판정 |
| `api/` | API 호출 공통, 오류 문구. `generated/`는 자동 생성(손으로 고치지 않음) |
| `list/`, `forms/`, `detail/`, `ui/`, `lookups/` | 목록·입력·상세·공통 부품 |
| `home/`, `lead/`, `opportunity/`, `customer/`, `activity/`, `task/`, `catalog/`, `quotation/`, `quotation-flow/`, `quotation-accept/`, `dashboard/`, `integration/`, `admin/` | 업무 화면 |
| `styles/`, `theme/` | 색과 테마 |
| `dev/`, `check/` | 개발 전용 예시 화면(운영 빌드에서 빠짐) |

- 색은 정해진 변수만 씁니다. `vendor/web-design-pallet/pallet.css`는 고치지 않습니다. 린트가 색 값을 막습니다.
- `VITE_CRM_FAKE_AUTH=1 npm run dev`는 백엔드 없이 예시 화면을 여는 개발 전용 방식입니다. 실제 점검에는 쓰지 않습니다.

### 9.4 API 문서와 타입 생성

- 계약 파일: `backend/openapi/openapi.json`. 검사(`openapi`)가 코드와 다르면 실패시킵니다.
- 개발 환경에서는 `http://127.0.0.1:8000/docs`에서 봅니다. 경로는 모두 `/api/v1/...`입니다.
- 화면 타입은 `frontend`에서 `npm run gen:api`로 만듭니다. `npm run check:api`는 차이를 검사합니다.
- **API를 바꾸면 같은 브랜치에서 `openapi.json`과 생성 타입을 함께 갱신합니다.**
- 기준 파일을 다시 만드는 방법은 `backend/src/chz_crm/devtools/openapi_check.py`를 봅니다.

### 9.5 DB 마이그레이션 추가

1. `backend/migrations/versions/`에 새 파일을 만듭니다. 이름은 `YYYYMMDD_NNNN_설명.py`, 지금 마지막 번호는 `0025`입니다.
2. `revision`에 다음 번호, `down_revision`에 직전 번호를 적습니다. 모양은 `migrations/script.py.mako`입니다.
3. 테이블을 만들면 `upgrade()` 첫 줄에서 `run_as_owner()`를 부릅니다.
4. 기업 테이블이면 `company_id`, 복합 외래 키, RLS 정책을 기존 마이그레이션과 같은 방식으로 넣습니다.
5. **되돌리기(downgrade)는 없습니다.** 잘못됐으면 새 마이그레이션을 만듭니다.
6. 모델(`infrastructure/models.py`)과 일치해야 합니다. `bash scripts/ci.sh migrations`로 확인합니다.
7. 이미 적용한 파일은 고치지 않습니다.

개발 DB에는 `docker compose up -d --build`가 자동으로 적용합니다.

### 9.6 기능을 하나 고칠 때의 순서

1. `git switch develop && git pull` 후 `task/<ID>-<이름>` 브랜치를 만듭니다.
2. 규칙을 확인합니다. 해당 모듈의 `domain/`, 그리고 [요구사항](requirements/functional-requirements.md), [API 규약](architecture/api-conventions.md).
3. 데이터가 바뀌면 마이그레이션과 모델을 고칩니다.
4. `domain` → `application` → `api` 순으로 고치고 `backend/tests/`에 시험을 더합니다.
5. 새 라우트는 권한 선언과 `tests/rbac/endpoints.py` 등록이 필요합니다. 새 상태 전이·행위는 감사 행위 선언과 `tests/f06/audit_coverage.py` 등록이 필요합니다. 새 권한은 `rbac.py`의 표와 이름표, 화면의 권한 표기, API 규약 §3.2를 함께 고칩니다.
6. OpenAPI와 생성 타입을 갱신합니다.
7. 화면을 고치고 `frontend/tests/`에 시험을 더합니다. 새 오류 코드는 API 규약 §6과 `frontend/src/api/errorCatalog.ts`를 맞춥니다.
8. 반복 중에는 관련 단계만 돌리고, 병합 요청 직전에 `ci.sh` 전체를 한 번 돌립니다.
9. 화면이 바뀌었으면 [사용자 매뉴얼](manual/README.md)을 갱신합니다.

---

## 10. 시험과 검증

### 10.1 전체 검증

원격 CI(자동 검증 서버)는 없습니다. **`scripts/ci.sh` 한 명령이 그 역할**을 합니다. WSL의 bash에서 돌립니다.

```sh
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock   # 필요한 PC만
CRM_CI_PROJECT=<고유 이름> bash scripts/ci.sh
```

- 종료 코드 0이면 통과, 1이면 실패입니다. 한 단계가 실패해도 나머지를 끝까지 돕니다.
- `CRM_CI_PROJECT`는 소문자·숫자·`-`·`_`만 씁니다. `chz-crm`은 거부합니다(개발 데이터 보호).
- 끝나면 자기 프로젝트의 컨테이너와 볼륨을 지웁니다. `CRM_KEEP=1`이면 남깁니다.
- `.env`가 없으면 `.env.example`을 씁니다.
- 디스크와 메모리를 많이 씁니다. 다른 작업이 같이 돌면 더 느립니다.

### 10.2 부분 실행

| 명령 | 하는 일 |
|---|---|
| `bash scripts/ci.sh ruff mypy pytest` | 백엔드 일부. 단계: `ruff` `ruff-format` `mypy` `import-linter` `business-time` `raw-sql` `float` `openapi` `migrations` `pytest` |
| `bash scripts/ci.sh frontend` | 화면: lint, typecheck, test, check:api, check:contrast, build, 화면 점검 |
| `bash scripts/ci.sh screen` | 화면 점검(Playwright)만 |
| `bash scripts/ci.sh live` | 실제 서버를 띄워 화면 코드와 대조(최소 274건 통과, 건너뜀 0) |
| `bash scripts/compose-smoke.sh` | 빈 상태에서 기동만 확인 |

`CRM_CI_PROJECT`를 함께 주는 것을 권합니다. `CRM_CI_SKIP_SCREEN_CHECKS=1`은 화면 점검을 건너뜁니다. Node만 있으면 `frontend`에서 `npm test`, `npm run lint`, `npm run typecheck`를 바로 돌릴 수 있습니다.

### 10.3 걸리는 시간

마지막 전체 실행은 약 **61분**이었습니다. PC 사양과 부하에 따라 다릅니다.

### 10.4 브랜치와 병합

```
task/<ID>-<이름> 또는 docs/<주제>   (develop에서 만듦)
        │ 검토 후 병합
        ▼
     develop
        │ 소유자(오너) 승인 후 병합
        ▼
      main
```

`main`과 `develop`에 직접 커밋하지 않습니다. 설계와 다르게 만든 것은 커밋 메시지에 「설계 이탈」로 적습니다.

### 10.5 마지막 검증 결과

`ci.sh` 전체는 커밋 `1245f9a`에서 2026-12-29에 돌렸습니다. 제품 코드 기준 `90c401d6`와 비교하면 `backend/src`, `frontend/src`, `compose.yaml`은 같고 `scripts/`는 매뉴얼 생성 스크립트 하나만 다릅니다.

| 항목 | 결과 |
|---|---|
| 종료 코드 | 0 (약 61분) |
| 백엔드 pytest | 6,327 통과, 0 실패, 2,035 건너뜀 |
| 화면 단위 시험 | 3,075 통과, 0 실패, 282 건너뜀 |
| 화면 점검 | 19종 통과 |
| 실서버 대조 | 274 통과, 0 실패, 0 건너뜀 |

위 수치는 README에 기록된 값이며, 실행 로그는 저장소에 없습니다. 이 문서를 쓰면서 다시 돌리지 않았습니다.

QA 판정은 단계별로 CONDITIONAL PASS(조건부 통과)입니다. 보고서는 [docs/qa/reports](qa/reports/)에 있습니다.

---

## 11. ERP 연동

### 11.1 지금 상태

**실제 ERP는 연결되어 있지 않습니다.** `worker`가 프로그램 안의 모의 ERP에 전달합니다. 모의 주문은 DB에 저장되고 화면에 「모의 주문」으로 표시됩니다. `CRM_ERP_ADAPTER=http`는 **구현되어 있지 않습니다.**

판매주문의 주인은 ERP입니다. CRM은 「수주 요청」만 보냅니다.

### 11.2 요청 흐름

1. 고객 수락 기록과 **같은 DB 처리**에서 수주 요청 한 건이 만들어집니다. 그 시점의 금액·품목을 그대로 담습니다.
2. worker가 요청을 가져갑니다(「처리중」).
3. 다시 보내기 전에는 먼저 ERP에 같은 키의 주문이 있는지 조회합니다. 중복 주문을 막습니다.
4. 결과에 따라 「성공」, 「재시도 대기」, 「조치 필요」가 됩니다.
5. 자동 재시도는 최초 실패 뒤 3회입니다. 간격은 60초, 300초, 900초에 0~30초를 더합니다.
6. 「처리중」이 300초를 넘으면 worker가 회수해 실패 1회로 셉니다.

고객 정보 변경과 견적 수락 알림은 별도 알림 이벤트로 보냅니다. 여기서 전달에 실패해 멈춘 이벤트를 다시 처리하는 API는 없습니다.

### 11.3 모의 ERP의 매핑 ID 형식

모의 ERP 전용 규칙입니다. 실제 ERP의 형식이 아닙니다.

| 대상 | 형식 | 예 |
|---|---|---|
| 고객 | `ERP-C-` + 숫자 4~8자리 | `ERP-C-0001` |
| 품목 | `ERP-I-<판매 단위>-` + 숫자 4~8자리 | `ERP-I-EA-0001` |

- 형식이 틀리거나 매핑이 없으면 「미매핑」, 품목 ID의 단위와 견적 단위(또는 적어 넣은 동등 단위)가 다르면 「단위 불일치」입니다.
- 성공하면 `SO-MOCK-000001` 같은 주문 번호가 생깁니다.

### 11.4 실패 상황 흉내 내기

`CRM_ERP_MOCK_SCENARIO` 값: `ACCEPT`(기본), `ACCEPT_THEN_LOSE_RESPONSE`, `FAIL_N_TIMES:<n>`(4 이상이면 재시도 소진), `UNMAPPED_ITEM`, `UOM_MISMATCH`, `AMOUNT_MISMATCH`, `REJECT`, `CRASH_DURING_PROCESSING`. worker 컨테이너에 넘겨야 적용됩니다([3.3의 주의](#주의-env에-적어도-적용되지-않는-값)).

### 11.5 실제 ERP로 바꿀 때 할 일

1. ERP 담당자와 [ERP 연동 계약](architecture/integration-contract.md)을 확정합니다. 주문 ID, 고객·품목 ID, 오류 종류, 인증 방식.
2. `backend/src/chz_crm/modules/integration/domain/erp.py`의 `ErpPort`(`deliver`, `lookup`, `deliver_event`)를 구현하는 HTTP 어댑터를 만듭니다.
3. worker가 `http`를 고를 수 있게 연결하고, `compose.yaml`(또는 배포 설정)에 어댑터 설정과 접속 정보를 넘깁니다. 비밀 값은 환경 변수로만 받습니다.
4. `CRM_ENV=prod`에서 api와 worker가 같은 조건으로 시작을 거부하게 맞춥니다. 지금은 `http`면 api만 뜨고 worker가 실패합니다.
5. 매핑 ID 검사와 화면의 「모의 주문」 표시를 확인합니다.
6. 응답 유실, 중복 전달, 재시도, 금액 불일치를 시험 환경에서 확인합니다.

---

## 12. 문제 해결

### 12.1 증상별

| 증상 | 원인 | 조치 |
|---|---|---|
| 로그인해도 바로 로그인 화면으로 돌아옴 | `127.0.0.1`이나 PC 이름으로 열었음. 세션 쿠키가 `Secure`라 저장 안 됨 | `http://localhost:5173`으로 엽니다 |
| 로그인이 403 | 화면 주소와 api가 보는 주소가 다름 | 개발 서버를 거쳐 엽니다. 다른 주소로 열어야 하면 `CRM_AUTH_ALLOWED_ORIGINS`를 설정합니다 |
| 「서버에 연결하지 못했습니다」 | 백엔드가 꺼졌거나 화면 서버가 다른 포트를 봄 | `curl http://127.0.0.1:8000/api/v1/health`, `CRM_DEV_API` 확인 |
| 「Docker 엔진에 닿지 않습니다」 | Docker Desktop 꺼짐 또는 소켓 경로 문제 | Docker Desktop 실행, `wsl -l -v`에서 `docker-desktop`이 Running인지, `wsl -u root -- ls /mnt/wsl/docker-desktop/shared-sockets/guest-services` |
| `POSTGRES_DB must be set in .env` 같은 메시지 | `.env` 없음 또는 값 누락 | `.env.example`을 복사해 채웁니다 |
| api가 계속 재시작하거나 안 뜸 | 로그인 제한 키가 없거나 32자 미만, DB 비밀번호 불일치 | `docker compose logs --tail 80 api migrate` |
| 비밀번호를 바꿨는데 DB 접속 실패 | DB의 최고 관리자 비밀번호는 볼륨을 처음 만들 때만 정해집니다 | 원래 값으로 되돌립니다. 데이터가 필요 없으면 ⚠ [초기화](#53-초기화) |
| 시작 때 「CRM_LOGIN_MAX_FAILURES … 없앴다」 오류 | 옛 잠금 변수를 컨테이너에 직접 넘김(`CRM_LOGIN_LOCK_SECONDS`도 같음) | 그 값을 지우고 `CRM_LOGIN_LOCK_STEPS`를 씁니다 |
| `port is already allocated` 또는 화면 포트 사용 중 | 다른 프로그램이나 다른 프로젝트가 포트를 씀 | [포트 바꾸기](#36-포트-바꾸기). 남의 프로세스는 함부로 끄지 않습니다 |
| `start-dev.bat`에서 `.env` 포트가 무시됨 | 배치 파일이 기본값으로 덮음 | cmd에서 `set CRM_API_HOST_PORT=…` 후 실행 |
| `.env`에 적은 설정이 안 먹음 | 컨테이너에 전달되지 않는 변수 | [3.3의 주의](#주의-env에-적어도-적용되지-않는-값) |
| 다른 프로젝트 이름으로 빌드한 뒤 동작이 달라짐 | 이미지 태그 `chz-crm-backend:dev` 공유 | 원래 저장소에서 `docker compose up -d --build` |
| `dev-users`가 종료 코드 2 | 비밀번호 누락·짧음 또는 `CRM_ENV=prod` | 12자 이상 지정, 환경 확인 |
| `--init`에서 시드 실패(2) | 시드 비밀번호가 `.env`·환경 변수에 없음 | 두 변수를 넣습니다 |
| 「메뉴가 안 보임」, 403 | 역할에 권한 없음 | [7장](#7-역할과-권한) 확인 후 역할 조정 |
| 개발 화면에서 메뉴는 보이는데 목록이 403 | 가짜 사용자 전환을 실제 세션 위에서 쓴 경우(옛 빌드) | 로그아웃 후 해당 계정으로 다시 로그인합니다. 보안 기록의 로그인 계정을 먼저 확인합니다 |
| 운영 모드에서 api·worker가 시작 안 함 | `CRM_ENV=prod` + 모의 ERP | 의도된 동작입니다. 실제 어댑터가 필요합니다 |
| ERP 상태가 계속 「대기」 | worker가 꺼짐 | `docker compose ps -a`, `docker compose logs worker` |

### 12.2 로그 보는 법

```sh
docker compose ps -a
docker compose logs --tail 100 api
docker compose logs -f worker
docker compose logs migrate
```

- 로그는 JSON 한 줄씩이며 `traceId`(요청 식별자)가 있습니다.
- 화면 오류의 「요청 참조」를 로그의 `traceId`에서 찾습니다.
- 화면 서버의 오류는 「CHZ CRM frontend」 창에 나옵니다.
- `security_event.write_failing`(`CRITICAL`)이 보이면 보안 기록이 연속으로 실패하는 것입니다.
- 다른 이름으로 띄웠으면 `docker compose -p <이름> …`을 씁니다.

---

## 13. 알려진 한계와 남은 일

### 13.1 알려진 한계

- 실제 ERP 연동과 운영 배포가 없습니다. 지금은 `CRM_ENV=prod`로 시작할 수 없습니다.
- 「통합 검색」과 알림 버튼은 동작하지 않습니다.
- 백업·복원 스크립트와 자동화가 없습니다. 손으로 하는 명령은 [5장](#5-데이터-관리)에 있습니다.
- 운영용 화면 배포 구성(웹 서버, HTTPS, 컨테이너)이 없습니다.
- `.env`의 선택 설정 대부분이 컨테이너에 전달되지 않습니다.
- 로그인 IP 제한과 사용자 등록 거절 제한은 api 메모리에 있습니다.
- 사용자 역할·고객사 주소는 동시에 고치면 나중 목록이 덮습니다.
- 관리자 화면에서 비밀번호를 재설정할 수 없습니다.
- ERP 매핑 해제, 역할 삭제, 단계 삭제가 없습니다.
- 보관 고객 재활성화 때 소유자를 다시 정할 수 없습니다.
- 다른 기업에서 쓰는 이메일인지 짐작할 여지가 있습니다.
- 성능: 목록·집계 p95 2초 목표로 MVP(첫 완성판) 때 측정했고, 동시 25명에서 여유가 작았습니다. api가 프로세스 하나이기 때문입니다. 이후 다시 재지 않았습니다([성능 보고서](qa/reports/perf-p4.md)).

### 13.2 확인하지 못한 것

- PC 절전 복귀·시계 변경 뒤의 세션 만료
- Firefox 전체, 마지막 코드의 WebKit(Safari 계열)
- 감사 기록 1년 보관
- 백업 파일을 다른 PC로 옮겨 복원하기(같은 PC의 새 볼륨에서만 확인)
- 이 문서를 쓰면서 `ci.sh`는 돌리지 않았습니다. `start-dev.bat --init`·`stop-dev.bat`과 비밀번호 재설정 명령은 같은 날 QA가 새로 받은 폴더에서 따로 확인했습니다

### 13.3 남은 일 (백로그)

전체 목록은 [docs/project/backlog.md](project/backlog.md)입니다. 중요한 것만 적습니다.

| 번호 | 내용 |
|---|---|
| 2-1, 2-2, 2-3 | 목록 덮어쓰기, 견적 개정 사이의 행 id·버전 검사 |
| 2-16, 2-17 | 보안 기록의 회사 정보와 조회 화면, 감사 기록 보관 확인 |
| 2-18 | 멈춘(DEAD) ERP 알림 이벤트 재처리 |
| 3-1 | 연결이 끊겼을 때 「저장됐는지 확인할 수 없습니다」 안내 |
| 3-3, 3-4 | 볼 수 없는 담당자의 거래 일괄 이관 화면, 화면에서 비밀번호 재설정 |
| 3-18 | 상단 「통합 검색」과 알림이 자리만 있음 |
| 4-1~4-3 | 감사 항목 이름 검사 자동화, 만료·브라우저 확인 |
| 4-10, 4-11 | 이미지 태그 분리, `start-dev.bat`이 `.env` 포트 읽기 |

### 13.4 운영 배포 전 필수

번호는 [백로그](project/backlog.md)와 같습니다.

| 번호 | 할 일 |
|---|---|
| 1-1 | 실제 ERP 어댑터를 만들거나 「연동 없이 운영」을 허용할지 정합니다 |
| 1-2 | 운영 설정에서 ERP 어댑터가 맞지 않으면 api와 worker가 똑같이 시작을 거부하게 합니다 |
| 1-3 | 배포 서버가 HTML에 `Cache-Control: no-store`를 붙이게 합니다 |
| 1-4 | 여러 프로세스로 늘릴 수 있게 DB 연결 수와 제한 기록 저장소를 손봅니다 |
| 1-5 | 비활성 담당자의 열린 거래가 있는지 점검합니다 |
| 1-6 | 프록시의 접속자 IP 전달과 잠금 설정을 확인합니다 |
| 1-7 | `.env`의 선택 설정이 컨테이너에 전달되게 합니다 |
| 1-8 | 백업·복원 절차를 정하고 자동화합니다 |

`.env`의 자리표시자 값도 모두 바꿉니다.

---

## 14. 문서 안내와 인수 확인 체크리스트

### 14.1 더 볼 문서

| 알고 싶은 것 | 문서 |
|---|---|
| 전체 개요 | [README.md](../README.md), [문서 지도](README.md) |
| 화면 사용법(그림) | [사용자 매뉴얼](manual/README.md), 원본 [manual.yaml](manual/content/manual.yaml) |
| 업무 규칙 | [기능 요구사항](requirements/functional-requirements.md), [MVP 범위](requirements/mvp-scope.md) |
| 구조와 결정 | [아키텍처](architecture/architecture.md), [결정 기록(ADR)](architecture/adr/README.md), [오너 결정](architecture/owner-decisions.md) |
| DB | [데이터 모델](architecture/data-model.md), [트랜잭션·정합성 규칙](architecture/transaction-and-consistency-rules.md) |
| API | [API 규약](architecture/api-conventions.md), [OpenAPI](../backend/openapi/openapi.json) |
| ERP | [연동 계약](architecture/integration-contract.md) |
| 화면 설계 | [레이아웃 원칙](ux/crm-layout-principles.md), [화면 명세](ux/screen-spec-draft.md) |
| 구현 안내 | [backend/README.md](../backend/README.md), [frontend/README.md](../frontend/README.md) |
| 남은 일 | [백로그](project/backlog.md) |

매뉴얼의 PPT 파일은 저장소에 없습니다. [매뉴얼 안내](manual/README.md)의 절차로 만듭니다.

### 14.2 인수 확인 체크리스트

**설치**

- [ ] 저장소를 받고 `.env`를 만들어 모든 비밀 값을 새로 정했다
- [ ] `docker compose up -d --build`(또는 `start-dev.bat`)가 성공했다
- [ ] `health` 응답이 `{"status":"ok","database":"ok"}`다
- [ ] `http://localhost:5173`에 로그인 화면이 뜬다

**계정**

- [ ] 관리자와 개발 사용자 3명을 만들고 로그인했다
- [ ] 화면에서 사용자를 하나 만들고 첫 로그인 비밀번호 변경을 확인했다
- [ ] 비밀번호 재설정 명령을 한 번 실행했다
- [ ] 잠금 해제 버튼 위치를 확인했다

**업무 흐름** ([6.0](#lead에서-수주-요청까지)의 순서)

- [ ] 상품 등록
- [ ] Lead 등록 → 적격 → 전환
- [ ] 견적 작성 → 승인 요청 → 승인
- [ ] 발송 기록 → 고객 수락 기록
- [ ] ERP 조치 필요 → 매핑 등록 → 재시도 → 성공
- [ ] 홈, 대시보드, Audit Log에서 결과 확인

**운영**

- [ ] 끄고 다시 켜도 데이터가 남는다
- [ ] 백업하고, 별도 프로젝트나 시험 환경에서 복원을 연습했다
- [ ] 로그에서 `traceId`를 찾아 봤다

**개발**

- [ ] `ci.sh` 전체를 한 번 통과시켰다
- [ ] 브랜치 규칙을 이해했다
- [ ] [백로그](project/backlog.md)와 [13.4](#134-운영-배포-전-필수)를 읽었다
