# 시스템 관리 실서버 브라우저 흐름 (V9-FE)

실행 2026-12-13T03:51:39.872Z · API http://127.0.0.1:18311

- 확인: 운영 관리자 로그인
- 확인: 사용자 목록 9건
- 확인: 비밀번호 칸이 가려져 있다(type=password)
- 확인: 중복 이메일(409)이 이메일 칸 아래에 "이미 등록된 이메일입니다. 다른 이메일을 입력해주세요." — 모달 유지
- 확인: 제출 뒤 비밀번호 칸이 비워졌다
- 확인: 등록 성공 → 서랍에 새 사용자
- 확인: 등록 뒤 화면에 비밀번호 값이 남지 않음
- 확인: 역할 변경 창의 세션 폐기 안내: "역할을 바꾸면 이 사용자의 로그인 세션이 모두 종료되어 다시 로그인해야 합니다."
- 확인: 역할 변경 성공 → 서랍에 영업 담당자, 영업 관리자
- 확인: 비활성 전환 → 서랍 칩 비활성
- 확인: 비활성 사용자의 로그인은 거부되어 로그인 화면에 머문다
- 확인: 재활성 → 서랍 칩 활성
- 확인: 열린 레코드 건수 안내: "고객사 1건"
- 확인: 이관 대상은 영업 역할 보유자만, 자기 제외(5명)
- 확인: 이관하고 비활성화 → 서랍 칩 비활성
- 확인: 이관된 고객사의 담당자: 대조 수정 mxlb2r0h6769 (선택 대조 수정 mxlb2r0h6769)
- 확인: 목록의 비활성 필터에 이관·비활성화한 사용자가 보인다
- 확인: 본인 서랍: 역할 변경 막힘 + 사유 "자기 자신의 역할과 상태는 바꿀 수 없습니다. 다른 운영 관리자에게 요청해주세요."
- 확인: 코드 값 추가: FLMXLB3YXZ
- 확인: 코드 값 사용 안 함 → 표 칩 사용 안 함
- 확인: 기업명 수정 저장
- 확인: 기업명 원래대로
- 확인: 감사 기록에 "사용자 등록"
- 확인: 감사 기록에 "역할 변경"
- 확인: 감사 기록에 "사용자 비활성"
- 확인: 감사 기록에 "사용자 재활성"
- 확인: 역할 변경 요약이 이름으로 읽힌다
- 확인: 요약에 (복합 값) 표기 없음
- 확인: 감사 기록 화면에 비밀번호 없음
- 확인: Audit Log 전체 48행(더 보기: 0)
- 확인: 로컬·세션 저장소에 비밀번호 없음
- 확인: URL 이동 기록에 비밀번호 없음
- 확인: 콘솔 메시지에 비밀번호 없음
- 확인: 영업 담당자: 관리 메뉴가 보이지 않음
- 확인: 영업 담당자: 주소 직접 접근은 권한 없음

## 콘솔·HTTP 메시지: 7건
- [http 401] GET /api/v1/auth/me
- [error] Failed to load resource: the server responded with a status of 401 (Unauthorized)
- [http 409] POST /api/v1/admin/users
- [error] Failed to load resource: the server responded with a status of 409 (Conflict)
- [http 409] POST /api/v1/admin/users/01a26d86-d956-7055-953b-33f87ffd4573/actions/deactivate
- [error] Failed to load resource: the server responded with a status of 409 (Conflict)
- rep [error] Failed to load resource: the server responded with a status of 401 (Unauthorized)
