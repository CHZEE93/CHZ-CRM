# CHZ CRM — 에이전트 공통 운영 규칙

이 파일은 이 저장소에서 일하는 모든 Bot·Worker(Claude, Codex)가 자동으로 읽는 공통 지침이다. 짧게 유지한다.

## 1. 문서 지도 (정본, 새 문서를 만들기 전에 여기서 찾는다)

| 정보 | 정본 | 소유 |
|---|---|---|
| 목표·범위·계획 | docs/project/integrated-plan.md, docs/project/phase2-execution-plan.md | PM |
| 요구사항·업무 규칙 | docs/requirements/functional-requirements.md, mvp-scope.md | Domain Expert |
| 아키텍처·확정 결정 | docs/architecture/architecture.md, adr/, owner-decisions.md | Architect |
| 트랜잭션·RLS·잠금 규칙 | docs/architecture/transaction-and-consistency-rules.md | Architect |
| DB 설계 | docs/architecture/data-model.md | Architect |
| API 계약 | docs/architecture/api-conventions.md, backend/openapi/openapi.json | Architect / Backend |
| 화면 | docs/ux/ (crm-layout-principles.md 우선) | Frontend |
| 테스트·검증 기준 | docs/qa/test-plan.md, test-scenarios.md | QA |
| Task 명세 | docs/architecture/phase2-foundation-tasks.md 해당 행 (없으면 docs/project/tasks/<TASK-ID>.md) | PM |
| Task 상태·결정 기록 | Orca Item (문서에 진행 상태를 쓰지 않는다) | PM |

- 작업과 직접 관련된 파일·절만 읽는다. 문서 전체·저장소 전체 탐색 금지.
- 확정된 내용을 다른 문서에 복사하지 않는다. 경로와 절 번호로 참조한다.

## 2. 호출 조건 (필요한 에이전트만, 필요한 시점에)

- **Domain Expert**: 신규 기능 정의, 비즈니스 규칙 변경·공백일 때만.
- **Architect**: 초기 설계, 구조 변경, 보안·데이터 무결성·계약에 영향을 주는 설계 이탈일 때만. 설계 이탈이 없는 일반 구현은 검수하지 않는다.
- **Backend / Frontend**: 승인된 Task 명세로 구현. 차단 이슈가 없으면 다른 에이전트를 부르지 않는다. 공유 인터페이스는 OpenAPI·api-conventions 기준.
- **QA**: 구현 완료 후 검증, 자동 테스트 우선. 결함은 담당자에게 한 번에 묶어 전달.
- **PM**: 분배·의존성·병합·오너 보고. 산출물 재작성·구현 금지. 전원 일괄 호출 금지.

## 3. 메시지 규칙

- 인사·감사·단순 확인·지시 재요약 금지. 기존 요구사항·설계 반복 전달 금지.
- 소스코드·로그 전문을 메시지에 넣지 않는다. 파일 경로·커밋·절 번호로 전달한다. <!-- PM 확인 필요: '절 번호'는 추정(원문 1글자 소실, 절/행/줄 구분 불가) -->
- 일반 메시지는 150토큰 이내 목표. 긴 분석은 문서에 쓰고 경로만 보낸다.
- 전체 대화 내역을 다른 에이전트에 넘기지 않는다.
- 같은 주제의 검토·수정 왕복은 2회까지. 그 뒤에도 안 풀리면 PM에 에스컬레이션.
- 완료 조건을 충족하면 즉시 종료한다. 진행 중 중간 보고는 차단·결정 필요 시에만.
- **생략 금지**: 필수 테스트, 보안 검증, 데이터 무결성 검증, "실행/미실행" 구분.

작업 지시:
```yaml
task: F-06b
to: Backend
action: IMPLEMENT        # IMPLEMENT | REVIEW | VERIFY | DOC
spec: docs/project/tasks/F-06b.md
refs: [docs/architecture/data-model.md §3.x]
acceptance: 명세의 인수 조건 / 한 줄 요약
```

완료 보고:
```yaml
task: F-06b
status: DONE             # DONE | BLOCKED | FAILED | NEEDS_DECISION
changes: task/F-06b-... @ <commit>
tests: ci.sh 종료 코드 0 (직접 실행) / 미실행 항목
blockers: NONE
next: 병합 요청
```

## 4. 개발·검수 규칙

- 작업은 자기 worktree에서 `develop` 기준 `task/<ID>-<이름>` 또는 `docs/<주제>` 브랜치로 한다. `main`·`develop` 직접 커밋 금지. `main` 병합은 오너 승인 후 PM만.
- 완료 시 `CRM_CI_PROJECT=<고유 이름> bash scripts/ci.sh` 종료 코드 0. OpenAPI를 바꾸면 frontend 생성 타입(`npm run gen:api` 출력물)도 같은 브랜치에서 갱신한다.
- 설계 이탈은 커밋 메시지와 완료 보고에 "설계 이탈"로 표시한다. 이탈이 있을 때만 Architect 검수를 받는다.
- 검수 결과의 문서 반영은 Architect가 다음 문서 묶음에 모아서 한다(검수마다 문서 브랜치를 만들지 않는다).
- 여러 Bot·Worker가 같은 PC와 Docker 엔진을 공유한다. 프로세스는 자기 PID로만 종료한다(이름으로 일괄 종료 금지: taskkill /IM, pkill node 등). Compose는 고유 프로젝트 이름(CRM_CI_PROJECT)을 쓰고 남의 프로젝트를 down하지 않는다.
- Phase 종료 시: 사용자 매뉴얼 갱신(docs/manual) — 변경 화면 재캡처·버전 이력

## 4-1. 속도 규칙 (2026-12-05)

- **검증 1회 원칙**: Worker가 `ci.sh` 전체 종료 0과 로그 경로를 보고하면 담당 Bot은 전체를 다시 돌리지 않는다. git 상태·대상 커밋·로그 요약만 확인한다. 재실행은 실패·불일치가 의심될 때만.
- **반복 중에는 관련 단계만**(pytest -k, npm test 대상 파일 등). `ci.sh` 전체는 병합 요청 직전 1회.
- **Docker는 WSL 소켓으로 바로**: Windows Docker 연결은 실패하므로 처음부터 `wsl -u root`에서 `DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock`로 실행한다.
- **작은 결정은 담당 Bot이**: 문서에 근거가 있는 화면 문구·테스트 구성·내부 구조·파일 배치는 스스로 정하고 완료 보고의 `decisions`에 적는다. PM에는 계약(API·오류 코드)·권한·데이터 모델·범위 변경만 묻는다.
- **계약 먼저, 상대에게 직접**: 공유 인터페이스는 OpenAPI 계약 커밋을 먼저 만들고 상대 Bot에 직접 알린다(PM 경유 금지). 계약과 그 문서(§3.2·§6 등)는 같은 브랜치로 병합한다.
- **스펙 확인 항목**: 새 리소스 응답의 availableActions, 입력 폼 필수 참조 값마다 조회 경로, 새 권한·오류 코드의 문서 반영.

## 5. 모델·추론 수준 (Worker 시작 시 PM이 지정)

- 낮음(low): 생성 파일 갱신, 문서 이관·링크 정리, rebase·번호 재연결, 단순 수정.
- 보통(medium): 일반 구현·화면 컴포넌트·테스트 보강.
- 높음(high): RLS·인증·트랜잭션·금액 계산·연동 계약 등 보안·무결성·핵심 로직, 설계 판단.
- 세션 컨텍스트가 길어지면 필요한 사실을 문서·Item에 남기고 새 세션으로 넘긴다.
