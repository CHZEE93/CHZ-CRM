# P6 FE-B1 완료 보고

- 브랜치: `task/P6-FE-B1` (로컬 커밋만, push 안 함). 코드의 마지막 커밋은 `357d017`, 그 뒤는 이 보고서 커밋.
- 기준: Backend `task/P6-BE-B` 9229464. 합친 FE-A1: **5e37a11** (merge 782ebf5, 충돌 없음).
- 응답은 모두 가짜 응답 계층이다. **실서버 대조는 하지 않았다.**

## 설계 FE-B1 항목

| 항목 | 상태 |
|---|---|
| 단계 관리 화면(목록·추가·수정·순서·비활성화·재활성화, 키보드 순서 변경, 409·412·422, 중복 제출, 권한 없음) | 완료 |
| stageKey 문자열 처리 | 완료 |
| 비활성 단계: 선택지 제외, 이력·재개 `(비활성)` | 완료 |
| 캐시 갱신, 거부 뒤 단계 다시 읽기 | 완료 |
| 409 코드 4개 errorCatalog | 완료 |
| 가짜 응답·픽스처·화면 점검 | 완료 |
| 명세 갱신 | `docs/ux/screen-spec-draft.md` §9.6 파이프라인 행 + v1.1.7 요약, `frontend/docs/v9-fe-admin.md` |

## 화면에서 정한 것 (설계·명세에 없던 것)

1. 순서는 옮기는 즉시 저장한다(Kanban과 같은 방식). ⋯ 메뉴의 위로/아래로 + HTML 끌어 놓기. 새 라이브러리 없음.
2. 순서 저장이 412면 원래 순서로 돌리고 배너 + `최신 내용 불러오기`. 자동 재전송 없음.
3. PATCH·PUT에는 Idempotency-Key를 보내지 않는다(기존 클라이언트 관례, 계약상 선택).
4. 진행 단계와 성공·실패 단계를 표 두 개로 나눴다(순서 대상은 진행 단계 전체, 비활성 포함).
5. 추가 버튼은 서버 행위가 없어 화면 권한이 있으면 보인다. 비활성화·재활성화는 확인 창.
6. 칩 문구 `사용/비활성`, `견적 발송 가능/불가`. 발송 칸 잠금은 서버 사유 `STAGE_PROTECTED`로만 정한다.
7. URL에 걸린 비활성 단계 필터는 `(비활성)`으로 보인다.
8. 거부 알림 문구 `선택한 단계를 사용할 수 없게 바뀌었습니다. 단계 목록을 다시 불러왔습니다.`는 Frontend가 썼다(설계에 없음).
9. 대시보드와 상세의 상태 칩은 바꾸지 않았다.
10. 가정: 열린 영업기회가 있으면 비활성화가 거부되므로 비활성 단계에는 열린 기회가 없다. Kanban은 방어적으로 그 열로의 이동만 막는다.

## 코디네이터 표와의 관계

- (1) `INVALID_STATE_TRANSITION`인 비활성화·재활성화만 숨긴다. `withoutRedundantToggle`은 이 브랜치에 없어 같은 결과를 내는 필터를 뒀다. **P6-FE-a 병합 뒤 그 도우미로 교체**(`src/admin/PipelinePage.tsx` `rowActions`, TODO 표시).
  - 비활성화·재활성화가 둘 다 비활성이고 사유 코드가 같으면 두 버튼을 빼고 사유를 한 번만 보인다(코디네이터 결정, 후속 작업).
- (2) 누를 때의 409 `STAGE_IN_USE`는 건수 + 안내 후 다시 읽기. 수정의 `STAGE_PROTECTED`·`QUOTE_SEND_STAGE_REQUIRED`는 창 안, 422 label은 칸 아래.
- (3) 422 `stageId`/`targetStageId` `INVALID_CHOICE`에 더해 `targetStageId` `REQUIRED`도 단계를 다시 읽는다. 재개 창에 대상 단계 칸이 열리고 알림이 뜬다.
- (4) `/auth/me`의 단계를 주는 `useStages()`(`src/auth/UserContext.tsx`)를 쓰는 화면은 없다. Kanban·상세 단계 막대·재개·필터·행 메뉴·견적 발송 표시는 `GET /pipeline-stages`, 대시보드는 `/reports/pipeline-summary`, 이력은 응답 참조의 `label`·`isActive`.
- 표와 계약의 차이: 화면 동작에 영향을 주는 것은 찾지 못했다(전수 대조는 안 함). 기준 9229464 이후 BE-B의 5924d65까지 OpenAPI·api-conventions 변경 없음.
- 계약 때문에 뺀 것: 없음. 질문: 없음.

## stageKey 의존 지점

- `src`(dev·generated 제외)에서 특정 키 값을 비교하는 곳은 검색 결과 없음. `data-stage` 속성에만 쓴다.
- 남은 것: 개발 전용 `src/dev/list/detailFixtures.ts`의 자체 타입, live·매뉴얼 스크립트의 `PROPOSAL` 조회(기본 키라 그대로), `scripts/mock-auth.mjs`의 픽스처 키.

## 공유 파일과 영향

`src/admin/index.ts`(메뉴 등록), `src/styles/crm-ext.css`(끌기 규칙 2개), `src/api/errorCatalog.ts`, `src/opportunity/*`, `src/dev/opportunity/fakeOpportunityServer.ts`, `scripts/admin-check.mjs`, screen-spec 버전 요약. FE-A1을 다시 합칠 때 `admin/index.ts`·`admin-check.mjs`·screen-spec·v9 문서에서 충돌할 수 있다. `pallet.css`·backend·OpenAPI·생성 타입·의존성은 바꾸지 않았다.

## 실행 기록

| 실행 | 결과 |
|---|---|
| typecheck (npm ci 전) | 실패: tsc 없음 |
| typecheck (npm ci 뒤) | 오류 1 (가짜 응답 `isActive`), 2회 확인 후 수정 |
| typecheck + lint (화면 작성 뒤) | typecheck 오류 1(`aria-busy` 중복), lint 오류 0·경고 1 |
| vitest pipeline-admin + error-catalog | 실패 2 / 통과 49, 재실행 실패 2/25, 수정 뒤 25/25 |
| vitest pipeline-screens | 실패 2 / 통과 7, 재실행 같음, 수정 뒤 9/9 |
| vitest 관련 12파일 | 통과 248, 실패 0 |
| lint | 오류 0, 기존 경고 1 |
| admin-check (1차) | 통과, 10개 조합 |
| vitest pipeline-screens + pipeline-admin | 통과 35, 실패 0 |
| vitest dashboard·opportunity·pipeline·admin·error-catalog·quotation-flow | 파일 13 통과 / 5 건너뜀, 테스트 261 통과 / 74 건너뜀, 실패 0 |
| typecheck / lint / build (최종) | 오류 0 / 오류 0·기존 경고 1(`src/ui/Menu.tsx:118`) / 성공(청크 크기 경고) |
| admin-check (2차) | 통과, 10개 조합, 콘솔 오류·경고 0 |
| dashboard-check | 통과, 10개 조합 |
| opportunity-check | 통과(종료 코드 0) |

중단한 실행은 없다. 화면 점검은 한 번에 하나씩 돌렸고, 단계 화면과 무관하게 다시 만들어진 캡처·요약은 되돌렸다.

## 화면 캡처

`frontend/docs/screenshots/admin-pipeline-*.png`, `admin-pipeline-edit-*.png`, `admin-pipeline-deactivate-*.png` (light/dark, 1440/390). 점검 요약: `frontend/docs/admin-check/summary.md`.

관찰(고치지 않음): 비활성인 `비활성화`(danger) 버튼은 빨간 테두리가 남아 눌리는 버튼과 구분이 약하다. 기존 `ActionButton` 공통 모양이다.

## 미실행

실서버 대조, `ci.sh` 전체, compose 스택, `npm test` 전체.

## 필요한 live 테스트

- 관리 API 추가·수정·순서·전환의 If-Match(412·428)와 POST 멱등 재전송, 권한 403
- 409 네 가지(`STAGE_IN_USE` 건수 포함), 422 label·stageIds
- 비활성화 뒤 단계 이동·재개의 422 코드
- 이력의 `isActive`, 새 `CUSTOM_*` 키의 Kanban·대시보드

## 결합 단계 결과 (2026-12-25, 실서버 2efc006)

- live 편입: `scripts/ci.sh`의 `LIVE_LAST_TEST_FILE="tests/live-pipeline.test.ts"`(일반 → 순차 대시보드 → 단계 관리 순), `LIVE_MIN_PASSED=263`. 공유 세션만 써서 로그인 수는 늘지 않는다.
- API 대조: availableActions 불가 사유·순서, 비활성 단계 오류(422 INVALID_CHOICE), 409 네 가지(OPEN_STAGE_REQUIRED는 자기 DB에서 1회), label 잘린 값 기준 — Backend 표와 차이 없음.
- 브라우저 흐름 `npm run live-pipeline-flow`: 45단계 통과(`docs/admin-check/live-pipeline-flow.md`, 캡처 `docs/screenshots/live-pipeline-*`). 403 단계는 권한을 빼는 API가 없어 자기 DB의 `role_permission`을 SQL로 뺐다가 되돌렸다(`CRM_REVOKE_CMD`·`CRM_RESTORE_CMD`).
- 실서버 화면에서 찾아 고친 것: ① 넓은 표의 숨김 글자(`.c-sr`)가 스크롤 영역 밖으로 나가 화면 전체가 옆으로 밀림 ② 공백 없는 100자 단계명이 행위 열을 밀어냄(버튼 줄바꿈 포함) ③ 좁은 화면에서 긴 토스트 문구가 말풍선 밖으로 나감. 시험은 `tests/tablewrap-css.test.ts`(규칙 확인, 배치 측정은 브라우저 흐름).
- 확인하지 않은 것: **사용 중인** 100자 단계명의 Kanban 열·대시보드 배치.
