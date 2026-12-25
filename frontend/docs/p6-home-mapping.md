# P6 홈 · ERP 매핑 점검 (P6-FE-b)

화면 규칙의 정본은 `docs/ux/screen-spec-draft.md` §2(홈)·§9.4(매핑 점검), 계약은 `docs/architecture/api-conventions.md` §10.1·§10.2다. 여기에는 명세에 없어 구현에서 정한 것과 계약으로 할 수 없는 것만 적는다.

## 결정

| 결정 | 근거 |
|---|---|
| 로그인 뒤 첫 화면은 권한 상수(`task.read` · `quotation.approve`+`quotation.read` · `integration.read`)로 판정. 홈 요약을 먼저 부르지 않는다 | 요청을 늘리지 않는다. 계약 §10.1의 영역 권한과 같다 |
| 볼 영역이 없는 사용자에게는 홈 메뉴를 보이지 않고, `/`를 직접 열면 빈 안내(다른 화면으로 보내지 않음) | 메뉴와 첫 화면의 기준을 하나로 |
| 홈의 영역 표시는 서버 `available`만 따른다 | 화면에 권한 규칙을 다시 만들지 않는다 |
| 지남·오늘 표시는 영역(서버 구간)이 정한다 | 브라우저 시각으로 오늘을 다시 계산하지 않는다 |
| 매핑 등록·정정 가능 여부는 `integration.mapping.manage` 권한 | 목록 항목에 `availableActions`가 없다(§10.2) |
| 매핑 창은 연동 요청 서랍의 정정 폼(`MappingForm`)을 함께 쓴다. 품목의 동등 단위는 선택 | 같은 컴포넌트·같은 검증. 마스터 단위 계약에서 `erpUom`은 선택이다 |
| 412의 `최신 내용 불러오기`는 번호로 목록을 다시 읽어 그 대상을 찾는다 | 단건 조회가 없다 |
| 매핑 화면의 처음 대상은 품목 | 연동 오류의 대상이 줄 단위로 더 많다 |
| 좁은 폭의 매핑 목록은 기존 목록처럼 표 안에서 가로로 스크롤한다(390에서 상태 열은 스크롤해야 보인다) | `crm-layout-principles.md` §5 |

## 계약·기존 화면에 없어 만들지 않은 것

- `ERP-C-숫자` · `ERP-I-단위-숫자` 형식 안내·검증: 기존 연동 요청 정정 폼에 없어 재사용할 것이 없다. 새로 쓰지 않았고 서버의 422만 보여 준다.
- 판매 단위 열, `단위 불일치` 상태, 예외 처리 대상: 목록 계약에 필드가 없다.
- 매핑 해제: 계약에 없다.

## 확인

- 자동 시험: `tests/home.test.tsx`, `tests/erp-mapping.test.tsx`
- 화면 점검: `npm run home-mapping-check`
- 실서버: `tests/live-home-mapping.test.ts`, `tests/live-serial-dashboard.test.ts`의 홈 건수 대조, 화면 캡처 `docs/screenshots/live-*.png`(가상 데이터)
- 배경 요청 헤더: 실서버에서 견적 화면의 ERP 상태 자동 조회에만 `X-Background-Request: 1`이 붙고 200인 것을 네트워크 기록으로 확인. 유휴 만료를 늘리지 않는 동작은 화면에서 확인하지 않았고 백엔드 테스트가 검증한다.
