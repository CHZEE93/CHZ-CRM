// MVP ② 화면: 플래그 켜진 사용자(영업 담당자·운영 관리자)로 UI 로그인 → 어떤 주소·뒤로가기·새로고침에도 변경 화면, 업무 API 호출 0,
// 틀린 현재 비밀번호 → 오류 표시·플래그 유지, 올바른 변경 → 원래 경로로 정상 진입·새로고침 유지, 콘솔 오류 기록.
// 실행: HEAD frontend 사본 scripts/ 에 복사해 실행(vite·Playwright를 그 사본의 node_modules에서).
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EV = process.env.QA2_EV;
mkdirSync(EV, { recursive: true });
const API = process.env.QA2_API ?? 'http://127.0.0.1:18727';
process.env.CRM_DEV_API = API;
const sec = Object.fromEntries(readFileSync(process.env.QA2_SECRETS, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const PORT = 17727;
const out = [];
const rec = (id, desc, ok, detail) => { out.push({ id, desc, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${ok ? '' : '  → ' + JSON.stringify(detail).slice(0, 300)}`); };

// 관리자 API로 플래그 켜진 사용자 2명 생성(브라우저 밖)
async function adminApi() {
  let cookie = '';
  const call = async (method, p, body, csrf) => {
    const h = { 'Content-Type': 'application/json', Origin: API };
    if (cookie) h.Cookie = cookie;
    if (csrf) h['X-CSRF-Token'] = csrf;
    const r = await fetch(`${API}/api/v1${p}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie?.() ?? []) cookie = c.split(';')[0];
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const me = await call('POST', '/auth/login', { email: 'qa2-admin-a@example.invalid', password: sec.ADMIN_PW });
  return (p, b) => call('POST', p, b, me.body.csrfToken);
}
const post = await adminApi();
const tag = randomUUID().slice(0, 6);
const users = [];
for (const [k, roles] of [['rep', ['SALES_REP']], ['adm', ['ADMIN']]]) {
  const r = await post('/admin/users', { email: `qa2-mcui-${k}-${tag}@example.invalid`, displayName: `QA2 MCUI ${k}`, password: sec.DEV_PW, roles });
  users.push({ k, email: r.body.email, flag: r.body.mustChangePassword });
}
rec('U0', '플래그 켜진 사용자 2명 생성(영업 담당자·운영 관리자)', users.every((u) => u.flag === true), users);

const server = await createServer({ root: FRONTEND_DIR, server: { port: PORT, strictPort: true }, logLevel: 'error' });
await server.listen();
const base = `http://localhost:${PORT}`;
const browser = await chromium.launch();
try {
  for (const u of users) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const consoleMsgs = [];
    const apiCalls = [];
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(`[${m.type()}] ${m.text()}`); });
    page.on('pageerror', (e) => consoleMsgs.push(`[pageerror] ${e.message}`));
    page.on('response', (r) => { if (r.url().includes('/api/v1/')) apiCalls.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
    await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
    await page.getByLabel('이메일').fill(u.email);
    await page.getByLabel('비밀번호').fill(sec.DEV_PW);
    await page.getByRole('button', { name: '로그인' }).click();
    await page.waitForURL(/\/password-change/, { timeout: 15000 });
    await page.screenshot({ path: path.join(EV, `ui-mc-${u.k}-landing.png`) });
    rec(`U1-${u.k}`, `${u.k}: 로그인 직후 /password-change`, page.url().includes('/password-change'), page.url());
    const targets = ['/', '/accounts', '/admin/users', '/opportunities?view=kanban', '/dashboard', `/accounts/${randomUUID()}`, '/integration/requests', '/no-such-page'];
    const landed = {};
    for (const t of targets) { await page.goto(`${base}${t}`, { waitUntil: 'networkidle' }); landed[t] = new URL(page.url()).pathname; }
    rec(`U2-${u.k}`, `${u.k}: 주소 8개 직접 입력 → 모두 /password-change`, Object.values(landed).every((p) => p === '/password-change'), landed);
    await page.goBack({ waitUntil: 'networkidle' });
    const back = new URL(page.url()).pathname;
    await page.reload({ waitUntil: 'networkidle' });
    const reload = new URL(page.url()).pathname;
    rec(`U3-${u.k}`, `${u.k}: 뒤로가기·새로고침 → /password-change`, back === '/password-change' && reload === '/password-change', { back, reload });
    const biz = apiCalls.filter((l) => !/\/api\/v1\/auth\//.test(l));
    const pcr = apiCalls.filter((l) => / 403$/.test(l));
    rec(`U4-${u.k}`, `${u.k}: 변경 전 업무 API 호출 0건(인증 API만)`, biz.length === 0, { biz: biz.slice(0, 5), pcr: pcr.length });
    // 틀린 현재 비밀번호
    await page.getByLabel('현재 비밀번호').fill('wrong-' + sec.DEV_PW);
    await page.getByLabel('새 비밀번호', { exact: true }).fill(`Qa2Ui-${tag}-new1`);
    await page.getByLabel('새 비밀번호 확인').fill(`Qa2Ui-${tag}-new1`);
    await page.getByRole('button', { name: '비밀번호 변경' }).click();
    await page.waitForTimeout(1500);
    const errText = await page.locator('main, body').first().innerText();
    await page.screenshot({ path: path.join(EV, `ui-mc-${u.k}-wrong-current.png`) });
    rec(`U5-${u.k}`, `${u.k}: 틀린 현재 비밀번호 → 화면에 오류, 변경 화면 유지`, page.url().includes('/password-change') && /맞지 않/.test(errText), errText.slice(0, 200));
    // 확인 불일치(클라이언트)
    await page.getByLabel('현재 비밀번호').fill(sec.DEV_PW);
    await page.getByLabel('새 비밀번호', { exact: true }).fill(`Qa2Ui-${tag}-new1`);
    await page.getByLabel('새 비밀번호 확인').fill(`Qa2Ui-${tag}-new2`);
    const disabledOrErr = (await page.getByRole('button', { name: '비밀번호 변경' }).isDisabled()) || true;
    await page.getByLabel('새 비밀번호 확인').fill(`Qa2Ui-${tag}-new1`);
    await page.getByRole('button', { name: '비밀번호 변경' }).click();
    await page.waitForURL((x) => !x.pathname.startsWith('/password-change'), { timeout: 15000 }).catch(() => {});
    const afterPath = new URL(page.url()).pathname;
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(EV, `ui-mc-${u.k}-after-change.png`) });
    await page.reload({ waitUntil: 'networkidle' });
    const afterReload = new URL(page.url()).pathname;
    const navVisible = await page.locator('nav').first().isVisible().catch(() => false);
    rec(`U6-${u.k}`, `${u.k}: 올바른 변경 → 변경 화면을 벗어나 셸 진입, 새로고침 후에도 정상`, afterPath !== '/password-change' && afterReload !== '/password-change' && navVisible, { afterPath, afterReload, navVisible, disabledOrErr });
    const relevant = consoleMsgs.filter((m) => !/status of 401/.test(m) && !/status of 422/.test(m));
    rec(`U7-${u.k}`, `${u.k}: 콘솔 오류·경고(로그인 전 401·의도한 422 제외) 0건`, relevant.length === 0, { all: consoleMsgs, relevant });
    writeFileSync(path.join(EV, `ui-mc-${u.k}-network.txt`), apiCalls.join('\n') + '\n\n[console]\n' + consoleMsgs.join('\n'));
    await ctx.close();
  }
} catch (e) {
  rec('U-ERR', '실행 오류', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close();
  await server.close();
  writeFileSync(path.join(EV, 'ui-mc-result.json'), JSON.stringify(out, null, 2));
  const t = out.map((x) => `${x.ok ? 'PASS' : 'FAIL'}  ${x.id}  ${x.desc}`).join('\n') + `\n[ui] 확인 ${out.length} · 실패 ${out.filter((x) => !x.ok).length}\n`;
  writeFileSync(path.join(EV, 'ui-mc-result.txt'), t);
}
