// MVP+2a 화면: 비밀번호 변경 화면에서 현재 비밀번호를 20회 틀린 뒤 21번째 → 429 안내(문구·남은 시간), 콘솔, 해제 뒤 변경 성공.
// 실행: HEAD frontend 사본 scripts/ 에 복사해 실행(vite·Playwright를 그 사본의 node_modules에서). 출처는 http://localhost:17727.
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
const LOCKED_TEXT = '현재 비밀번호를 여러 번 잘못 입력해 잠시 비밀번호를 변경할 수 없습니다. 잠시 후 다시 시도해 주세요.';
const out = [];
const rec = (id, desc, ok, detail) => { out.push({ id, desc, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${ok ? '' : '  → ' + JSON.stringify(detail).slice(0, 400)}`); };

// 관리자 API로 플래그 켜진 사용자 1명 생성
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
const tag = randomUUID().slice(0, 6);
const cu = await call('POST', '/admin/users', { email: `qa2-thrui-${tag}@example.invalid`, displayName: 'QA2 THR UI', password: sec.DEV_PW, roles: ['SALES_REP'] }, me.body.csrfToken);
rec('V0', '플래그 켜진 사용자 생성', cu.status === 201 && cu.body.mustChangePassword === true, cu.status);
const email = cu.body.email;

const server = await createServer({ root: FRONTEND_DIR, server: { port: PORT, strictPort: true }, logLevel: 'error' });
await server.listen();
const base = `http://localhost:${PORT}`;
const browser = await chromium.launch();
const consoleMsgs = [];
const calls = [];
try {
  for (const width of [1440]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(`[${m.type()}] ${m.text()}`); });
    page.on('pageerror', (e) => consoleMsgs.push(`[pageerror] ${e.message}`));
    page.on('response', (r) => { if (r.url().includes('/api/v1/auth/password')) calls.push({ status: r.status(), retryAfter: r.headers()['retry-after'] ?? null, t: Date.now() }); });
    await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
    await page.getByLabel('이메일').fill(email);
    await page.getByLabel('비밀번호').fill(sec.DEV_PW);
    await page.getByRole('button', { name: '로그인' }).click();
    await page.waitForURL(/\/password-change/, { timeout: 15000 });
    const submit = async (cur, nw) => {
      const before = calls.length;
      await page.getByLabel('현재 비밀번호').fill(cur);
      await page.getByLabel('새 비밀번호', { exact: true }).fill(nw);
      await page.getByLabel('새 비밀번호 확인').fill(nw);
      await page.getByRole('button', { name: '비밀번호 변경' }).click();
      for (let i = 0; i < 100 && calls.length === before; i++) await page.waitForTimeout(100);
      await page.waitForLoadState('networkidle');
      return calls[calls.length - 1];
    };
    const statuses = [];
    for (let i = 1; i <= 20; i++) statuses.push((await submit(`Qa2Ui-wrong-${i}-xx`, `Qa2Ui-${tag}-new-ok`))?.status);
    const wrongText = await page.locator('main').first().innerText();
    rec('V1', '화면에서 20회 틀림: 모두 422, 오류 "맞지 않습니다" 표시, 429 안내 없음', statuses.every((s) => s === 422) && /맞지 않/.test(wrongText) && !wrongText.includes(LOCKED_TEXT), { statuses });
    const r21 = await submit(sec.DEV_PW, `Qa2Ui-${tag}-new-ok`);
    const lockedAt = r21?.t ?? Date.now();
    await page.waitForTimeout(1200);
    const txt = await page.locator('main').first().innerText();
    const alerts = await page.locator('[role="alert"]').allInnerTexts();
    const status = await page.locator('.c-login-retry[role="status"]').allInnerTexts();
    const fields = await Promise.all(['현재 비밀번호', '새 비밀번호', '새 비밀번호 확인'].map((l) => page.getByLabel(l, { exact: true }).inputValue()));
    await page.screenshot({ path: path.join(EV, `pw-throttle-ui-429-${width}.png`) });
    rec('V2', '21번째(올바른 현재 비밀번호) → 서버 429, 화면에 비밀번호 변경 전용 잠금 문구', r21?.status === 429 && txt.includes(LOCKED_TEXT), { status: r21?.status, ra: r21?.retryAfter, alerts });
    rec('V3', '잠금 문구는 배너 하나(로그인 잠금 문구·전역 rate-limited 문구 겹침 없음)', alerts.filter((a) => a.includes(LOCKED_TEXT)).length === 1 && !/로그인/.test(alerts.join(' ')), alerts);
    rec('V4', '남은 시간 안내(role=status) 표시', status.length === 1 && /\d/.test(status[0]), status);
    rec('V5', '429 뒤 비밀번호 칸 비움, 변경 화면 유지', fields.every((v) => v === '') && page.url().includes('/password-change'), { url: page.url(), emptied: fields.map((v) => v === '') });
    await page.waitForTimeout(3000);
    const status2 = await page.locator('.c-login-retry[role="status"]').allInnerTexts();
    rec('V6', '남은 시간이 줄어든다(3초 뒤 다시 읽음)', status2[0] !== status[0], { before: status, after: status2 });
    // 해제 뒤 변경
    const wait = lockedAt + 62000 - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    const after = await submit(sec.DEV_PW, `Qa2Ui-${tag}-new-ok`);
    await page.waitForURL((x) => !x.pathname.startsWith('/password-change'), { timeout: 15000 }).catch(() => {});
    await page.screenshot({ path: path.join(EV, `pw-throttle-ui-after-unlock-${width}.png`) });
    rec('V7', '잠금 약 62초 뒤 올바른 변경 → 204, 변경 화면을 벗어난다', after?.status === 204 && !page.url().includes('/password-change'), { status: after?.status, url: page.url() });
    await ctx.close();
  }
  const relevant = consoleMsgs.filter((m) => !/status of 401/.test(m) && !/status of 422/.test(m) && !/status of 429/.test(m));
  rec('V8', '콘솔 오류·경고(로그인 전 401·의도한 422·429 리소스 줄 제외) 0건', relevant.length === 0, { all: consoleMsgs.length, relevant });
} catch (e) {
  rec('V-ERR', '실행 오류', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close();
  await server.close();
  writeFileSync(path.join(EV, 'pw-throttle-ui-result.json'), JSON.stringify({ out, console: consoleMsgs, calls: calls.map(({ status, retryAfter }) => ({ status, retryAfter })) }, null, 2));
  console.log(`\n[ui] 확인 ${out.length} · 실패 ${out.filter((o) => !o.ok).length}`);
}
