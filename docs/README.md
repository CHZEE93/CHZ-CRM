# CHZ CRM 설계 문서

**버전 1.1 · 2026-12-30** · PHASE 0~1 설계 산출물을 모은 문서 세트에 PHASE 2~7의 설계·검수·매뉴얼 문서를 더했습니다. PHASE 7까지의 상태입니다.

처음 넘겨받는 개발자·운영자는 [인수인계서(HANDOVER.md)](HANDOVER.md)부터 읽습니다.

## 오너 결정 출처

설계 문서끼리 다르게 적혀 있으면 아래 두 문서의 오너 결정이 우선합니다.

- [architecture/owner-decisions.md](architecture/owner-decisions.md): 오너 결정표
- [project/integrated-plan.md](project/integrated-plan.md) §4 오너 결정 사항

## 문서 지도

### project/: 프로젝트 (Project Manager)

| 파일 | 설명 |
|---|---|
| [master-prompt.md](project/master-prompt.md) | 오너 원문 마스터 프롬프트(2026-11-29) |
| [integrated-plan.md](project/integrated-plan.md) | PHASE 0~1 통합 개발 계획 v1: 범위, Bot 간 조정, 오너 결정(§4), WBS, 위험 |
| [phase2-execution-plan.md](project/phase2-execution-plan.md) | PHASE 2 Foundation 실행 계획: Task·순서·브랜치·병합 규칙·관문 |
| [phase3-execution-plan.md](project/phase3-execution-plan.md) | PHASE 3 수직 단위 실행 계획 |
| [mvp-acceptance.md](project/mvp-acceptance.md) | PHASE 5 MVP 인수 안내: 실행·계정·기능·시나리오·품질 근거·한계 |
| [backlog.md](project/backlog.md) | 남은 일의 정본(PHASE 7 완료 시점) |
| [tasks/F-06b.md](project/tasks/F-06b.md) | Task 명세: F-06b |
| [tasks/P6-roles-stages.md](project/tasks/P6-roles-stages.md) | PHASE 6 설계: 역할·권한 수정, 파이프라인 단계 관리 |
| [tasks/P6-BE-A3-leak-survey.md](project/tasks/P6-BE-A3-leak-survey.md) | PHASE 6 권한 우회 노출 조사 |
| [tasks/P7-security-usability.md](project/tasks/P7-security-usability.md) | PHASE 7 설계: 세션·로그인 보안과 사용성 보완 |

### requirements/: 요구사항 (Domain Expert)

| 파일 | 설명 |
|---|---|
| [product-vision.md](requirements/product-vision.md) | 제품 비전 |
| [domain-research.md](requirements/domain-research.md) | 도메인 조사(Salesforce·Odoo·ERPNext·Twenty 비교) |
| [mvp-scope.md](requirements/mvp-scope.md) | MVP 범위 |
| [functional-requirements.md](requirements/functional-requirements.md) | 기능·비기능 요구사항 |
| [business-scenarios.md](requirements/business-scenarios.md) | 주요 업무 시나리오(S01~S17) |
| [backlog-draft.md](requirements/backlog-draft.md) | Epic·Story 백로그 초안 |

### architecture/: 아키텍처 (Architect)

| 파일 | 설명 |
|---|---|
| [architecture.md](architecture/architecture.md) | 아키텍처 문서(전체 구조와 문서 색인) |
| [owner-decisions.md](architecture/owner-decisions.md) | 오너 결정표 |
| [data-model.md](architecture/data-model.md) | 데이터 모델·ERD |
| [transaction-and-consistency-rules.md](architecture/transaction-and-consistency-rules.md) | 트랜잭션·정합성·격리 공통 규칙 |
| [integration-contract.md](architecture/integration-contract.md) | ERP 연동 계약 |
| [api-conventions.md](architecture/api-conventions.md) | API 규약 |
| [phase2-foundation-tasks.md](architecture/phase2-foundation-tasks.md) | PHASE 2 Foundation Task 선행·인수 조건 |
| [adr/](architecture/adr/README.md) | ADR-001~016 (목록: adr/README.md) |

### ux/: 화면·UX (Frontend)

| 파일 | 설명 |
|---|---|
| [crm-layout-principles.md](ux/crm-layout-principles.md) | CRM 레이아웃 원칙(화면 관련 문서 중 우선) |
| [design-system-mapping.md](ux/design-system-mapping.md) | 디자인 시스템(Web_Design_Pallet) → CRM 매핑 |
| [ui-sitemap.md](ux/ui-sitemap.md) | UI 사이트맵·정보 구조 |
| [screen-spec-draft.md](ux/screen-spec-draft.md) | 화면 명세(개정 2) |
| [user-flows.md](ux/user-flows.md) | 핵심 사용자 흐름 |
| [architect-review-v0.2.md](ux/architect-review-v0.2.md) | Architect 초안 v0.2 구현 가능성 검토 |

### qa/: 검증 (QA Engineer)

| 파일 | 설명 |
|---|---|
| [testability-review.md](qa/testability-review.md) | 검증 가능성 검토 |
| [test-scenarios.md](qa/test-scenarios.md) | 업무 인수 시나리오 |
| [test-plan.md](qa/test-plan.md) | MVP 검증 계획 |
| [rtm-template.md](qa/rtm-template.md) | 요구사항 추적표(RTM) |
| [scenarios/P6-roles-stages-qa.md](qa/scenarios/P6-roles-stages-qa.md) | PHASE 6 검수 시나리오 |
| [scenarios/P7-security-usability-qa.md](qa/scenarios/P7-security-usability-qa.md) | PHASE 7 검수 시나리오 |
| [reports/QA-P2-FE.md](qa/reports/QA-P2-FE.md) | PHASE 2 Frontend 검수 |
| [reports/QA-P4-integration-day1.md](qa/reports/QA-P4-integration-day1.md) · [QA-P4-integration.md](qa/reports/QA-P4-integration.md) · [QA-P4-final-recheck.md](qa/reports/QA-P4-final-recheck.md) | PHASE 4 통합 검수·재검수 |
| [reports/perf-p4.md](qa/reports/perf-p4.md) | PHASE 4 성능 점검 |
| [reports/QA-P5-ui-a11y.md](qa/reports/QA-P5-ui-a11y.md) | PHASE 5 디자인·접근성 검수 |
| [reports/QA-P6-roles-stages.md](qa/reports/QA-P6-roles-stages.md) | PHASE 6 검수 |
| [reports/QA-P7-security-usability.md](qa/reports/QA-P7-security-usability.md) | PHASE 7 검수(실행 방법: [RUNBOOK](qa/reports/p7-security-usability/RUNBOOK.md)) |

### backend/: 구현 위험 (Backend)

| 파일 | 설명 |
|---|---|
| [backend-risk-review.md](backend/backend-risk-review.md) | Backend 구현 쟁점 검토(2차·3차, §10 오너 결정 반영 결과가 최종) |
| [backend-risk-review-round1.md](backend/backend-risk-review-round1.md) | 1차 사전 검토 전문(R1~R17 선택지·트레이드오프). 원래 파일명은 backend-risk-review-v1.md |
| [tech-facts-verification.md](backend/tech-facts-verification.md) · [tech-facts-transcript.md](backend/tech-facts-transcript.md) | 기술 사실 확인과 실행 기록 |
| [rls-spike-report.md](backend/rls-spike-report.md) | RLS 스파이크 판정 |
| [f09-boundaries-ci.md](backend/f09-boundaries-ci.md) | 모듈 경계·동기 훅·CI |
| [review-checklist.md](backend/review-checklist.md) | 리뷰 체크리스트 |

### manual/: 사용자 매뉴얼 (Frontend)

| 파일 | 설명 |
|---|---|
| [README.md](manual/README.md) | 사용자 매뉴얼(v1.2.1) 원본과 다시 만드는 법. 원본은 [content/manual.yaml](manual/content/manual.yaml) |

## 이관 메모

- 원본은 각 Bot 홈(`deliverables/chz-crm/`)과 PM 메모리에 있었고, 2026-11-30에 내용 변경 없이 옮겼습니다. 바뀐 것은 경로와 링크뿐입니다.
- 문서 안의 절대 경로와 다른 Bot 문서를 가리키는 참조는 `docs/` 기준 상대 링크로 바꿨습니다.
