/* global document */
// P6 FE-B1 실서버 브라우저 대조 — 개발 서버(vite, `/api` 프록시)로 **실제 백엔드**에 붙어 한 번 통과한다(수동 실행, CI 아님).
//
//   (백엔드를 띄워 둔다: compose api + 시드 관리자·영업 관리자, CRM_AUTH_ALLOWED_ORIGINS=["http://localhost:5799"])
//   CRM_DEV_API=http://127.0.0.1:18261 CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… CRM_LIVE_DEV_PASSWORD=… npm run live-pipeline-flow
//
// 흐름: 운영 관리자가 화면에서 단계 추가·키보드 순서 변경 → 영업 관리자의 Kanban에 새 열 → 관리자가 그 단계를 끔(영업 화면은 아직 모름)
//       → 영업 관리자가 카드 메뉴로 그 단계에 옮기기 → 거부 안내 + 열이 사라짐 → 대시보드에 꺼진 단계 없음.
// 비밀번호는 환경 변수로만 받고 출력하지 않는다. 시드 단계는 바꾸지 않고, 만든 단계는 끈 채 남긴다. 결과: docs/admin-check/live-pipeline-flow.md.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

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
  // 의도한 422(꺼진 단계로 이동)는 브라우저가 한 줄 남긴다 — 그 상태 코드만 건너뛴다
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !/status of 422/.test(m.text())) consoleMsgs.push(`${who} [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleMsgs.push(`${who} [pageerror] ${e.message}`));
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(password);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}

/** 영업 관리자 화면 안에서 같은 세션으로 고객사·영업기회를 만든다(Origin·쿠키는 브라우저 것) */
const prepareOpportunity = (page) =>
  page.evaluate(
    async ({ opp }) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const post = async (p, body) => {
        const res = await fetch(`/api/v1${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
        if (!res.ok) throw new Error(`POST ${p} → ${res.status}`);
        return res.json();
      };
      const account = await post('/accounts', { name: `${opp} 고객` });
      await post('/opportunities', { name: opp, accountId: account.id });
    },
    { opp: OPP },
  );

async function main() {
  const server = await createServer({ root: FRONTEND_DIR, logLevel: 'error', server: { port: PORT, strictPort: true, host: 'localhost' } });
  await server.listen();
  const base = `http://localhost:${PORT}`;
  const browser = await chromium.launch();
  try {
    const admin = await newPage(browser, base, ADMIN, ADMIN_PW, 'admin');
    await admin.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
    await admin.getByRole('button', { name: /단계 추가/ }).click();
    const dlg = admin.getByRole('dialog');
    await dlg.getByLabel(/표시명/).fill(`  ${LABEL}  `);
    await dlg.getByRole('button', { name: '저장' }).click();
    await dlg.waitFor({ state: 'detached' });
    const row = admin.locator('tr[data-row-id]', { has: admin.locator(`b:text-is("${LABEL}")`) });
    check((await row.count()) === 1, '단계 추가: 앞뒤 공백을 자른 이름의 행');

    await admin.getByRole('button', { name: `${LABEL} 순서 바꾸기` }).focus();
    await admin.keyboard.press('Enter');
    const saved = admin.waitForResponse((r) => r.url().endsWith('/admin/pipeline/stages/order'));
    await admin.getByRole('menuitem', { name: '위로 이동' }).click();
    check((await saved).status() === 200, '키보드 메뉴로 순서 저장 200');

    const manager = await newPage(browser, base, MANAGER, DEV_PW, 'manager');
    await prepareOpportunity(manager);
    await manager.goto(`${base}/opportunities?view=kanban`, { waitUntil: 'networkidle' });
    const column = manager.locator('.c-kcol', { hasText: LABEL });
    check((await column.count()) === 1, 'Kanban에 새 단계 열');
    await manager.getByRole('button', { name: `${OPP} 이동 메뉴` }).click();
    const item = manager.getByRole('menuitem', { name: new RegExp(`'${LABEL}'`) });
    await item.waitFor();

    // 영업 화면이 메뉴를 연 채로 있는 동안 관리자가 끈다
    await row.locator('[data-action="deactivate"]').click();
    await admin.getByRole('dialog').locator('[data-action="toggle-confirm"]').click();
    await admin.getByRole('dialog').waitFor({ state: 'detached' });
    check((await row.textContent()).includes('비활성'), '관리자 화면: 비활성 표시');

    await item.click();
    await manager.waitForFunction(() => document.querySelector('.p-toast')?.textContent?.includes('선택한 단계를 사용할 수 없게 바뀌었습니다.'));
    ok('영업 화면: 거부 안내');
    await column.waitFor({ state: 'detached' });
    ok('영업 화면: 단계를 다시 읽어 열이 사라짐');
    await manager.screenshot({ path: path.join(SHOTS, 'live-pipeline-kanban-after-deactivate.png') });

    await manager.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
    check(!(await manager.locator('main').textContent()).includes(LABEL), '대시보드: 꺼진 단계는 없음');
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
