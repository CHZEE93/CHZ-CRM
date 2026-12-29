# P4-C-FE 첫 로그인 비밀번호 변경 강제

계약: `backend/openapi/openapi.json`(7cad0f6) · api-conventions §3.3·§6.1·§8·§9(v1.0.22). 화면 명세는 없어 로그인 화면(FE-04, `docs/fe-04-auth.md`) 틀을 따랐다.

## 흐름

- 서버가 `mustChangePassword`가 켜진 세션의 허용 밖 요청을 403 `PASSWORD_CHANGE_REQUIRED`로 막는다. 화면 가드는 편의일 뿐이다.
- `RequireAuth`: 세션의 `mustChangePassword`가 true이면 셸(`UserProvider`·`Outlet`)을 그리지 않고 `/password-change`로 `replace` 이동한다(원래 경로는 `state.from`). 셸이 안 떠서 lookups·대시보드 등 업무 API는 나가지 않는다(부트스트랩 `/auth/me`뿐).
- 로그인 응답이 true이면 `LoginPage`가 곧바로 `/password-change`로 보낸다(`from` 보존).
- `/password-change`(`PasswordChangePage`, 셸 밖, `.p-app c-login-app` 카드): 이유 한 줄 · 현재/새/확인 비밀번호 · `비밀번호 변경` · `로그아웃` · 화면 테마. 첫 초점은 현재 비밀번호.
- 제출 `POST /auth/password` → 204 → `AuthProvider.refresh()`(`/auth/me` 재조회)로 서버 응답이 플래그 해제를 알려야 이동한다 → `from`(없으면 `/`) + 성공 토스트 `비밀번호를 바꿨습니다.`
- 안전망: API 클라이언트가 403 `PASSWORD_CHANGE_REQUIRED`를 받으면 `onPasswordChangeRequired` 신호(`api/session.ts`)를 내고, `AuthProvider`가 `/auth/me`를 다시 읽는다. 서버 플래그가 켜져 있으면 `RequireAuth`가 변경 화면으로 보낸다(꺼져 있으면 화면 그대로).
- 관리 화면: 사용자 목록 상태 칸과 서랍에 `비밀번호 변경 필요`(읽기 전용 `p-chip info` / 서랍 행). 사용자 등록 토스트에 `첫 로그인 때 비밀번호를 바꿔야 합니다.` 한 줄.

## 계약에서 확인한 것

- `POST /auth/password` 본문 `PasswordChangeIn { currentPassword (1~1024), newPassword (12~1024) }`, 204, If-Match·Idempotency-Key 없음(CSRF만).
- 422 필드 오류(api §9): `currentPassword` `INVALID_VALUE`(현재 비밀번호 불일치), `newPassword` `INVALID_VALUE`(현재와 같음). 필드 이름으로 매핑했다.
- **미확인**: 정책 미달(12자 미만) 때 서버가 내는 코드·문구는 문서·OpenAPI에 없다. 화면이 12자 미만을 먼저 막고(안내 `12자 이상`은 문서의 최소 12자), 서버 정책 위반 422는 필드 이름 매핑으로 필드 아래에 서버 문구를 그대로 보인다.
- OpenAPI 해당 경로의 401 코드는 `UNAUTHENTICATED`·`SESSION_EXPIRED`, 403은 `FORBIDDEN`·`CSRF_FAILED`(+ 문서 §6.1의 `PASSWORD_CHANGE_REQUIRED`).

## 직접 한 결정

1. 변경 화면 경로 `/password-change`(`auth/paths.ts`). 셸 밖 별도 경로 — RequireAuth 밖이라 리다이렉트 루프가 없다.
2. 플래그가 꺼진 사용자가 이 주소를 열면 `from`·홈으로 돌려보낸다(자발적 변경 메뉴는 이번 범위 밖).
3. 422는 입력 유지·첫 오류 칸 초점(공통 `useAppForm` 경로). 그 밖의 서버 거절(429·5xx)은 로그인 화면과 같이 세 비밀번호 칸을 비운다. 401은 `/auth/me` 재조회로 미인증을 확인해 로그인으로 보낸다.
4. 확인 칸 불일치·12자 미만은 화면 검증(요청 없음, 공통 `validate`).
5. 성공 토스트는 셸 밖에서 띄울 수 없어 `auth/flash.ts`의 한 번 읽는 메모리 값으로 넘기고 `AppShell`의 `FlashToast`가 띄운다(라우터 state와 섞지 않음).
6. `로그아웃`은 공통 `p-btn`을 주 버튼 아래 별도 줄(`c-login-logout`, 위 여백 12px 한 줄 CSS)에 둔다.
7. 204 뒤 `/auth/me` 재조회가 실패하면 완료로 보지 않고 `다시 확인` 배너를 보인다(비밀번호는 이미 바뀐 상태 안내).
8. 비밀번호 값은 폼 입력 칸에만 있다(상태 저장소·URL·storage·콘솔 없음). `Submission`은 `canResend` false(같은 본문 자동 재전송 없음).

## 429 오입력 제한 (fix/password-change-throttle-fe, 계약 06007b0)

- 계약: `POST /auth/password` 429 = `ACCOUNT_LOCKED`(현재 비밀번호 오입력 한도, nextAction RETRY_LATER) 또는 `RATE_LIMITED`(IP 과다) + `Retry-After`. 새 오류 코드 없음.
- 결정 9: `ACCOUNT_LOCKED`는 그 자리에서 이 화면 전용 문구(`PASSWORD_CHANGE_TEXT.locked`, 서버 detail과 같은 뜻·수치 없음) 배너 하나만 — 전역 `error.rateLimited` 문구·로그인 잠금 문구와 겹쳐 뜨지 않게 `ErrorBanner`를 직접 그린다(초점은 공통 `bannerId` 경로). `RATE_LIMITED`는 전역 문구 그대로(로그인 IP 제한과 같음).
- 결정 10: 남은 시간은 로그인 화면의 `Countdown`(`auth/loginForm`, export만 추가)을 재사용해 필드 위에 보인다. 0이 되면 `지금 다시 시도할 수 있습니다.` 버튼은 잠그지 않는다(로그인과 같음 — 서버가 최종 판단).
- 결정 11: 입력은 비운다(기존 비-422 처리 그대로), 세션·화면 유지(이동·`/auth/me` 재조회 없음), 로그아웃은 잠금 중에도 가능.
- 실행: vitest `password-change` 429 4개(ACCOUNT_LOCKED·RATE_LIMITED·가짜 타이머 재시도·잠금 중 로그아웃), login-check 429 상태(`login-pwchange-fail-429-{1440,390}-{light,dark}.png`, 빈 칸). live 시험(21회 오입력)은 결합 단계에서 별도 판단.

### 실서버 확인 (결합, e9dca98 + develop 957781b) — 재현 방법

기본 한도(20회)에서는 21회 오입력이 필요해 저장소 스크립트·live 단계에는 넣지 않았다(Backend 테스트가 경계 19건을 검증). 한도를 낮춘 별도 compose 프로젝트에서만 확인한다.

1. 별도 프로젝트 이름(`CRM_CI_PROJECT`와 겹치지 않게)·고유 포트로 db·migrate·시드(관리자)·api를 띄운다. api 환경에 `CRM_LOGIN_MAX_FAILURES=2`(잠금 시간 `CRM_LOGIN_LOCK_SECONDS` 기본 60초는 그대로). 이 값은 **로그인 잠금 한도도 같이 낮춘다** — ci.sh live 단계에는 적용하지 않는다. `CRM_AUTH_ALLOWED_ORIGINS`에 확인용 vite 주소를 넣는다.
   > PHASE 7(7ce43eb)부터 이 변수는 없어졌고 남아 있으면 서버가 시작 오류로 멈춘다. 지금은 `CRM_LOGIN_LOCK_STEPS`를 쓴다(`.env.example` 참고).
2. 관리자가 `POST /admin/users`로 새 사용자를 만든다(첫 로그인 = 변경 화면). 개발 서버(`CRM_DEV_API=<api 주소>`)로 로그인 → 현재 비밀번호를 틀리게 2회(422 필드 오류) → 3번째에 429.
3. 확인: 429 `ACCOUNT_LOCKED`·nextAction `RETRY_LATER`·`Retry-After` 1~60, 화면 배너 하나 + 남은 시간(헤더 값과 일치), 변경 화면·세션 유지, 입력 비움, 초점 배너, 로그아웃 동작. 화면의 `지금 다시 시도할 수 있습니다.`가 뜰 때까지 기다린(고정 sleep 아님) 뒤 올바른 값으로 204.
4. 결과(2026-12-13): 위 항목 전부 통과, 429 응답은 계약과 차이 없음(Retry-After 60, application/problem+json), 콘솔 오류 0(기대한 422·429·미로그인 /auth/me 401 제외). 스크린샷 `docs/screenshots/live-pwchange-429-1440-light.png`(빈 칸). 확인 뒤 프로젝트는 `down -v`.

## 건드린 공통 파일

`src/api/client.ts`(403 코드 신호), `api/session.ts`, `api/errorCatalog.ts`(`PASSWORD_CHANGE_REQUIRED` + 문구), `src/app/routes.tsx`, `src/shell/AppShell.tsx`(FlashToast), `src/styles/crm-ext.css`(`.c-login-logout` 한 줄), `src/auth/loginForm.tsx`(Countdown·errorId export만), `scripts/mock-auth.mjs`(mustChange·`/auth/password`·passwordMode lock), `scripts/login-check.mjs`(5번 흐름).

## 영향받는 live 파일·흐름 (수정은 결합 단계에서 — 목록만)

- `tests/live-admin.test.ts`: 관리자가 만든 `created` 사용자가 로그인하는 곳(역할 변경 → 세션 폐기 `other.login`). 이제 첫 로그인은 `mustChangePassword: true`라 `/auth/me`만 통하고 업무 요청은 403이다(현재 단언은 `/auth/me`·401뿐이라 통과 예상, 응답 필드 `mustChangePassword` 단언 추가 대상).
- `scripts/live-admin-flow.mjs`: 사용자 등록 뒤 서랍 칩·등록 토스트 문구, 비활성 사용자 로그인 거부(새 사용자 `NEW_EMAIL`)는 그대로 통과 예상. 영업 담당자 로그인(`REP`, 시드 계정)은 영향 없음. 새 사용자로 업무 화면까지 가는 단계를 추가한다면 비밀번호 변경 단계가 필요.
- 시드 계정으로만 로그인하는 나머지 live 파일(`live-backend`·`live-customer-rep`·`live-*-flow`)은 `mustChangePassword` false라 영향 없음.

## 확인한 것 (실행)

- vitest: `tests/password-change.test.tsx` 18개(진입 차단 5·화면 4·오류 4·로그아웃·안전망 2·비밀번호 비잔존), `tests/admin-users.test.tsx` 표시 2·토스트 1 추가, `tests/error-catalog.test.ts`. 전체 `npx vitest run`: 통과 1285 · 건너뜀 232(live 13개 파일) · 실패 0.
- `npm run lint`(오류 0, 기존 경고 1) · `tsc -b` · `check:api` 일치 · `login-check`(28개 흐름, 대비 664개, 콘솔 오류 0).
- 스크린샷(빈 칸·가려진 값): `docs/screenshots/login-pwchange-page-{1440,390}-{light,dark}.png`, `login-pwchange-fail-422-{1440,390}-{light,dark}.png`.
