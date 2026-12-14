실행 수: 160 (화면 40 × 모드·폭), 실행 오류 0
상세 ID: {"sweep-dark-detail.json":{"account":"01a27413-3e74-7227-a85c-c55d6515fe0c","contact":"01a2740e-3feb-7136-81e0-9674012f4c39","product":"01a2740f-bc38-757a-a58e-651f0cf3be3e"},"sweep-dark-pass2.json":{"admin":{"account":"01a27413-3e74-7227-a85c-c55d6515fe0c","contact":"01a2740e-3feb-7136-81e0-9674012f4c39","product":"01a2740f-bc38-757a-a58e-651f0cf3be3e"},"mgr":{"account":"01a27413-3e74-7227-a85c-c55d6515fe0c","contact":"01a2740e-3feb-7136-81e0-9674012f4c39","lead":"01a27411-b74b-75eb-9397-08d445208a24","opportunity":"01a27410-55f4-724d-89bf-2db78b7ac5ef","product":"01a2740f-bc38-757a-a58e-651f0cf3be3e","quoteAny":"01a27417-6a0d-773d-9377-495a2c10fab8","quoteDraft":"01a27410-5d58-7361-bbc9-d44d24f6f34e"}},"sweep-dark.json":{},"sweep-light-detail.json":{"account":"01a27413-3e74-7227-a85c-c55d6515fe0c","contact":"01a2740e-3feb-7136-81e0-9674012f4c39","product":"01a2740f-bc38-757a-a58e-651f0cf3be3e"},"sweep-light-pass2.json":{"admin":{"account":"01a27413-3e74-7227-a85c-c55d6515fe0c","contact":"01a2740e-3feb-7136-81e0-9674012f4c39","product":"01a2740f-bc38-757a-a58e-651f0cf3be3e"},"mgr":{"account":"01a27413-3e74-7227-a85c-c55d6515fe0c","contact":"01a2740e-3feb-7136-81e0-9674012f4c39","lead":"01a27411-b74b-75eb-9397-08d445208a24","opportunity":"01a27410-55f4-724d-89bf-2db78b7ac5ef","product":"01a2740f-bc38-757a-a58e-651f0cf3be3e","quoteAny":"01a27417-6a0d-773d-9377-495a2c10fab8","quoteDraft":"01a27410-5d58-7361-bbc9-d44d24f6f34e"}},"sweep-light.json":{}}

## 점검표
| 화면 | 경로(최종) | 라이트 1440 | 라이트 390 | 다크 1440 | 다크 390 |
|---|---|---|---|---|---|
| account-detail | `/accounts/01a27413-3e74-7227-a85c-c55d6515fe0c` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| contact-detail | `/contacts/01a2740e-3feb-7136-81e0-9674012f4c39` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| product-detail | `/products/01a2740f-bc38-757a-a58e-651f0cf3be3e` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| home-mgr | `/` | PASS | PASS | PASS | PASS |
| leads | `/leads` | **확인** axe 2 | **확인** axe 2 | PASS | PASS |
| opportunities | `/opportunities` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| tasks | `/tasks` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| activities | `/activities` | PASS | PASS | PASS | PASS |
| quotes | `/quotes` | **확인** axe 6 | **확인** axe 5 | PASS | PASS |
| quote-approvals(대기 1건) | `/quotes/approvals` | PASS | PASS | PASS | PASS |
| admin-integrations | `/admin/integrations` | **확인** axe 3 | **확인** axe 3 | PASS | PASS |
| admin-erp-mapping | `/admin/erp-mapping` | PASS | PASS | PASS | PASS |
| lead-detail | `/leads/01a27411-b74b-75eb-9397-08d445208a24` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| opportunity-detail | `/opportunities/01a27410-55f4-724d-89bf-2db78b7ac5ef` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| quote-detail | `/quotes/01a27417-6a0d-773d-9377-495a2c10fab8` | **확인** axe 2 | **확인** axe 2 | PASS | PASS |
| quote-detail-draft | `/quotes/01a27410-5d58-7361-bbc9-d44d24f6f34e` | **확인** axe 2 | **확인** axe 1 | PASS | PASS |
| login | `/login` | PASS | PASS | PASS | PASS |
| home | `/accounts` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| dashboard | `/dashboard` | PASS | PASS | PASS | PASS |
| leads@admin(권한 없음 상태) | `/leads` | PASS | PASS | PASS | PASS |
| opportunities@admin(권한 없음 상태) | `/opportunities` | PASS | PASS | PASS | PASS |
| accounts | `/accounts` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| accounts-empty | `/accounts` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| accounts-error | `/accounts` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| contacts | `/contacts` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| tasks@admin(권한 없음 상태) | `/tasks` | PASS | PASS | PASS | PASS |
| activities@admin(권한 없음 상태) | `/activities` | PASS | PASS | PASS | PASS |
| quotes@admin(권한 없음 상태) | `/quotes` | PASS | PASS | PASS | PASS |
| quote-approvals | `/quotes/approvals` | PASS | PASS | PASS | PASS |
| products | `/products` | **확인** axe 1 | **확인** axe 1 | PASS | PASS |
| admin-users | `/admin/users` | **확인** axe 6 | **확인** axe 6 | PASS | PASS |
| admin-roles | `/admin/roles` | PASS | PASS | PASS | PASS |
| admin-company | `/admin/company` | PASS | PASS | PASS | PASS |
| admin-codes | `/admin/codes` | **확인** axe 5 | **확인** axe 5 | PASS | PASS |
| admin-pipeline | `/admin/pipeline` | PASS | PASS | PASS | PASS |
| admin-integrations@admin(권한 없음 상태) | `/admin/integrations` | PASS | PASS | PASS | PASS |
| admin-erp-mapping@admin(권한 없음 상태) | `/admin/erp-mapping` | PASS | PASS | PASS | PASS |
| admin-audit-log | `/admin/audit-log` | PASS | PASS | PASS | PASS |
| settings | `/settings` | PASS | PASS | PASS | PASS |
| not-found | `/no-such-page-p5` | PASS | PASS | PASS | PASS |

## axe impact 별
{"serious":76}

## axe 규칙별
| 규칙 | impact | 건수(노드) | 화면(모드·폭) | 요소 예시 |
|---|---|---|---|---|
| `color-contrast` Elements must meet minimum color contrast ratio thresholds | serious | 76 | account-detail(l1440), account-detail(l390), contact-detail(l1440), contact-detail(l390), product-detail(l1440), product-detail(l390), leads(l1440), leads(l390), opportunities(l1440), opportunities(l390), tasks(l1440), tasks(l390), quotes(l1440), quotes(l390), admin-integrations(l1440), admin-integrations(l390), lead-detail(l1440), lead-detail(l390), opportunity-detail(l1440), opportunity-detail(l390), quote-detail(l1440), quote-detail(l390), quote-detail-draft(l1440), quote-detail-draft(l390), home(l1440), home(l390), accounts(l1440), accounts(l390), accounts-empty(l1440), accounts-empty(l390), accounts-error(l1440), accounts-error(l390), contacts(l1440), contacts(l390), products(l1440), products(l390), admin-users(l1440), admin-users(l390), admin-codes(l1440), admin-codes(l390) | `.p-st` — Fix any of the following:   Element has insufficient color contrast of 3.66 (foreground color: #347deb, background color: #eef7fe, font size: 8.3pt (11px), font weight: bold). Expected contrast ratio of 4.5:1 |

## 가로 넘침·밖으로 나간 요소
- 없음

## 실행 오류
- 없음

## 콘솔 오류
- login dark 1440: Failed to load resource: the server responded with a status of 401 (Unauthorized)
- login dark 390: Failed to load resource: the server responded with a status of 401 (Unauthorized)
- accounts-error dark 1440: Failed to load resource: the server responded with a status of 500 (Internal Server Error)
- accounts-error dark 390: Failed to load resource: the server responded with a status of 500 (Internal Server Error)
- login light 1440: Failed to load resource: the server responded with a status of 401 (Unauthorized)
- login light 390: Failed to load resource: the server responded with a status of 401 (Unauthorized)
- accounts-error light 1440: Failed to load resource: the server responded with a status of 500 (Internal Server Error)
- accounts-error light 390: Failed to load resource: the server responded with a status of 500 (Internal Server Error)