# live-p7-flow c

- 통과 Lead: 담당자가 활성일 때는 새 담당자 칸이 없다
- 통과 Lead: 창을 연 뒤 담당자 비활성 → 409 INACTIVE_ASSIGNEE
- 통과 Lead: 409 뒤 새 담당자 칸, 비활성 담당자는 후보에 없음
- 통과 Lead: 새 담당자를 골라 재개 → 200
- 통과 Lead: 담당자가 바뀜
- 통과 Lead: 이관 권한 없음 → 안내, 담당자 칸 없음
- 통과 Lead: 이관 권한 없음 → 재개 버튼 비활성
- 통과 Lead: 창을 연 뒤 이관 권한 회수 → 403 FORBIDDEN
- 참고 403 뒤 화면 변화: {"dlg":2,"state":["record-open-tasks:empty","reopen-owner-select:ready"],"lost":false,"path":"leads"} → {"dlg":2,"state":["record-open-tasks:empty"],"lost":false,"path":"leads"}
- 참고 403 뒤 주소 /leads/01a2b77a-9bd6-7425-9b5f-fb4182ffc456, 요청: POST /api/v1/leads/01a2b77a-9bd6-7425-9b5f-fb4182ffc456/actions/reopen 403 · GET /api/v1/auth/me 200 · GET /api/v1/lookups/assignable-members 200 · GET /api/v1/leads/01a2b77a-9bd6-7425-9b5f-fb4182ffc456 200 · GET /api/v1/tasks 200
- 참고 403 뒤 본문: Lead › C403 Lead my5tsl0h ‹ › C403 Lead my5tsl0h 부적격 재개 담당자 이름 송하준 출처 — 소유자 P7 c-own2 my5tsl0h 연락 수단 — 신규 접촉중 적격 ✕ 부적격 필요 없음 개요 활동 0 부적격 사유 사유 필요 없음 비고 — 기본 정보 회사 C403 Lead my5tsl0h 담당자 이름 송하준 전화 — 이메일 — 출처 — 소유자 P7 c-own2 my5tsl0h 상태 부적격 등록일 2026-12-27 수정일 2026-12-27 열린 Task 0 ＋ Task  종결된 대상에는 새 Ta
- 통과 Lead: 403 뒤 창에 권한 안내 — 창: 'C403 Lead my5tsl0h' Lead를 재개합니다. ✕ ⚠ 권한이 없습니다. 요청 참조 9a14312307758269f7e7ef7cf65a8d5a 복사 재개 사유 재개하면 접촉중 상태로 돌아갑니다.  기존 담당자가 비활성 상태입니다. 이관 권한이 없어 새 담당자를 고를 수 없습니다. 이관 권한이 있는 사람에게 재개를 요청해 주세요.  새 담당자를 고를 수 없어 재개할 수 없습니다. 취소 재개
- 통과 Lead: 403 뒤 담당자 칸 대신 안내
- 통과 Lead: 조회 권한 없는 후보 → 422 ["ownerUserId:INVALID_CHOICE"]
- 통과 Lead: 422 문구가 창에 보임 — 이 사용자는 Lead를 조회할 수 없어 담당자로 지정할 수 없습니다.
- 통과 Lead: 그사이 바뀜 → 412
- 참고 Lead 412 창 문구: 'C403 Lead my5tsl0h' Lead를 재개합니다. ✕ ⚠ 다른 사용자가 먼저 수정했습니다. 요청 참조 9f56ff491c6a5a4ae17f090b694b544f 복사 최신 내용 불러오기 재개 사유 재개하면 접촉중 상태로 돌아갑니다.  기존 담당자가 비활성 상태입니다. 새 담당자를 골라 주세요.  새 담당자 구성원 선택 P7 c-mgr my5tsl0h · 영업 관리자 P7 c-mgr
- 통과 영업기회: 담당자가 활성일 때는 새 담당자 칸이 없다
- 통과 영업기회: 창을 연 뒤 담당자 비활성 → 409 INACTIVE_ASSIGNEE
- 통과 영업기회: 409 뒤 새 담당자 칸, 비활성 담당자는 후보에 없음
- 통과 영업기회: 새 담당자를 골라 재개 → 200
- 통과 영업기회: 담당자가 바뀜
- 통과 영업기회: 이관 권한 없음 → 안내, 담당자 칸 없음
- 통과 영업기회: 이관 권한 없음 → 재개 버튼 비활성
- 통과 영업기회: 창을 연 뒤 이관 권한 회수 → 403 FORBIDDEN
- 참고 403 뒤 화면 변화: {"dlg":2,"state":["record-open-tasks:empty","reopen-owner-select:ready"],"lost":false,"path":"opportunities"} → {"dlg":2,"state":["record-open-tasks:empty"],"lost":false,"path":"opportunities"}
- 참고 403 뒤 주소 /opportunities/01a2b77a-d52d-764e-baaa-36a8efd8d2bb, 요청: POST /api/v1/opportunities/01a2b77a-d52d-764e-baaa-36a8efd8d2bb/actions/reopen 403 · GET /api/v1/auth/me 200 · GET /api/v1/pipeline-stages 200 · GET /api/v1/lookups/assignable-members 200 · GET /api/v1/quotations 200 · GET /api/v1/tasks 200 · GET /api/v1/opportunities/01a2b77a-d52d-764e-baaa-36a8efd8d2bb 200
- 참고 403 뒤 본문: 영업기회 › O-2026-000002 ‹ › C403 영업기회 my5tsl0h 실패 실패 사유 예산/가격 재개 고객사 C고객 my5tsl0h 담당 P7 c-own4 my5tsl0h 예상 공급가액 — 예상 수주일 — 고객 담당자 — 번호 O-2026-000002 ✓ 자격 확인 ✓ 제안 ✓ 협상 ✕ 실패 2026-12-27 · 예산/가격 개요 활동 0 견적 0 단계 이력 기본 정보 기회명 C403 영업기회 my5tsl0h 번호 O-2026-000002 고객사 C고객 my5tsl0h 고객 담당자 — 예상 공급가액 — 예상 수주일 — 소유
- 통과 영업기회: 403 뒤 창에 권한 안내 — 창: 'C403 영업기회 my5tsl0h' 영업기회를 재개합니다. ✕ ⚠ 권한이 없습니다. 요청 참조 3d474c69c70a90080f934a76c5d2b759 복사  직전 진행 단계 '자격 확인'(으)로 돌아갑니다.  재개 사유 변경 이력에 남습니다.  기존 담당자가 비활성 상태입니다. 이관 권한이 없어 새 담당자를 고를 수 없습니다. 이관 권한이 있는 사람에게 재개를 요청해 주세요.  새 담당자를 고를 수 없어 재개할 수 없습니다. 취소 재개
- 통과 영업기회: 403 뒤 담당자 칸 대신 안내
- 통과 영업기회: 조회 권한 없는 후보 → 422 ["ownerUserId:INVALID_CHOICE"]
- 통과 영업기회: 422 문구가 창에 보임 — 이 사용자는 영업기회를 조회할 수 없어 담당자로 지정할 수 없습니다.
- 통과 영업기회: 그사이 바뀜 → 412
- 참고 영업기회 412 창 문구: 'C403 영업기회 my5tsl0h' 영업기회를 재개합니다. ✕ ⚠ 다른 사용자가 먼저 수정했습니다. 요청 참조 691503dc27dccd18d6bfd802dfa00e23 복사 최신 내용 불러오기  직전 진행 단계 '자격 확인'(으)로 돌아갑니다.  재개 사유 변경 이력에 남습니다.  기존 담당자가 비활성 상태입니다. 새 담당자를 골라 주세요.  새 담당자 구성원 선택 P7 c-mgr my5

실패 0건
