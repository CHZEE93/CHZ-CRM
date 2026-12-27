/* global document */
// P6 FE-A2 실서버 브라우저 대조 — 개발 서버(vite, `/api` 프록시)로 **실제 백엔드**에 붙어 한 번 통과한다(수동 실행, CI 아님).
//
//   (백엔드를 띄워 둔다: 빈 볼륨의 compose api + 시드 관리자, CRM_AUTH_ALLOWED_ORIGINS=["http://localhost:5798"])
//   CRM_DEV_API=http://127.0.0.1:<port> CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… npm run live-roles-flow
//
// 흐름: 관리자가 화면에서 영업 담당자를 복사 → 새 사용자에게 배정(API) → 그 사용자가 Lead 화면을 봄 →
//       관리자가 편집표에서 Lead 권한을 키보드로 모두 빼고 저장 → 그 사용자의 다음 조회가 403 → 메뉴에서 Lead가 빠짐 →
//       관리자가 영업기회 조회를 기업 전체로 넓힘(확인 창) → 저장 → 사용 중인 역할의 비활성화 잠김 →
//       배정 없는 복사본을 확인 창으로 비활성화 → 재활성화. 시스템 역할의 기본값 복원은 실행하지 않는다.
// 시스템 역할은 복사 원본으로만 쓴다. 비밀번호는 환경 변수·난수로만 다루고 출력하지 않는다. 만든 사용자는 끝에 비활성화한다.
// 결과: docs/admin-check/live-roles-flow.md.
import { chromium } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(FRONTEND_DIR, 'docs/admin-check');
const SHOTS = path.join(FRONTEND_DIR, 'docs/screenshots');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(OUT, { recursive: true });

process.env.CRM_DEV_API ??= 'http://127.0.0.1:8000';
const ADMIN = process.env.CRM_LIVE_ADMIN_EMAIL;
const ADMIN_PW = process.env.CRM_LIVE_ADMIN_PASSWORD;
const PORT = Number(process.env.CRM_FLOW_PORT ?? 5798);
if (!ADMIN || !ADMIN_PW) throw new Error('CRM_LIVE_ADMIN_EMAIL·CRM_LIVE_ADMIN_PASSWORD가 필요하다');

const tag = Date.now().toString(36);
const ROLE = `흐름역할 ${tag}`;
const EMAIL = `flow-role-${tag}@example.invalid`;
const FIRST_PW = randomBytes(12).toString('hex');
const NEXT_PW = randomBytes(12).toString('hex');
const steps = [];
const consoleMsgs = [];
const check = (cond, text) => steps.push({ ok: !!cond, text });

async function newPage(browser, base, email, password, who) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  // 의도한 403(권한을 뺀 뒤의 조회)은 브라우저가 한 줄 남긴다 — 그 상태 코드만 건너뛴다
  page.on('console', (m) => {
    // 로그인 화면이 열릴 때의 /auth/me 401은 의도한 응답이다
    if (/status of 401/.test(m.text()) && /\/auth\/me$/.test(m.location().url)) return;
    if ((m.type() === 'error' || m.type() === 'warning') && !(who === 'member' && /status of 403/.test(m.text()))) consoleMsgs.push(`${who} [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleMsgs.push(`${who} [pageerror] ${e.message}`));
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(password);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}

/** 화면의 세션으로 API를 부른다(Origin·쿠키는 브라우저 것) */
const call = (page, method, p, body, ifMatch) =>
  page.evaluate(
    async ({ method, p, body, ifMatch }) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken };
      if (ifMatch) headers['If-Match'] = ifMatch;
      if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
      const res = await fetch(`/api/v1${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      if (!res.ok) throw new Error(`${method} ${p} → ${res.status}`);
      return res.status === 204 ? null : res.json();
    },
    { method, p, body, ifMatch },
  );

async function main() {
  const server = await createServer({ root: FRONTEND_DIR, logLevel: 'error', server: { port: PORT, strictPort: true, host: 'localhost' } });
  await server.listen();
  const base = `http://localhost:${PORT}`;
  const browser = await chromium.launch();
  let admin;
  let userId;
  try {
    admin = await newPage(browser, base, ADMIN, ADMIN_PW, 'admin');
    await admin.goto(`${base}/admin/roles`, { waitUntil: 'networkidle' });
    await admin.getByRole('link', { name: /^영업 담당자/ }).click();
    await admin.getByRole('button', { name: '이 역할 복사' }).click();
    await admin.getByLabel('새 역할 이름').fill(ROLE);
    await admin.getByRole('button', { name: '만들기' }).click();
    await admin.getByRole('heading', { name: ROLE }).waitFor();
    check(true, '영업 담당자를 복사해 새 역할의 편집표로 이동');

    const roleId = new URL(admin.url()).searchParams.get('role');
    const role = await call(admin, 'GET', `/admin/roles/${roleId}`);
    const created = await call(admin, 'POST', '/admin/users', { email: EMAIL, displayName: `흐름 사용자 ${tag}`, password: FIRST_PW, roles: [role.code] });
    userId = created.id;

    const member = await newPage(browser, base, EMAIL, FIRST_PW, 'member');
    await member.getByLabel('현재 비밀번호').fill(FIRST_PW);
    await member.getByLabel('새 비밀번호', { exact: true }).fill(NEXT_PW);
    await member.getByLabel('새 비밀번호 확인').fill(NEXT_PW);
    await member.getByRole('button', { name: '비밀번호 변경', exact: true }).click();
    await member.waitForURL((u) => u.pathname !== '/password-change');
    await member.goto(`${base}/opportunities`, { waitUntil: 'networkidle' });
    check(await member.getByRole('link', { name: 'Lead', exact: true }).count(), '새 사용자 메뉴에 Lead가 있다');

    // 키보드: 편집표의 Lead 행을 모두 `없음`으로
    // `lead.read`를 빼면 부여가 없던 Lead 행은 선택이 비활성이 된다 — 비활성·이미 `없음`인 칸에는 키를 보내지 않는다
    const leadRows = await admin.locator('tr[data-permission^="lead."]').evaluateAll((trs) => trs.map((tr) => tr.getAttribute('data-permission')));
    for (const permission of leadRows) {
      const select = admin.locator(`tr[data-permission="${permission}"] select`);
      if (!(await select.count()) || !(await select.isEnabled()) || (await select.inputValue()) === '') continue;
      await select.focus();
      await admin.keyboard.press('Home');
      await admin.keyboard.press('Tab');
    }
    await admin.getByRole('button', { name: '권한 저장' }).focus();
    await admin.keyboard.press('Enter');
    await admin.getByText(`'${ROLE}' 역할의 권한을 저장했습니다.`).waitFor();
    await admin.screenshot({ path: path.join(SHOTS, 'live-roles-saved-light-1440.png') });
    check(true, '관리자가 키보드로 Lead 권한을 빼고 저장');

    // 그 사용자는 아직 모른다 — Lead로 가면 서버가 403, 화면이 /auth/me를 다시 읽어 메뉴를 갱신한다
    await member.getByRole('link', { name: 'Lead', exact: true }).click();
    await member.getByText('이 화면을 볼 권한이 없습니다.').waitFor();
    await member.waitForFunction(() => ![...document.querySelectorAll('nav a')].some((a) => a.textContent.trim() === 'Lead'));
    await member.screenshot({ path: path.join(SHOTS, 'live-roles-member-403-light-1440.png') });
    check(true, '다음 요청이 403이고 메뉴에서 Lead가 빠짐');

    // 보고서 조회는 영업기회 조회와 같은 범위여야 한다 — 함께 넓힌다
    await admin.locator('tr[data-permission="opportunity.read"] select').selectOption('COMPANY');
    await admin.locator('tr[data-permission="report.read"] select').selectOption('COMPANY');
    await admin.getByRole('button', { name: '권한 저장' }).click();
    const dialog = admin.getByRole('dialog');
    check(/구성원 1명/.test(await dialog.innerText()), '넓히는 변경은 구성원 수와 함께 확인');
    // 422도 확인 창을 닫으므로 창이 아니라 응답 코드를 본다
    const [saved] = await Promise.all([
      admin.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith(`/admin/roles/${roleId}/permissions`)),
      dialog.getByRole('button', { name: '저장' }).click(),
    ]);
    check(saved.status() === 200, `확인 뒤 저장(${saved.status()})`);
    await dialog.waitFor({ state: 'detached' });

    // 사용 중이면 버튼 단계에서 잠기고 사유가 보인다
    await admin.reload({ waitUntil: 'networkidle' });
    check((await admin.locator('[data-action="deactivate"]').getAttribute('aria-disabled')) === 'true', '사용 중인 역할은 비활성화 잠김');
    check(/구성원 1명에게 배정/.test(await admin.locator('[data-slot="blocked-reason"]').first().innerText()), '사유와 구성원 수');

    await admin.getByRole('button', { name: '이 역할 복사' }).click();
    await admin.getByLabel('새 역할 이름').fill(`${ROLE} 여분`);
    await admin.getByRole('button', { name: '만들기' }).click();
    await admin.getByRole('heading', { name: `${ROLE} 여분` }).waitFor();
    for (const [action, toast] of [
      ['deactivate', '역할을 비활성화했습니다.'],
      ['reactivate', '역할을 다시 사용합니다.'],
    ]) {
      await admin.locator(`[data-action="${action}"]`).click();
      await admin.locator('[data-action="role-action-confirm"]').click();
      await admin.getByText(`'${ROLE} 여분' ${toast}`).waitFor();
      check(true, `확인 창으로 ${action}`);
    }
  } catch (e) {
    check(false, `흐름 중단: ${e.message.split('\n')[0]}`);
  } finally {
    if (admin && userId) {
      const u = await call(admin, 'GET', `/admin/users/${userId}`);
      await call(admin, 'POST', `/admin/users/${userId}/actions/deactivate`, undefined, `"${u.version}"`);
    }
    await browser.close();
    await server.close();
  }
}

await main();
if (consoleMsgs.length) check(false, `콘솔 오류·경고 ${consoleMsgs.length}건: ${consoleMsgs.slice(0, 5).join(' | ')}`);
const failed = steps.filter((s) => !s.ok).length;
writeFileSync(path.join(OUT, 'live-roles-flow.md'), `# live-roles-flow\n\n${steps.map((s) => `- ${s.ok ? '통과' : '**실패**'} ${s.text}`).join('\n')}\n\n실패 ${failed}건\n`);
console.log(`live-roles-flow: ${steps.length}단계, 실패 ${failed}`);
process.exit(failed ? 1 : 0);
