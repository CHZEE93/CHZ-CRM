# V2-FE 실서버 브라우저 대조 (개발 프록시 → 실제 백엔드)

- 실행: `npm run live-lead-flow` · 백엔드 http://127.0.0.1:18727 · 결과: **실패 1건**

- ✓ 영업 담당자 로그인(UI) → 셸
- ✓ Lead 목록(실제 응답)
- ✓ 등록: 브라우저리드mxlbj7d6
- ✓ 검색 → 상세(신규): `▶ 전환` 비활성 + 사유, 적격 건너뛰기 불가
- ✓ 접촉 시작 → 적격(진행 바 + 확인 창)
- ✓ 전환: 새 고객·새 담당자·영업기회(예상 금액·기준 통화 고정) → 토스트·전환 칩·읽기 전용
- ✗ **실패** 전환 결과: 고객사 링크 → 고객사 상세, 담당자 링크, 영업기회는 텍스트(O-… 번호): locator.click: Error: strict mode violation: locator('[data-state-region="lead-conversion"]').getByRole('link', { name: /브라우저리드mxlbj7d6/ }) resolved to 2 elements:
- ✓ 콘솔 오류·경고 0건
