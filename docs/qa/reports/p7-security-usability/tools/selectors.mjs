// 화면 선택자 한곳 — task/P7-FE-1 5ca817c의 코드를 읽어 정했다. 최종 HEAD에서 달라지면 이 파일만 고친다(RUNBOOK §7).
export const S = {
  expiredForm: '[data-slot="session-expired-form"]', // 가림 위 로그인 창
  sessionCheck: '[data-slot="session-check"]', // 로그인 상태를 확인하지 못했습니다
  recheck: '[data-action="recheck"]',
  covered: '[data-covered]',
  unsettled: '[data-state-region="session"]', // 다른 창에서 로그인이 계속 바뀜
  loginRetry: '[data-slot="login-retry"]',
  navLogout: '.c-nav-btn[data-action="logout"]',
  menuLogout: '.p-menu-item[data-action="logout"]',
  update: '[data-action="update"]',
  inputLost: '[data-slot="input-lost"]',
  notFound: '[data-error="not-found"]',
  forbidden: '[data-error="forbidden"]',
  reopenOwner: '[data-slot="reopen-owner"]',
  permSelect: (p) => `tr[data-permission="${p}"] select`,
  savePerms: '[data-action="update-permissions"]',
  restoreDefaults: '[data-action="restore-defaults"]',
  warnings: '[data-slot="ownership-warnings"]',
  saveLines: '[data-action="save-lines"]',
  saveCompany: '[data-action="save-company"]',
  auditRow: 'tr[data-row-id]',
  loadMore: '[data-action="load-more"]',
  search: '[data-filter="q"]',
};
export const TEXT = {
  covered: '보안을 위해 화면을 가렸습니다. 다시 로그인하면 이어서 할 수 있습니다.',
  unknown: '로그인 상태를 확인하지 못했습니다',
  badLogin: '이메일 또는 비밀번호가 올바르지 않습니다.',
  leave: '이 화면을 떠나면 입력한 내용이 사라집니다.',
  lost: '입력하던 내용은 저장되지 않았습니다.',
  gone: '찾을 수 없습니다. 삭제되었거나 접근할 수 없습니다.',
  restricted: '접근 권한이 없는 거래',
  reopen: '기존 담당자가 비활성 상태입니다. 새 담당자를 골라 주세요.',
  noTransfer: '이관 권한이 없어 새 담당자를 고를 수 없습니다.',
  email: '이 이메일로는 등록할 수 없습니다. 이메일을 확인해 주세요.',
  later: '잠시 후 다시 시도해 주세요.',
  conflict: '다른 사용자가 먼저 수정했습니다.',
  product: 'CHZ CRM',
};
export const dialog = (p) => p.getByRole('dialog').last();
export const userButton = (p) => p.getByRole('button', { name: /^사용자 메뉴/ }).first();
/** 행위 버튼. 보조 메뉴(더보기)로 접힌 행위에는 data-action이 없어 이름으로 누른다 */
export async function doAction(p, action, label) {
  const b = p.locator(`[data-action="${action}"]`).first();
  if (await b.isVisible().catch(() => false)) return b.click();
  await p.locator('[data-focus-key="act-more"]').first().click();
  await p.getByRole('menuitem', { name: label }).first().click();
}
