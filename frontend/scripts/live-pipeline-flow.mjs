/* global document */
// P6 FE-B1 실서버 브라우저 대조 — 개발 서버(vite, `/api` 프록시)로 **실제 백엔드**에 붙어 한 번 통과한다(수동 실행, CI 아님).
//
//   (백엔드를 띄워 둔다: compose api + 시드 관리자·영업 관리자, CRM_AUTH_ALLOWED_ORIGINS=["http://localhost:5799"])
//   CRM_DEV_API=http://127.0.0.1:18261 CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… CRM_LIVE_DEV_PASSWORD=… npm run live-pipeline-flow
//
// 흐름: 운영 관리자가 단계 추가·수정·키보드 순서·사용 중 단계의 안내·성공/실패 행·비활성 표시 → 영업 관리자의 Kanban·대시보드에 새 단계
//       → 영업 화면이 메뉴·재개 창을 연 채로 있는 동안 관리자가 그 단계를 끔 → 이동 거부(안내, 열 사라짐)·재개 거부(대상 고르기) → 이력 (비활성)
//       → 재활성화·비활성화 → (CRM_REVOKE_CMD가 있으면) 내 admin.pipeline.manage를 뺀 뒤 저장 → 403 → 메뉴 갱신·권한 없음.
// 계약에는 권한을 빼는 API가 없어 CRM_REVOKE_CMD·CRM_RESTORE_CMD(자기 DB에 SQL)를 받는다. 로그인은 역할별 1회.
// 비밀번호는 환경 변수로만 받고 출력하지 않는다. 시드 단계는 바꾸지 않고, 만든 단계는 끈 채 남긴다. 결과: docs/admin-check/live-pipeline-flow.md.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { execSync } from 'node:child_process';
import { checkDisabled } from './disabled-in-page.mjs';
import { hasOverflow } from './overflow-in-page.mjs';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(FRONTEND_DIR, 'docs/admin-check');
const SHOTS = path.join(FRONTEND_DIR, 'docs/screenshots');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(OUT, { recursive: true });

const API = process.env.CRM_DEV_API ?? 'http://127.0.0.1:8000';
process.env.CRM_DEV_API = API;
const ADMIN = process.env.CRM_LIVE_ADMIN_EMAIL;
const ADMIN_PW = process.env.CRM_LIVE_ADMIN_PASSWORD;
const DEV_PW = process.env.CRM_LIVE_DEV_PASSWORD;
const MANAGER = process.env.CRM_LIVE_MANAGER_EMAIL ?? 'sales-manager@example.invalid';
const PORT = Number(process.env.CRM_FLOW_PORT ?? 5799);
if (!ADMIN || !ADMIN_PW || !DEV_PW) throw new Error('CRM_LIVE_ADMIN_EMAIL·CRM_LIVE_ADMIN_PASSWORD·CRM_LIVE_DEV_PASSWORD가 필요하다');

const tag = Date.now().toString(36);
const LABEL = `흐름단계 ${tag}`;
const OPP = `흐름기회 ${tag}`;
const steps = [];
const consoleMsgs = [];
const ok = (m) => steps.push({ ok: true, text: m });
const bad = (m) => steps.push({ ok: false, text: m });
const check = (cond, m) => (cond ? ok(m) : bad(m));

async function newPage(browser, base, email, password, who) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  // 로그인 전 내 정보 조회의 401과 의도한 422(꺼진 단계로 이동·재개)·403(권한을 뺀 뒤 저장)은 브라우저가 한 줄 남긴다 — 그 상태 코드만 건너뛴다
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !/status of (422|403)/.test(m.text()) && !(/status of 401/.test(m.text()) && page.url().includes('/login'))) consoleMsgs.push(`${who} [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleMsgs.push(`${who} [pageerror] ${e.message}`));
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(password);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}

/** 화면 안에서 같은 세션으로 API를 부른다(Origin·쿠키는 브라우저 것) */
const call = (page, method, path_, body, version) =>
  page.evaluate(
    async ({ method, path_, body, version }) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken, ...(method === 'POST' ? { 'Idempotency-Key': crypto.randomUUID() } : {}), ...(version === undefined ? {} : { 'If-Match': `"${version}"` }) };
      const res = await fetch(`/api/v1${path_}`, { method, headers: method === 'GET' ? {} : headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) throw new Error(`${method} ${path_} → ${res.status}`);
      return res.json();
    },
    { method, path_, body, version },
  );

/** 390·719·1440 × 두 테마 캡처 + 가로 넘침 없음 */
async function capture(page, name) {
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1440, 719, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(2, 2);
      check(!(await hasOverflow(page)), `${name} ${theme} ${width}: 가로 넘침 없음`);
      await page.screenshot({ path: path.join(SHOTS, `live-${name}-${theme}-${width}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 900 });
}

const toastHas = (page, text) => page.waitForFunction((t) => document.querySelector('.p-toast')?.textContent?.includes(t), text);
const REJECTED = '선택한 단계를 사용할 수 없게 바뀌었습니다.';

async function main() {
  const server = await createServer({ root: FRONTEND_DIR, logLevel: 'error', server: { port: PORT, strictPort: true, host: 'localhost' } });
  await server.listen();
  const base = `http://localhost:${PORT}`;
  const browser = await chromium.launch();
  try {
    const admin = await newPage(browser, base, ADMIN, ADMIN_PW, 'admin');
    await admin.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
    const rowOf = (label) => admin.locator('tr[data-row-id]', { has: admin.locator(`b:text-is("${label}")`) });
    const order = () => admin.locator('[data-state-region="pipeline-stages"] tbody tr b').allTextContents();

    // ---------------------------------------------------------------- 추가·수정·순서
    await admin.getByRole('button', { name: /단계 추가/ }).click();
    const dlg = admin.getByRole('dialog');
    await dlg.getByLabel(/표시명/).fill(`  ${LABEL}초안  `);
    await dlg.getByRole('button', { name: '저장' }).click();
    await dlg.waitFor({ state: 'detached' });
    check((await rowOf(`${LABEL}초안`).count()) === 1, '추가: 앞뒤 공백을 자른 이름의 행');
    await rowOf(`${LABEL}초안`).locator('[data-action="update"]').click();
    await dlg.getByLabel(/표시명/).fill(LABEL);
    await dlg.getByLabel(/견적 발송 가능/).check();
    await dlg.getByRole('button', { name: '저장' }).click();
    await dlg.waitFor({ state: 'detached' });
    check((await rowOf(LABEL).textContent()).includes('견적 발송 가능'), '수정: 표시명·발송 가능');
    const row = rowOf(LABEL);

    const before = await order();
    await admin.getByRole('button', { name: `${LABEL} 순서 바꾸기` }).focus();
    await admin.keyboard.press('Enter');
    const saved = admin.waitForResponse((r) => r.url().endsWith('/admin/pipeline/stages/order'));
    await admin.getByRole('menuitem', { name: '위로 이동' }).focus();
    await admin.keyboard.press('Enter');
    check((await saved).status() === 200, '순서(키보드): 저장 200');
    check((await order()).indexOf(LABEL) === before.indexOf(LABEL) - 1, '순서(키보드): 한 칸 위');

    // ---------------------------------------------------------------- 영업 쪽 준비
    const manager = await newPage(browser, base, MANAGER, DEV_PW, 'manager');
    const today = await manager.evaluate(() => new Date().toLocaleDateString('sv-SE')); // 대시보드 단계 요약은 예상 수주일 기간으로 거른다
    const account = await call(manager, 'POST', '/accounts', { name: `${OPP} 고객` });
    const oppA = await call(manager, 'POST', '/opportunities', { name: `${OPP} A`, accountId: account.id, expectedCloseDate: today });
    let oppB = await call(manager, 'POST', '/opportunities', { name: `${OPP} B`, accountId: account.id, expectedCloseDate: today });
    const stageId = (await call(manager, 'GET', '/pipeline-stages')).items.find((x) => x.label === LABEL).id;

    // ---------------------------------------------------------------- 사용 중 단계·성공/실패 행·비활성 표시
    await admin.reload({ waitUntil: 'networkidle' });
    const inUse = admin.locator('[data-slot="blocked-reason"][data-reason="STAGE_IN_USE"]').first();
    const inUseText = await inUse.textContent();
    check(/영업기회가 \d+건/.test(inUseText) && inUseText.includes('영업 관리자에게 옮겨 달라고 요청하세요.'), `사용 중 단계: 건수·안내 (${inUseText.trim().slice(0, 60)})`);
    for (const name of ['성공', '실패']) {
      const r = admin.locator('[data-state-region="pipeline-closed"] tr[data-row-id]', { has: admin.locator(`b:text-is("${name}")`) });
      check((await r.locator('[data-slot="blocked-reason"]').count()) === 1 && (await r.locator('[data-action="deactivate"], [data-action="reactivate"]').count()) === 0, `${name} 행: 사유 한 번, 전환 버튼 없음`);
    }
    for (const theme of ['light', 'dark']) {
      await admin.emulateMedia({ colorScheme: theme });
      await checkDisabled(admin, `단계 관리 ${theme}`, bad, ['btn.danger']);
    }
    await capture(admin, 'pipeline-admin');

    // ---------------------------------------------------------------- 새 단계 키: Kanban·대시보드
    await manager.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
    await manager.getByText(LABEL).first().waitFor();
    ok('대시보드: 새 단계가 요약에 있음');
    await call(manager, 'POST', `/opportunities/${oppB.id}/actions/change-stage`, { stageId }, oppB.version);
    oppB = await call(manager, 'GET', `/opportunities/${oppB.id}`);
    await manager.goto(`${base}/opportunities?view=kanban`, { waitUntil: 'networkidle' });
    const column = manager.locator('.c-kcol', { hasText: LABEL });
    await column.waitFor();
    check((await column.textContent()).includes(`${OPP} B`), 'Kanban: 새 단계 열에 카드');
    await column.scrollIntoViewIfNeeded();
    await capture(manager, 'pipeline-kanban');
    const reasons = (await call(manager, 'GET', '/lookups/code-sets/LOSS_REASON/values')).items;
    await call(manager, 'POST', `/opportunities/${oppB.id}/actions/lose`, { lossReasonCode: reasons.find((x) => !x.requiresNote).id }, oppB.version);

    // ---------------------------------------------------------------- 낡은 영업 화면 두 개(Kanban 메뉴·재개 창) → 관리자가 끔
    await manager.reload({ waitUntil: 'networkidle' });
    await column.waitFor();
    const reopen = await manager.context().newPage();
    await reopen.goto(`${base}/opportunities/${oppB.id}`, { waitUntil: 'networkidle' });
    await reopen.getByRole('button', { name: '재개' }).click();
    const reopenDlg = reopen.getByRole('dialog');
    await reopenDlg.locator('[data-slot="reopen-target"]').waitFor();
    await reopenDlg.getByRole('textbox').fill('고객 재검토');
    await manager.bringToFront();
    await manager.getByRole('button', { name: `${OPP} A 이동 메뉴` }).click();
    const item = manager.getByRole('menuitem', { name: new RegExp(`'${LABEL}'`) });
    await item.waitFor();

    await admin.bringToFront();
    await admin.reload({ waitUntil: 'networkidle' });
    await row.locator('[data-action="deactivate"]').click();
    await admin.getByRole('dialog').locator('[data-action="toggle-confirm"]').click();
    await admin.getByRole('dialog').waitFor({ state: 'detached' });
    check((await row.textContent()).includes('비활성'), '비활성화: 관리 화면 표시');

    await manager.bringToFront();
    const rejected = manager.waitForResponse((r) => r.url().includes('/actions/change-stage'));
    await item.click();
    const body = await (await rejected).json();
    check(body.errors?.[0]?.field === 'stageId' && body.errors[0].code === 'INVALID_CHOICE', '낡은 이동: 422 stageId INVALID_CHOICE');
    await toastHas(manager, REJECTED);
    ok('낡은 이동: 안내 문구');
    await column.waitFor({ state: 'detached' });
    ok('낡은 이동: 단계를 다시 읽어 열이 사라짐');
    await manager.getByRole('button', { name: `${OPP} A 이동 메뉴` }).click();
    check((await manager.getByRole('menuitem', { name: new RegExp(`'${LABEL}'`) }).count()) === 0, '이동 선택지에 꺼진 단계 없음');
    await manager.keyboard.press('Escape');

    await reopen.bringToFront();
    const refused = reopen.waitForResponse((r) => r.url().includes('/actions/reopen'));
    await reopenDlg.getByRole('button', { name: '재개' }).click();
    const refusedBody = await (await refused).json();
    check(refusedBody.errors?.[0]?.field === 'targetStageId' && refusedBody.errors[0].code === 'REQUIRED', '낡은 재개: 422 targetStageId REQUIRED');
    const select = reopenDlg.getByRole('combobox');
    await select.waitFor();
    check((await reopenDlg.locator('[data-slot="stage-changed"]').textContent()).includes(REJECTED), '낡은 재개: 창 안 안내');
    const options = await select.locator('option').allTextContents();
    check(!options.includes(LABEL), '재개 선택지에 꺼진 단계 없음');
    check((await reopenDlg.textContent()).includes(`${LABEL} (비활성)`), '재개 창: 직전 단계 이름에 (비활성)');
    await select.selectOption({ index: 1 });
    await reopenDlg.getByRole('button', { name: '재개' }).click();
    await reopenDlg.waitFor({ state: 'detached' });
    ok('낡은 재개: 대상 단계를 골라 재개');
    await reopen.goto(`${base}/opportunities/${oppB.id}?tab=history`, { waitUntil: 'networkidle' });
    await reopen.locator('[data-state-region="opportunity-stage-history"] tbody tr').first().waitFor();
    check((await reopen.locator('[data-state-region="opportunity-stage-history"]').textContent()).includes(`${LABEL} (비활성)`), '이력: (비활성) 표시');
    await reopen.close();
    await manager.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
    check(!(await manager.locator('main').textContent()).includes(LABEL), '대시보드: 꺼진 단계 없음');
    void oppA;

    // ---------------------------------------------------------------- 재활성화 → 다시 비활성화
    await admin.bringToFront();
    for (const action of ['reactivate', 'deactivate']) {
      await row.locator(`[data-action="${action}"]`).click();
      await admin.getByRole('dialog').locator('[data-action="toggle-confirm"]').click();
      await admin.getByRole('dialog').waitFor({ state: 'detached' });
      ok(action === 'reactivate' ? '재활성화' : '다시 비활성화');
    }

    // ---------------------------------------------------------------- 403 뒤 재조회
    if (process.env.CRM_REVOKE_CMD) {
      await row.locator('[data-action="update"]').click();
      await dlg.getByLabel(/표시명/).fill(`${LABEL} 수정`);
      execSync(process.env.CRM_REVOKE_CMD, { stdio: 'ignore' });
      try {
        const denied = admin.waitForResponse((r) => r.request().method() === 'PATCH');
        await dlg.getByRole('button', { name: '저장' }).click();
        check((await denied).status() === 403, '권한을 뺀 뒤 저장: 403');
        await admin.getByText('이 화면을 볼 권한이 없습니다.').waitFor();
        ok('403 뒤 재조회: 권한 없음 안내');
        check((await admin.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '파이프라인 단계' }).count()) === 0, '403 뒤 재조회: 메뉴에서 빠짐');
        await capture(admin, 'pipeline-forbidden');
      } finally {
        execSync(process.env.CRM_RESTORE_CMD, { stdio: 'ignore' });
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }

  check(consoleMsgs.length === 0, `콘솔 오류·경고 ${consoleMsgs.length}건`);
  const failed = steps.filter((s) => !s.ok);
  writeFileSync(
    path.join(OUT, 'live-pipeline-flow.md'),
    ['# 파이프라인 단계 실서버 브라우저 흐름 (P6 FE-B1)', '', `실행 ${new Date().toISOString()} · API ${API}`, '', ...steps.map((s) => `- ${s.ok ? '확인' : '실패'}: ${s.text}`), '', ...consoleMsgs.map((m) => `- ${m}`), ''].join('\n'),
  );
  if (failed.length) {
    console.error(`[live-pipeline-flow] 실패 ${failed.length}건\n` + failed.map((s) => ' - ' + s.text).join('\n'));
    process.exit(1);
  }
  console.log(`[live-pipeline-flow] 통과 — ${steps.length}단계`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
