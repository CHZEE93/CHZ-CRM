# P5 최종 묶음 — 전·후 스크린샷

- before: develop 48c421a의 `crm-ext.css` (회색 칩·반려됨 칩 글자 대비, 달력 버튼 초점, 글자 크기 수정 전)
- after: fix/p5-final
- 접두사 없음 = 모의 응답 화면 점검(`npm run *-check`) 산출물, `live-` = 실서버(compose p5finlive) 화면. 칩은 live-integration-*(모의 주문)·live-quotes-*(반려됨), 라이트·다크.
- live-dashboard-bigdata-*: 응답을 큰 값(15자리 금액·긴 단계 이름·9억 건)으로 바꿔 본 대시보드. before 390은 본문 넘침 410, after 0.

- typerem-*: fix/p5-type-remainder. 폼 안 소제목(.c-form-sub-h) 12/700→14/600(섹션 제목), 활동 날짜 머리(.c-act-dayh) 12/700→12/500(라벨·메타 회색). typerem-account-form(고객사 등록 폼, customer-check), typerem-activity-timeline(activity-check), 밝은 테마 1440.
