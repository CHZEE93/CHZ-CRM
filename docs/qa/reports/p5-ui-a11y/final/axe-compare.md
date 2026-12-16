# axe 비교 (최초 9ce112c vs 최종 e5a5137)

| 항목 | 최초 | 최종 |
|---|---|---|
| 실행 수(화면·상태 × 테마 × 폭) | 172 (화면 43) | 168 (화면 42) |
| 실행 오류 | 0 | 0 |
| 문서 가로 넘침·밖으로 나간 요소 | 0 | 0 |
| critical 노드 | 0 | 0 |
| serious 노드 | 90 | 81 |
| moderate 노드 | 0 | 0 |
| minor 노드 | 4 | 0 |

| 규칙 | 최초 노드 | 최종 노드 | 증감 | 최종 화면(모드·폭) |
|---|---|---|---|---|
| `color-contrast` | 86 | 77 | -9 | home(l1440), home(l390), leads(l1440), leads(l390), opportunities(l1440), opportunities(l390), accounts(l1440), accounts(l390), accounts-empty(l1440), accounts-empty(l390), accounts-error(l1440), accounts-error(l390), contacts(l1440), contacts(l390), tasks(l1440), tasks(l390), quotes(l1440), quotes(l390), products(l1440), products(l390), admin-users(l1440), admin-users(l390), admin-codes(l1440), admin-codes(l390), admin-integrations(l1440), admin-integrations(l390), account-detail(l1440), account-detail(l390), contact-detail(l1440), contact-detail(l390), lead-detail(l1440), lead-detail(l390), opportunity-detail(l1440), opportunity-detail(l390), product-detail(l1440), product-detail(l390), quote-detail(l1440), quote-detail-draft(l1440), extra-opportunity-kanban(l1440), extra-account-create-modal(l1440), extra-account-create-modal-errors(l1440), extra-opportunity-kanban(l390), extra-account-create-modal(l390), extra-account-create-modal-errors(l390) |
| `aria-allowed-role` | 4 | 0 | -4 | — |
| `listitem` | 4 | 0 | -4 | — |
| `scrollable-region-focusable` | 0 | 4 | 4 | quote-detail(d390), quote-detail-draft(d390), quote-detail(l390), quote-detail-draft(l390) |

대비 위반 예시 노드의 대비값 분포(규칙당 예시 최대 3개만 저장 — 비율 경향 확인용):

| 대비 | 최초 예시 | 최종 예시 |
|---|---|---|
| 2.74 | 30 | 28 |
| 2.81 | 12 | 18 |
| 3.66 | 10 | 8 |
| 3.91 | 2 | 1 |
| 4.15 | 4 | 0 |
| 4.27 | 6 | 8 |
| 4.46 | 7 | 4 |

최초에만 있는 화면: quote-approvals(대기 1건)
최종에만 있는 화면: 없음

| 화면 | 최초 노드(4회 합) | 최종 노드(4회 합) |
|---|---|---|
| account-detail | 2 | 4 |
| contact-detail | 2 | 2 |
| product-detail | 2 | 2 |
| leads | 4 | 4 |
| opportunities | 2 | 2 |
| tasks | 2 | 2 |
| quotes | 11 | 5 |
| admin-integrations | 6 | 6 |
| lead-detail | 2 | 2 |
| opportunity-detail | 2 | 2 |
| quote-detail | 4 | 3 |
| quote-detail-draft | 3 | 3 |
| home | 2 | 2 |
| accounts | 2 | 2 |
| accounts-empty | 2 | 2 |
| accounts-error | 2 | 2 |
| contacts | 2 | 2 |
| products | 2 | 2 |
| admin-users | 12 | 12 |
| admin-codes | 10 | 10 |
| extra-opportunity-kanban | 10 | 2 |
| extra-account-create-modal | 4 | 4 |
| extra-account-create-modal-errors | 4 | 4 |
