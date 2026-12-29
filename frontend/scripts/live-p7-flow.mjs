/* global document, window, location, history, getComputedStyle, requestAnimationFrame */
// P7 실서버 브라우저 대조 — 개발 서버(vite, `/api` 프록시)와 운영 빌드(뒤로 가기 캐시 확인)로 **실제 백엔드**에 붙는다(수동 실행, CI 아님).
//
//   (백엔드: 빈 볼륨의 자기 compose 프로젝트 api. CRM_SESSION_IDLE_TIMEOUT_MINUTES=2, CRM_LOGIN_IP_MAX_ATTEMPTS=300,
//    provisioning admin 두 번 — ci-admin@ / b-admin@ (서로 다른 기업))
//   CRM_DEV_API=http://127.0.0.1:<port> CRM_FLOW_PASSWORD=… npm run live-p7-flow -- [a b c e f g h w p6 d]
//
// 비밀번호는 환경 변수로만 받고 출력하지 않는다. 데이터는 전부 가상. 결과: docs/admin-check/live-p7-flow-<항목>.md.
import { chromium } from '@playwright/test';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer } from 'vite';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(FRONTEND_DIR, 'docs/admin-check');
mkdirSync(OUT, { recursive: true });

process.env.CRM_DEV_API ??= 'http://127.0.0.1:8000';
const API = new URL(process.env.CRM_DEV_API);
const PW = process.env.CRM_FLOW_PASSWORD;
if (!PW) throw new Error('CRM_FLOW_PASSWORD가 필요하다');
const ADMIN = 'ci-admin@example.invalid';
const ADMIN_B = 'b-admin@example.invalid';
const PORT = Number(process.env.CRM_FLOW_PORT ?? 5798);
const tag = Date.now().toString(36);
const RESTRICTED = '접근 권한이 없는 거래';

let section = '';
let steps = [];
let failedTotal = 0;
const check = (cond, text) => {
  steps.push({ ok: !!cond, text });
  console.log(`${cond ? 'ok  ' : 'FAIL'} [${section}] ${text}`);
};
const note = (text) => {
  steps.push({ ok: true, note: true, text });
  console.log(`note [${section}] ${text}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toTimeString().slice(0, 8);

let browser;
let base;
const contexts = [];
const pageErrors = [];
// 실패 때 남기는 것: 항목의 /api 요청·응답(방식·경로·상태만 — 본문·머리글은 적지 않는다)과 막혔거나 늦은 제출의 버튼 상태
let traffic = [];
let submitFailures = [];
const RESPONSE_MS = 12000;

function watchTraffic(page, n) {
  const log = (kind, r, more = '') => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/api/')) traffic.push(`${new Date().toISOString().slice(11, 23)} 창${n} ${kind} ${r.method()} ${p}${more}`);
  };
  page.on('request', (r) => log('보냄', r));
  page.on('response', (res) => log('받음', res.request(), ` ${res.status()}`));
  page.on('requestfailed', (r) => log('실패', r, ` ${r.failure()?.errorText ?? ''}`));
}

/** 제출 클릭과 응답 대기를 나눈다 — 클릭이 막힌 것과 응답이 늦은 것이 다른 메시지로 나온다 */
async function submitAndWait(page, button, match, what) {
  const response = page.waitForResponse(match, { timeout: 0 });
  response.catch(() => {});
  const fail = async (reason) => {
    const state = await button
      .evaluate((b) => ({ disabled: b.disabled, reason: (b.closest('[role="dialog"], form') ?? document).querySelector('[data-slot="submit-reason"]')?.textContent ?? '' }), null, { timeout: 1000 })
      .catch(() => null);
    const detail = state ? `버튼 disabled=${state.disabled}, 사유 줄 "${state.reason}"` : '버튼을 읽지 못함(화면에 없음)';
    submitFailures.push(`${what}: ${reason} — ${detail}`);
    throw new Error(`${what}: ${reason} — ${detail}`);
  };
  try {
    await button.click();
  } catch (e) {
    // 무엇이 클릭을 막았는지는 Playwright의 호출 기록에만 있다
    traffic.push(e.message);
    await fail(`제출 클릭이 막힘(${e.message.split('\n')[0]})`);
  }
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('late')), RESPONSE_MS);
  });
  try {
    return await Promise.race([response, late]);
  } catch (e) {
    return await fail(e.message === 'late' ? `응답이 늦음(클릭 뒤 ${RESPONSE_MS / 1000}초 안에 없음)` : `응답 대기 실패(${e.message.split('\n')[0]})`);
  } finally {
    clearTimeout(timer);
  }
}

async function newContext() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  ctx.setDefaultTimeout(12000);
  contexts.push(ctx);
  const n = contexts.length;
  ctx.on('page', (p) => {
    p.on('pageerror', (e) => pageErrors.push(`[${section}] ${e.message}`));
    watchTraffic(p, n);
  });
  return ctx;
}

async function signIn(page, email, at = base) {
  await page.goto(`${at}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(PW);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle');
}

async function userPage(email, at = base) {
  const page = await (await newContext()).newPage();
  await signIn(page, email, at);
  return page;
}

/** 화면의 세션으로 API를 부른다(Origin·쿠키는 브라우저 것). 행위는 `from`의 현재 ETag를 If-Match로 */
async function api(page, method, p, body, from) {
  const res = await page.evaluate(
    async ([method, p, body, from]) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const headers = { 'Content-Type': 'application/json' };
      if (me.csrfToken) headers['X-CSRF-Token'] = me.csrfToken;
      if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
      // `from`이 따옴표로 시작하면 그 값이 ETag다(단건 GET이 없는 매핑)
      if (from) headers['If-Match'] = from.startsWith('"') ? from : (await fetch(`/api/v1${from}`)).headers.get('ETag');
      const r = await fetch(`/api/v1${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [method, p, body, from],
  );
  return res;
}
async function ok(page, method, p, body, from) {
  const r = await api(page, method, p, body, from);
  if (r.status >= 300) throw new Error(`${method} ${p} → ${r.status} ${r.body?.code ?? ''} ${JSON.stringify(r.body?.errors ?? '')}`);
  return r.body;
}

let admin;
async function adminPage() {
  admin ??= await userPage(ADMIN);
  return admin;
}

/** 사용자를 만들고 첫 비밀번호 변경까지 마친다. 최종 비밀번호는 PW */
async function makeUser(key, roles) {
  const a = await adminPage();
  const email = `p7-${key}-${tag}@example.invalid`;
  const name = `P7 ${key} ${tag}`;
  const first = `${PW}-first`;
  const u = await ok(a, 'POST', '/admin/users', { email, displayName: name, password: first, roles });
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto(`${base}/login`);
  const status = await p.evaluate(
    async ([email, first, next]) => {
      const json = { 'Content-Type': 'application/json' };
      const login = await fetch('/api/v1/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ email, password: first }) });
      if (!login.ok) return `login ${login.status}`;
      const me = await (await fetch('/api/v1/auth/me')).json();
      const r = await fetch('/api/v1/auth/password', { method: 'POST', headers: { ...json, 'X-CSRF-Token': me.csrfToken }, body: JSON.stringify({ currentPassword: first, newPassword: next }) });
      return r.status;
    },
    [email, first, PW],
  );
  await ctx.close();
  if (status !== 204 && status !== 200) throw new Error(`비밀번호 변경 ${status}`);
  return { id: u.id, email, name };
}

/** 시스템 역할을 복사해 주어진 권한을 뺀 역할 */
async function customRole(label, sourceCode, without = []) {
  const a = await adminPage();
  const roles = (await ok(a, 'GET', '/admin/roles')).items;
  const src = roles.find((r) => r.code === sourceCode);
  const made = await ok(a, 'POST', '/admin/roles', { name: `${label} ${tag}`, sourceRoleId: src.id });
  if (without.length) await removePermissions(made.id, without);
  return made;
}
async function removePermissions(roleId, without) {
  const a = await adminPage();
  const d = await ok(a, 'GET', `/admin/roles/${roleId}`);
  const permissions = d.permissions.filter((r) => r.editable && !without.some((w) => r.permission === w || (w.endsWith('.') && r.permission.startsWith(w)))).flatMap((r) => r.grants.map((g) => ({ permission: r.permission, scope: g.scope })));
  return ok(a, 'PUT', `/admin/roles/${roleId}/permissions`, { permissions }, `/admin/roles/${roleId}`);
}

async function codeValue(page, set) {
  return (await ok(page, 'GET', `/lookups/code-sets/${set}/values`)).items.find((x) => !x.requiresNote).id;
}
async function closedLead(page, name, ownerUserId) {
  const l = await ok(page, 'POST', '/leads', { companyName: name, contactName: '송하준', ownerUserId });
  await ok(page, 'POST', `/leads/${l.id}/actions/disqualify`, { reasonCode: await codeValue(page, 'DISQUALIFY_REASON') }, `/leads/${l.id}`);
  return l.id;
}
async function lostOpportunity(page, accountId, name, ownerUserId) {
  const o = await ok(page, 'POST', '/opportunities', { accountId, name, ownerUserId });
  await ok(page, 'POST', `/opportunities/${o.id}/actions/lose`, { lossReasonCode: await codeValue(page, 'LOSS_REASON') }, `/opportunities/${o.id}`);
  return o.id;
}
async function deactivate(userId) {
  const a = await adminPage();
  await ok(a, 'POST', `/admin/users/${userId}/actions/deactivate`, undefined, `/admin/users/${userId}`);
}
async function setRoles(userId, roles) {
  const a = await adminPage();
  return ok(a, 'PUT', `/admin/users/${userId}/roles`, { roles }, `/admin/users/${userId}`);
}

async function logoutUi(page) {
  await page.getByRole('button', { name: /^사용자 메뉴/ }).first().click();
  await page.locator('.p-menu-item[data-action="logout"]').click();
  await page.waitForURL((u) => u.pathname.startsWith('/login'));
}

async function openMemo(page, accountId, text) {
  await page.goto(`${base}/accounts/${accountId}`, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: /^활동/ }).click();
  await page.getByRole('button', { name: '＋ 활동 기록' }).click();
  const dlg = page.getByRole('dialog', { name: '활동을 기록합니다.' });
  await dlg.getByRole('radio', { name: '메모' }).click();
  await dlg.getByLabel(/내용/).fill(text);
  return dlg;
}

// ================================================================ A 자동 만료 (P7 §2)
async function sectionA() {
  const user = await makeUser('a', ['SALES_REP']);
  // 비밀번호를 바꿔야 하는 사용자: 칸을 채워 둔 채 둔다(아래 본 흐름이 도는 동안 유휴 만료) — 끝에서 확인한다
  const a = await adminPage();
  const pwEmail = `p7-a-pw-${tag}@example.invalid`;
  await ok(a, 'POST', '/admin/users', { email: pwEmail, displayName: `P7 a-pw ${tag}`, password: `${PW}-first`, roles: ['SALES_REP'] });
  const pw = await (await newContext()).newPage();
  const pwCalls = [];
  let pwLeftAt = 0;
  pw.on('request', (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/api/')) pwCalls.push({ at: Date.now(), method: r.method(), path: p, background: r.headers()['x-background-request'] === '1' });
  });
  await pw.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await pw.getByLabel('이메일').fill(pwEmail);
  await pw.getByLabel('비밀번호').fill(`${PW}-first`);
  await pw.getByRole('button', { name: '로그인' }).click();
  await pw.waitForURL((u) => u.pathname === '/password-change');
  await pw.getByLabel('현재 비밀번호').fill(`${PW}-first`);
  await pw.getByLabel('새 비밀번호', { exact: true }).fill(`${PW}-typed`);
  const pwTypedAt = Date.now();
  pw.on('framenavigated', (fr) => {
    if (fr === pw.mainFrame() && new URL(fr.url()).pathname === '/login') pwLeftAt ||= Date.now();
  });
  const ctx = await newContext();
  const page = await ctx.newPage();
  const calls = [];
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/api/')) calls.push({ at: Date.now(), method: r.method(), path: p, background: r.headers()['x-background-request'] === '1' });
  });
  await signIn(page, user.email);
  const acc = await ok(page, 'POST', '/accounts', { name: `A고객 ${tag}` });
  const dlg = await openMemo(page, acc.id, '만료 뒤에도 남아야 하는 글');
  const box = dlg.getByLabel(/내용/);
  const covered = () => page.locator('[data-slot="session-expired-form"]').count();

  // 1) 글을 쓰는 동안(유휴 2분을 넘겨 3분 30초) 가려지지 않는다
  const t0 = Date.now();
  await box.focus();
  await page.keyboard.press('End');
  let typed = '';
  let coveredWhileTyping = 0;
  while (Date.now() - t0 < 210_000) {
    await page.keyboard.type('.');
    typed += '.';
    await sleep(15_000);
    coveredWhileTyping += await covered();
  }
  const stopped = Date.now();
  const extended = calls.filter((c) => c.at >= t0 && c.path.endsWith('/auth/me') && !c.background);
  check(coveredWhileTyping === 0, `글을 쓰는 3분 30초 동안(유휴 2분) 가려지지 않음`);
  check(extended.length >= 1, `그동안 연장 요청(/auth/me, 일반) ${extended.length}건`);

  // 2) 입력을 멈춘다. 프레임마다: 만료 창이 있는 프레임에서 앱 영역이 보이면 센다
  await page.evaluate(() => {
    window.__cover = { frames: 0, visible: 0, firstAt: 0, title: '' };
    const look = () => {
      if (document.querySelector('[data-slot="session-expired-form"]')) {
        const s = window.__cover;
        s.frames += 1;
        s.firstAt ||= Date.now();
        s.title = document.title;
        const app = [...document.body.children].filter((el) => !el.hasAttribute('data-over-cover') && el.tagName !== 'SCRIPT');
        if (app.some((el) => [el, ...el.querySelectorAll('input,textarea,h1,h2,td')].some((n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden'))) s.visible += 1;
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  // 창 복귀 흉내(배경 재조회)를 30초마다 — 유휴를 늘리면 만료가 오지 않는다
  const limit = stopped + 9 * 60_000;
  let lastPoke = Date.now();
  while (Date.now() < limit && (await covered()) === 0) {
    await sleep(2000);
    if (Date.now() - lastPoke >= 30_000) {
      lastPoke = Date.now();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    }
  }
  await sleep(1500);
  const seen = await page.evaluate(() => window.__cover);
  check(seen.frames > 0, `입력을 멈춘 뒤 만료 창이 뜸(${seen.frames ? Math.round((seen.firstAt - stopped) / 1000) : '-'}초 뒤)`);
  const before = calls.filter((c) => c.at < seen.firstAt && !c.background);
  const lastNormal = before.at(-1);
  const backgroundSeen = calls.filter((c) => c.at > stopped && c.at < seen.firstAt && c.background).length;
  const gap = lastNormal ? (seen.firstAt - lastNormal.at) / 1000 : NaN;
  check(backgroundSeen >= 1, `멈춘 뒤 배경 표시 요청 ${backgroundSeen}건이 나감`);
  check(gap >= 115 && gap <= 127, `마지막 일반 요청(${lastNormal?.path}, 멈춘 지 ${lastNormal ? Math.round((lastNormal.at - stopped) / 1000) : '-'}초) → 가림 ${gap.toFixed(1)}초 (유휴 120초: 배경 요청이 늘리지 않음)`);
  check(seen.visible === 0, `만료 창이 있는 ${seen.frames}프레임 중 앱 내용이 보인 프레임 ${seen.visible}`);
  check(seen.title === 'CHZ CRM', `가린 동안 문서 제목: ${seen.title}`);
  // 서버도 만료로 본다
  const serverStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/me', { headers: { 'X-Background-Request': '1' } })).status);
  check(serverStatus === 401, `가려진 시점의 서버 /auth/me = ${serverStatus}`);

  // 3) 같은 사용자로 로그인하면 입력이 남는다
  const form = page.locator('[data-slot="session-expired-form"]');
  await form.getByLabel('비밀번호').fill(PW);
  await form.getByRole('button', { name: '로그인', exact: true }).click();
  await form.waitFor({ state: 'detached' });
  const value = await box.inputValue();
  check(value === `만료 뒤에도 남아야 하는 글${typed}`, `같은 사용자 로그인 뒤 입력 그대로(${value.length}자)`);
  await dlg.getByRole('button', { name: '기록' }).click();
  await dlg.waitFor({ state: 'detached' });
  check(true, '남은 입력을 새 세션으로 저장 성공');

  // 비밀번호 변경 화면의 만료
  const until = Date.now() + 9 * 60_000;
  while (Date.now() < until && new URL(pw.url()).pathname !== '/login') await sleep(2000);
  await sleep(1000);
  const sent = pwCalls.filter((c) => c.method === 'POST' && c.path.endsWith('/auth/password')).length;
  const values = () => pw.evaluate(() => [...document.querySelectorAll('input[type="password"]')].map((i) => i.value).filter(Boolean).length);
  check(new URL(pw.url()).pathname === '/login' && sent === 0, `비밀번호 변경 화면: 제출 없이(${sent}건) 만료되어 /login (입력한 지 ${pwLeftAt ? Math.round((pwLeftAt - pwTypedAt) / 1000) : '-'}초 뒤)`);
  const lastNormalPw = pwCalls.filter((c) => !c.background && (!pwLeftAt || c.at < pwLeftAt)).at(-1);
  note(`비밀번호 화면의 마지막 일반 요청 ${lastNormalPw?.path} → /login ${lastNormalPw && pwLeftAt ? ((pwLeftAt - lastNormalPw.at) / 1000).toFixed(1) : '-'}초`);
  check((await pw.locator('[data-slot="session-expired-form"]').count()) === 0 && (await values()) === 0, '로그인 창으로 가리지 않고, 남은 비밀번호 값 0');
  await pw.goBack().catch(() => {});
  await sleep(1500);
  check((await pw.locator('[data-slot="password-change-form"]').count()) === 0 && (await values()) === 0, `뒤로 가기에도 비밀번호 변경 화면·값 없음(${new URL(pw.url()).pathname})`);
}

// ================================================================ B 다른 탭 전환 (P7 §1)
async function sectionB() {
  const one = await makeUser('b1', ['SALES_REP']);
  const two = await makeUser('b2', ['SALES_REP']);
  const ctx = await newContext();
  const login = await ctx.newPage(); // 로그인 화면을 띄워 둘 탭
  const tab1 = await ctx.newPage();
  await signIn(tab1, one.email);
  const acc = await ok(tab1, 'POST', '/accounts', { name: `B비밀고객 ${tag}` });
  const SECRET = `B이전입력 ${tag}`;
  const SEARCH = `B검색어${tag}`;
  const leftovers = async () => {
    const html = await tab1.content();
    const values = await tab1.evaluate(() => [...document.querySelectorAll('input,textarea')].map((i) => i.value).join('|'));
    const title = await tab1.title();
    return [SECRET, SEARCH, acc.name].filter((s) => html.includes(s) || values.includes(s) || title.includes(s) || tab1.url().includes(encodeURIComponent(s)));
  };
  /** 다른 탭에서 로그인 화면으로 로그인한다(쿠키를 지워 로그인 화면을 연다 — 저장소의 표시는 남는다) */
  const otherTab = async (email) => {
    await ctx.clearCookies();
    await signIn(login, email);
  };

  // 같은 사용자 재로그인: 화면·입력이 남고 새 CSRF 토큰으로 저장된다
  const first = await openMemo(tab1, acc.id, SECRET);
  await otherTab(one.email);
  await tab1.bringToFront();
  await sleep(1500);
  check((await first.count()) === 1 && (await first.getByLabel(/내용/).inputValue()) === SECRET, '같은 사용자의 새 로그인: 다른 탭의 창·입력이 그대로');
  const saved = await submitAndWait(tab1, first.getByRole('button', { name: '기록' }), (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/activities'), '활동 기록');
  check(saved.status() === 201, `이어서 저장(새 세션) → ${saved.status()}`);
  await first.waitFor({ state: 'detached' });

  for (const [label, email] of [
    ['다른 사용자', two.email],
    ['다른 기업', ADMIN_B],
  ]) {
    await otherTab(one.email);
    await tab1.goto(`${base}/leads?q=${encodeURIComponent(SEARCH)}`, { waitUntil: 'networkidle' });
    await openMemo(tab1, acc.id, SECRET);
    const nav = [];
    const onNav = (fr) => fr === tab1.mainFrame() && nav.push(new URL(fr.url()).pathname);
    tab1.on('framenavigated', onNav);
    await otherTab(email);
    await sleep(2500);
    const landing = new URL(login.url()).pathname;
    // 비교 기준: 저장소가 빈 새 창에서 같은 사용자가 로그인했을 때의 첫 화면
    const fresh = await userPage(email);
    await sleep(2500);
    note(`${label}: 새 창 첫 로그인의 도착 ${new URL(fresh.url()).pathname}, 로그인 탭 ${landing}, 메뉴 ${(await fresh.locator('nav a').allInnerTexts()).join('·')}`);
    await fresh.goto(`${base}/`, { waitUntil: 'networkidle' });
    await sleep(2500);
    note(`${label}: 새 창에서 주소 / 를 직접 열면 ${new URL(fresh.url()).pathname}`);
    await fresh.context().close();
    await tab1.bringToFront();
    await tab1.waitForFunction((n) => !document.title.includes(n) && !document.body.textContent.includes(n) && !document.querySelector('[role="dialog"]'), acc.name).catch(() => {});
    await tab1.waitForLoadState('networkidle');
    const left = await leftovers();
    tab1.off('framenavigated', onNav);
    note(`${label}: 다른 탭의 이동 ${nav.join(' → ')}`);
    const who = await tab1.getByRole('button', { name: /^사용자 메뉴/ }).first().getAttribute('aria-label').catch(() => '');
    check(left.length === 0, `${label} 로그인: 다른 탭에 이전 내용·입력·검색어 없음${left.length ? ` (남음: ${left.join(', ')})` : ''}`);
    check(new URL(tab1.url()).pathname === landing, `${label} 로그인: 다른 탭이 그 사용자의 첫 화면으로(${new URL(tab1.url()).pathname}, 로그인 탭 ${landing})`);
    note(`${label} 뒤 다른 탭의 사용자 메뉴: ${who || (await tab1.locator('[data-slot="avatar"], header').first().innerText().catch(() => '?')).replaceAll('\n', ' ')}`);
    await tab1.goBack().catch(() => {});
    await sleep(1500);
    check((await leftovers()).length === 0, `${label} 뒤 뒤로 가기에도 이전 내용 없음(${new URL(tab1.url()).pathname})`);
  }

  // 로그아웃
  await otherTab(one.email);
  await tab1.goto(`${base}/leads?q=${encodeURIComponent(SEARCH)}`, { waitUntil: 'networkidle' });
  await openMemo(tab1, acc.id, SECRET);
  const other = await ctx.newPage();
  await other.goto(`${base}/`, { waitUntil: 'networkidle' });
  await logoutUi(other);
  await tab1.bringToFront();
  await tab1.waitForURL((u) => u.pathname.startsWith('/login')).catch(() => {});
  await tab1.waitForLoadState('networkidle');
  const left = await leftovers();
  check(new URL(tab1.url()).pathname === '/login', `다른 탭에서 로그아웃: 이 탭 = ${new URL(tab1.url()).pathname}`);
  check(left.length === 0, `로그아웃 뒤 이전 내용·입력·검색어 없음${left.length ? ` (남음: ${left.join(', ')})` : ''}`);
}

// ================================================================ C 재개의 새 담당자 (P7 §7)
async function sectionC() {
  const mgr = await makeUser('c-mgr', ['SALES_MANAGER']);
  const noTransfer = await customRole('C이관없음', 'SALES_MANAGER', ['lead.transfer', 'opportunity.transfer']);
  const plain = await makeUser('c-nt', [noTransfer.code]);
  const losing = await customRole('C이관회수', 'SALES_MANAGER');
  const mgr2 = await makeUser('c-mgr2', [losing.code]);
  const next = await makeUser('c-next', ['SALES_REP']);
  const blind = await makeUser('c-blind', ['SALES_REP']);
  const owner = async (k) => makeUser(`c-own${k}`, ['SALES_REP']);
  const page = await userPage(mgr.email);
  const acc = await ok(page, 'POST', '/accounts', { name: `C고객 ${tag}` });
  const kinds = [
    { kind: 'Lead', path: 'leads', make: (name, o) => closedLead(page, name, o) },
    { kind: '영업기회', path: 'opportunities', make: (name, o) => lostOpportunity(page, acc.id, name, o) },
  ];
  const openReopen = async (p, path, id) => {
    await p.goto(`${base}/${path}/${id}`, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: '재개', exact: true }).click();
    const dlg = p.getByRole('dialog', { name: /재개합니다/ });
    await dlg.getByLabel('재개 사유').fill('다시 진행');
    return dlg;
  };
  const submit = async (p, dlg, path) => {
    const res = await submitAndWait(p, dlg.getByRole('button', { name: '재개', exact: true }), (r) => r.request().method() === 'POST' && r.url().includes(`/api/v1/${path}/`) && r.url().endsWith('/actions/reopen'), '재개');
    return { status: res.status(), body: await res.json().catch(() => null), sent: res.request().postDataJSON() };
  };

  let n = 0;
  for (const k of kinds) {
    // 409 → 담당자 선택 → 성공
    let o = await owner(++n);
    let id = await k.make(`C409 ${k.kind} ${tag}`, o.id);
    let dlg = await openReopen(page, k.path, id);
    check((await dlg.locator('[data-slot="reopen-owner"]').count()) === 0, `${k.kind}: 담당자가 활성일 때는 새 담당자 칸이 없다`);
    await deactivate(o.id);
    let r = await submit(page, dlg, k.path);
    check(r.status === 409 && r.body?.code === 'INACTIVE_ASSIGNEE', `${k.kind}: 창을 연 뒤 담당자 비활성 → ${r.status} ${r.body?.code}`);
    const select = dlg.locator('[data-slot="reopen-owner"] select');
    await select.waitFor();
    const options = await select.locator('option').allInnerTexts();
    check(options.some((t) => t.includes(next.name)) && !options.some((t) => t.includes(o.name)), `${k.kind}: 409 뒤 새 담당자 칸, 비활성 담당자는 후보에 없음`);
    await select.selectOption({ value: next.id });
    r = await submit(page, dlg, k.path);
    check(r.status === 200 && r.sent.ownerUserId === next.id, `${k.kind}: 새 담당자를 골라 재개 → ${r.status}`);
    await dlg.waitFor({ state: 'detached' });
    const now = await ok(page, 'GET', `/${k.path}/${id}`);
    check(now.owner.id === next.id, `${k.kind}: 담당자가 바뀜`);

    // 이관 권한 없음: 화면 안내
    o = await owner(++n);
    id = await k.make(`C403 ${k.kind} ${tag}`, o.id);
    await deactivate(o.id);
    const p2 = await userPage(plain.email);
    dlg = await openReopen(p2, k.path, id);
    const msg = await dlg.locator('[data-slot="reopen-owner"]').innerText();
    check(msg.includes('이관 권한이 없어 새 담당자를 고를 수 없습니다.') && (await dlg.locator('select[name="ownerUserId"]').count()) === 0, `${k.kind}: 이관 권한 없음 → 안내, 담당자 칸 없음`);
    check(await dlg.getByRole('button', { name: '재개', exact: true }).isDisabled(), `${k.kind}: 이관 권한 없음 → 재개 버튼 비활성`);
    await p2.context().close();

    // 서버 403: 창을 연 뒤 이관 권한 회수
    const role = await customRole(`C회수${n}`, 'SALES_MANAGER');
    await setRoles(mgr2.id, [role.code]);
    const p3 = await userPage(mgr2.email);
    dlg = await openReopen(p3, k.path, id);
    await dlg.locator('[data-slot="reopen-owner"] select').selectOption({ value: next.id });
    await removePermissions(role.id, ['lead.transfer', 'opportunity.transfer']);
    r = await submit(p3, dlg, k.path);
    check(r.status === 403, `${k.kind}: 창을 연 뒤 이관 권한 회수 → ${r.status} ${r.body?.code}`);
    await sleep(2500);
    const after = (await p3.getByRole('dialog').allInnerTexts()).join(' / ').replaceAll('\n', ' ');
    check((await dlg.getByLabel('재개 사유').inputValue().catch(() => null)) === '다시 진행', `${k.kind}: 403 뒤에도 창과 쓰던 사유가 남음`);
    check(after.includes('이관 권한이 없어'), `${k.kind}: 403 뒤 창에 권한 안내 — 창: ${after.slice(0, 300) || '(창 없음)'}`);
    check((await dlg.locator('select[name="ownerUserId"]').count()) === 0, `${k.kind}: 403 뒤 담당자 칸 대신 안내`);
    await p3.context().close();

    // 422: 후보가 그사이 조회 권한을 잃음
    await setRoles(blind.id, ['SALES_REP']);
    dlg = await openReopen(page, k.path, id);
    await dlg.locator('[data-slot="reopen-owner"] select').selectOption({ value: blind.id });
    await setRoles(blind.id, ['INTEGRATION_OPERATOR']);
    r = await submit(page, dlg, k.path);
    check(r.status === 422, `${k.kind}: 조회 권한 없는 후보 → ${r.status} ${JSON.stringify(r.body?.errors?.map((e) => `${e.field}:${e.code}`))}`);
    await sleep(800);
    const text = await dlg.innerText();
    check(text.includes(r.body?.errors?.[0]?.message ?? '\u0000'), `${k.kind}: 422 문구가 창에 보임 — ${r.body?.errors?.[0]?.message}`);

    // 412: 창을 연 뒤 다른 곳에서 바뀜
    dlg = await openReopen(page, k.path, id);
    await dlg.locator('[data-slot="reopen-owner"] select').selectOption({ value: next.id });
    const a = page; // 같은 영업 관리자의 다른 요청 = 다른 곳에서의 변경(재개는 영업 관리자만)
    await ok(a, 'POST', `/${k.path}/${id}/actions/reopen`, { reason: '다른 곳에서', ownerUserId: next.id }, `/${k.path}/${id}`);
    const set = k.path === 'leads' ? 'DISQUALIFY_REASON' : 'LOSS_REASON';
    const code = await codeValue(a, set);
    await ok(a, 'POST', `/${k.path}/${id}/actions/${k.path === 'leads' ? 'disqualify' : 'lose'}`, k.path === 'leads' ? { reasonCode: code } : { lossReasonCode: code }, `/${k.path}/${id}`);
    r = await submit(page, dlg, k.path);
    check(r.status === 412, `${k.kind}: 그사이 바뀜 → ${r.status}`);
    await sleep(800);
    note(`${k.kind} 412 창 문구: ${(await dlg.innerText().catch(() => '(창 닫힘)')).replaceAll('\n', ' ').slice(0, 220)}`);
  }
}

// ================================================================ E 접근 권한이 없는 거래 (P7 §5)
async function sectionE() {
  const one = await makeUser('e1', ['SALES_REP']);
  const two = await makeUser('e2', ['SALES_REP']);
  const mgr = await makeUser('e-mgr', ['SALES_MANAGER']);
  const page = await userPage(one.email);
  const acc = await ok(page, 'POST', '/accounts', { name: `E고객 ${tag}` });
  const LEAD = `E숨길Lead ${tag}`;
  const OPP = `E숨길기회 ${tag}`;
  const lead = await ok(page, 'POST', '/leads', { companyName: LEAD, contactName: '송하준' });
  const opp = await ok(page, 'POST', '/opportunities', { accountId: acc.id, name: OPP });
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const t1 = await ok(page, 'POST', '/tasks', { title: `E Lead Task ${tag}`, dueDate: today, leadId: lead.id });
  const t2 = await ok(page, 'POST', '/tasks', { title: `E 기회 Task ${tag}`, dueDate: today, opportunityId: opp.id });
  await ok(page, 'POST', '/activities', { activityType: 'NOTE', body: `E Lead 메모 ${tag}`, leadId: lead.id });
  await ok(page, 'POST', '/activities', { activityType: 'NOTE', body: `E 기회 메모 ${tag}`, opportunityId: opp.id });
  const m = await userPage(mgr.email);
  await ok(m, 'POST', `/leads/${lead.id}/actions/transfer`, { ownerUserId: two.id }, `/leads/${lead.id}`);
  await ok(m, 'POST', `/opportunities/${opp.id}/actions/transfer`, { ownerUserId: two.id }, `/opportunities/${opp.id}`);
  check((await api(page, 'GET', `/leads/${lead.id}`)).status >= 400 && (await api(page, 'GET', `/opportunities/${opp.id}`)).status >= 400, '이관 뒤 이전 담당자는 Lead·영업기회를 열 수 없다');

  const secrets = [LEAD, OPP, lead.id, opp.id];
  const inspect = async (label, expectRestricted) => {
    await page.waitForLoadState('networkidle');
    await sleep(500);
    const html = await page.content();
    const leaked = secrets.filter((s) => html.includes(s) || page.url().includes(s));
    const links = await page.locator(`a[href*="${lead.id}"], a[href*="${opp.id}"], a:has-text("${RESTRICTED}")`).count();
    const count = await page.getByText(RESTRICTED).count();
    check(count >= expectRestricted, `${label}: '${RESTRICTED}' ${count}곳`);
    check(links === 0, `${label}: 그 거래로 가는 링크 0 (${links})`);
    check(leaked.length === 0, `${label}: 이름·id가 화면·주소·속성에 없음${leaked.length ? ` (남음 ${leaked.length}: ${leaked.map((s) => (s === LEAD || s === OPP ? s : 'id')).join(', ')})` : ''}`);
  };

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await inspect('홈', 2);
  await page.goto(`${base}/tasks`, { waitUntil: 'networkidle' });
  await inspect('Task 목록', 2);
  for (const [t, label] of [
    [t1, 'Lead'],
    [t2, '영업기회'],
  ]) {
    await page.goto(`${base}/tasks`, { waitUntil: 'networkidle' });
    await page.getByText(t.title, { exact: true }).click();
    await page.getByRole('dialog').first().waitFor();
    await inspect(`${label} Task 서랍`, 1);
  }
  await page.goto(`${base}/activities`, { waitUntil: 'networkidle' });
  const rows = await page.locator('[data-activity-id]').count();
  note(`활동 기록 화면의 항목 ${rows}건`);
  await inspect('활동 타임라인', rows ? 1 : 0);
  await page.goto(`${base}/accounts/${acc.id}`, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: /^활동/ }).click();
  await page.waitForLoadState('networkidle');
  note(`고객사 활동 탭의 항목 ${await page.locator('[data-activity-id]').count()}건`);
  await inspect('고객사 상세 활동 탭', 0);
}

// ================================================================ F 역할 변경 경고·이관 후보 (P7 §6)
async function sectionF() {
  const role = await customRole('F조회', 'SALES_REP');
  const one = await makeUser('f1', [role.code]);
  const two = await makeUser('f2', ['SALES_REP']);
  const mgr = await makeUser('f-mgr', ['SALES_MANAGER']);
  const own = await userPage(one.email);
  const acc = await ok(own, 'POST', '/accounts', { name: `F고객 ${tag}` });
  const DEAL = `F거래 ${tag}`;
  await ok(own, 'POST', '/leads', { companyName: DEAL, contactName: '송하준' });
  await ok(own, 'POST', '/opportunities', { accountId: acc.id, name: `${DEAL} 기회` });
  const m = await userPage(mgr.email);
  const mine = await ok(m, 'POST', '/leads', { companyName: `F관리 ${tag}`, contactName: '송하준' });
  const acc2 = await ok(m, 'POST', '/accounts', { name: `F고객2 ${tag}` });
  const myOpp = await ok(m, 'POST', '/opportunities', { accountId: acc2.id, name: `F관리기회 ${tag}` });
  const a = await adminPage();
  const banner = a.locator('[data-slot="ownership-warnings"]');

  await a.goto(`${base}/admin/roles?role=${role.id}`, { waitUntil: 'networkidle' });
  await a.locator('tr[data-permission="lead.read"] select').selectOption('');
  const put = await submitAndWait(a, a.getByRole('button', { name: '권한 저장' }), (r) => r.request().method() === 'PUT' && r.url().endsWith('/permissions'), '권한 저장');
  const body = await put.json();
  check(put.status() === 200 && body.ownershipWarningsTotal === 1, `Lead 조회를 뺀 권한 저장 → ${put.status()}, 서버 경고 ${body.ownershipWarningsTotal}명 ${JSON.stringify(body.ownershipWarnings?.map((w) => [w.openLeads, w.openOpportunities]))}`);
  await banner.waitFor();
  let text = await banner.innerText();
  check(text.includes(`${one.name} 님이 담당한 Lead 1건을 본인이 볼 수 없습니다.`) && !text.includes('영업기회 0') && !text.includes(DEAL), `배너: ${text.replaceAll('\n', ' ').slice(0, 160)}`);

  // 이관 후보: f1은 Lead를 못 읽고 영업기회는 읽는다
  const candidates = async (path, id) => {
    await m.goto(`${base}/${path}/${id}`, { waitUntil: 'networkidle' });
    await m.getByRole('button', { name: /⋯|더보기|추가 작업/ }).first().click();
    await m.getByRole('menuitem', { name: /이관/ }).click();
    const select = m.getByRole('dialog').locator('select').first();
    await select.waitFor();
    await m.waitForFunction(() => document.querySelectorAll('[role="dialog"] select option').length > 1);
    const options = await select.locator('option').allInnerTexts();
    await m.keyboard.press('Escape');
    return options;
  };
  const leadOptions = await candidates('leads', mine.id);
  const oppOptions = await candidates('opportunities', myOpp.id);
  const has = (list, u) => list.some((t) => t.includes(u.name));
  check(!has(leadOptions, one) && has(leadOptions, two), `Lead 이관 후보: Lead 조회 없는 f1 제외, f2 포함`);
  check(has(oppOptions, one) && has(oppOptions, two), `영업기회 이관 후보: f1·f2 포함`);

  // 역할 배정 변경
  await a.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
  await a.getByLabel('사용자 검색').fill(one.email);
  await a.getByText(one.email).first().click();
  await a.getByRole('button', { name: '역할 변경' }).click();
  const dlg = a.getByRole('dialog', { name: /역할을 변경합니다/ });
  await dlg.locator('[data-role="INTEGRATION_OPERATOR"] input').check();
  await dlg.locator(`[data-role="${role.code}"] input`).uncheck();
  const assign = await submitAndWait(a, dlg.getByRole('button', { name: '역할 변경' }), (r) => r.request().method() === 'PUT' && r.url().endsWith('/roles'), '역할 변경');
  const assigned = await assign.json();
  check(assign.status() === 200 && assigned.ownershipWarningsTotal === 1, `역할 배정 변경 → ${assign.status()}, 서버 경고 ${assigned.ownershipWarningsTotal}명`);
  await banner.waitFor();
  text = await banner.innerText();
  check(text.includes(`${one.name} 님이 담당한 Lead 1건, 영업기회 1건을 본인이 볼 수 없습니다.`), `배너: ${text.replaceAll('\n', ' ').slice(0, 160)}`);

  // 바뀐 것 없는 기본값 복원(지금 상태 기준 경고)
  const roles = (await ok(a, 'GET', '/admin/roles')).items;
  const op = roles.find((r) => r.code === 'INTEGRATION_OPERATOR');
  await a.goto(`${base}/admin/roles?role=${op.id}`, { waitUntil: 'networkidle' });
  await a.locator('[data-action="restore-defaults"]').click();
  const restore = await submitAndWait(a, a.getByRole('dialog').getByRole('button', { name: '기본값 복원' }), (r) => r.url().endsWith('/actions/restore-defaults'), '기본값 복원');
  const restored = await restore.json();
  check(restore.status() === 200 && restored.version === op.version && restored.ownershipWarningsTotal >= 1, `바뀐 것 없는 기본값 복원 → ${restore.status()}, version 그대로 ${restored.version === op.version}, 경고 ${restored.ownershipWarningsTotal}명`);
  await banner.waitFor();
  check((await banner.innerText()).includes(one.name), '바뀐 것이 없어도 배너가 보임');
  check((await a.getByRole('dialog').count()) === 0, '확인 창은 닫힘');
}

// ================================================================ D 잠금 해제·등록 거절 (P7 §3·§4) — 마지막에 돌린다(등록 거절 한도)
async function sectionD() {
  const victim = await makeUser('d', ['SALES_REP']);
  const a = await adminPage();
  const probe = await (await newContext()).newPage();
  await probe.goto(`${base}/login`, { waitUntil: 'networkidle' });
  const tryLogin = (password) =>
    probe.evaluate(
      async ([email, password]) => {
        const r = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
        const b = await r.json().catch(() => null);
        return { status: r.status, code: b?.code };
      },
      [victim.email, password],
    );
  const wrong = [];
  for (let i = 0; i < 5; i += 1) wrong.push((await tryLogin('wrong-password-x')).status);
  const locked = await tryLogin(PW);
  check(locked.status >= 400, `틀린 로그인 5회(${wrong.join(',')}) 뒤 맞는 비밀번호도 거절: ${locked.status} ${locked.code}`);
  const lockedAt = Date.now();

  await a.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
  await a.getByLabel('사용자 검색').fill(victim.email);
  await a.getByText(victim.email).first().click();
  const unlock = await submitAndWait(a, a.getByRole('button', { name: '로그인 잠금 해제' }), (r) => r.url().endsWith('/actions/unlock-login'), '로그인 잠금 해제');
  check(unlock.status() < 300, `관리자 화면의 잠금 해제 → ${unlock.status()}`);
  await a.getByText(`'${victim.name}' 사용자의 로그인 잠금을 해제 처리했습니다.`, { exact: false }).waitFor();
  const free = await userPage(victim.email);
  const waited = Math.round((Date.now() - lockedAt) / 1000);
  check(waited < 55 && !new URL(free.url()).pathname.startsWith('/login'), `해제 뒤 로그인 성공(잠근 지 ${waited}초 — 첫 잠금 60초 안)`);

  // 이미 쓰이는 이메일
  await a.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
  await a.getByRole('button', { name: /사용자 등록|＋ 사용자|새 사용자/ }).first().click();
  const dlg = a.getByRole('dialog', { name: '사용자를 등록합니다.' });
  const fillForm = async () => {
    await dlg.getByLabel('이메일').fill(victim.email);
    await dlg.getByLabel('표시명').fill('중복 시험');
    await dlg.getByLabel(/초기 비밀번호/).fill(`${PW}-dup`);
    const box = dlg.locator('[data-role="SALES_REP"] input');
    if (!(await box.isChecked())) await box.check();
  };
  const submit = async () => {
    const res = await submitAndWait(a, dlg.getByRole('button', { name: '등록' }), (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/admin/users'), '등록');
    await sleep(500);
    return { status: res.status(), body: await res.json().catch(() => null), retryAfter: res.headers()['retry-after'] };
  };
  await fillForm();
  let r = await submit();
  let text = await dlg.innerText();
  check(r.status === 409, `이미 쓰이는 이메일 → ${r.status} ${r.body?.code}`);
  note(`409 화면 문구: ${text.replaceAll('\n', ' ').slice(0, 300)}`);
  const statuses = [r.status];
  let limited = null;
  for (let i = 0; i < 12 && !limited; i += 1) {
    await fillForm();
    r = await submit();
    statuses.push(r.status);
    if (r.status === 429) limited = r;
  }
  text = await dlg.innerText();
  check(!!limited && statuses.filter((s) => s === 409).length === 10, `거절 ${statuses.filter((s) => s === 409).length}번 뒤 429 (${statuses.join(',')})`);
  check(!!limited?.body?.detail && text.includes(limited.body.detail), `429 화면에 서버 안내: ${limited?.body?.detail}`);
  check(/다시 시도|초 뒤|분 뒤/.test(text), `429 다시 시도 시점 표시(Retry-After ${limited?.retryAfter})`);
  note(`429 화면 문구: ${text.replaceAll('\n', ' ').slice(0, 300)}`);
}

// ================================================================ PHASE 6 — 사용자 전환 뒤 뒤로 가기, bfcache, 404·403 (운영 빌드)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };

/** 빌드본을 no-store 없이 내는 정적 서버 + `/api` 전달(Host를 바꾸지 않는다) */
async function staticServer(dir, port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      const up = http.request({ host: API.hostname, port: API.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      up.on('error', () => res.writeHead(502).end());
      req.pipe(up);
      return;
    }
    let file = path.join(dir, path.normalize(url.pathname));
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) file = path.join(dir, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(port, 'localhost', r));
  return server;
}

async function sectionP6() {
  const one = await makeUser('p1', ['SALES_REP']);
  const two = await makeUser('p2', ['SALES_REP']);
  const dir = mkdtempSync(path.join(tmpdir(), 'p7-build-'));
  await build({ root: FRONTEND_DIR, logLevel: 'error', build: { outDir: dir, emptyOutDir: true } });
  const server = await staticServer(dir, PORT + 1);
  const prod = `http://localhost:${PORT + 1}`;
  const bf = await chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  try {
    const ctx = await bf.newContext({ viewport: { width: 1440, height: 900 } });
    ctx.setDefaultTimeout(12000);
    await ctx.addInitScript(() => {
      window.addEventListener('pageshow', (e) => {
        if (e.persisted) localStorage.setItem('__restored', JSON.stringify({ display: getComputedStyle(document.documentElement).display, title: document.title }));
      });
    });
    const page = await ctx.newPage();
    await signIn(page, one.email, prod);
    const acc = await ok(page, 'POST', '/accounts', { name: `P6비밀고객 ${tag}` });
    const otherLead = await ok(page, 'POST', '/leads', { companyName: `P6남Lead ${tag}`, contactName: '송하준' });

    // 뒤로 가기 캐시: 상세를 본 채 다른 문서로 → 다른 탭에서 사용자 전환 → 뒤로
    await page.goto(`${prod}/accounts/${acc.id}`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: acc.name }).waitFor();
    await page.goto('data:text/html,<title>elsewhere</title>elsewhere');
    const tab = await ctx.newPage();
    await ctx.clearCookies();
    await signIn(tab, two.email, prod);
    await page.bringToFront();
    await page.goBack();
    await page.waitForLoadState('networkidle');
    await sleep(2000);
    const restored = await tab.evaluate(() => JSON.parse(localStorage.getItem('__restored') ?? 'null'));
    if (restored) check(restored.display === 'none' && !restored.title.includes(acc.name), `뒤로 가기 캐시로 되살아남: 그 순간 화면 display=${restored.display}, 제목=${restored.title}`);
    else note(`이번 실행에서 문서가 뒤로 가기 캐시에서 되살아나지 않았다(새로 읽음): ${await page.evaluate(() => JSON.stringify(performance.getEntriesByType('navigation')[0]?.notRestoredReasons ?? null))}`);
    let html = await page.content();
    check(!html.includes(acc.name) && !(await page.title()).includes(acc.name), `되돌아온 화면에 이전 사용자의 고객 이름 없음(${new URL(page.url()).pathname})`);

    // 사용자 전환 뒤 뒤로 가기(같은 탭, 화면에서 로그아웃)
    await ctx.clearCookies();
    await signIn(page, one.email, prod);
    await page.goto(`${prod}/accounts`, { waitUntil: 'networkidle' });
    await page.goto(`${prod}/accounts/${acc.id}`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: acc.name }).waitFor();
    await page.waitForLoadState('networkidle');
    await logoutUi(page);
    await page.getByLabel('이메일').fill(two.email);
    await page.getByLabel('비밀번호').fill(PW);
    await page.getByRole('button', { name: '로그인' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
      await page.goBack().catch(() => {});
      await sleep(1200);
      html = await page.content().catch(() => '');
      seen.push(new URL(page.url()).pathname || '-');
      if (html.includes(acc.name)) seen.push('이전 이름 보임!');
    }
    check(!seen.includes('이전 이름 보임!'), `로그아웃 → 다른 사용자 → 뒤로 4번: 이전 사용자의 내용 없음 (${seen.join(' → ')})`);

    // 404·403 뒤 상세
    await ctx.clearCookies();
    await signIn(page, two.email, prod);
    const own = await ok(page, 'POST', '/accounts', { name: `P6내고객 ${tag}` });
    for (const [label, url] of [
      ['없는 고객사', `/accounts/00000000-0000-7000-8000-000000000000`],
      ['남의 Lead', `/leads/${otherLead.id}`],
    ]) {
      const [res] = await Promise.all([page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/api/v1${url}`)), page.goto(`${prod}${url}`)]);
      await page.waitForLoadState('networkidle');
      const shown = (await page.locator('main').innerText()).replaceAll('\n', ' ').slice(0, 100);
      check(res.status() >= 403 && !(await page.content()).includes('P6남Lead'), `${label} → ${res.status()} 안내: ${shown}`);
      await page.goto(`${prod}/accounts/${own.id}`, { waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: own.name }).waitFor();
      check(true, `${label} 뒤 내 상세가 정상`);
      await page.goBack();
      await page.waitForLoadState('networkidle');
      await page.goForward();
      await page.getByRole('heading', { name: own.name }).waitFor();
      check(true, `${label} 뒤 뒤로·앞으로도 정상`);
    }
  } finally {
    await bf.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ================================================================ G 입력 미저장 안내(조회 범위 축소)와 단건 이관 422
const LOST = '입력하던 내용은 저장되지 않았습니다.';

/** 본인 범위를 줄 수 있는 권한을 모두 본인으로 좁히고(서버가 조회보다 넓은 행위 범위를 거부한다) `without`을 뺀다 */
async function narrow(roleId, without) {
  const a = await adminPage();
  const d = await ok(a, 'GET', `/admin/roles/${roleId}`);
  const permissions = d.permissions
    .filter((r) => r.editable && !without.includes(r.permission))
    .flatMap((r) => r.grants.map((g) => ({ permission: r.permission, scope: r.allowedScopes.includes('OWN') ? 'OWN' : g.scope })));
  return ok(a, 'PUT', `/admin/roles/${roleId}/permissions`, { permissions }, `/admin/roles/${roleId}`);
}

async function sectionG() {
  // 1) 단건 이관 422 — 고른 뒤에 후보가 조회 권한을 잃는다
  const mgr = await makeUser('g-mgr', ['SALES_MANAGER']);
  const blind = await makeUser('g-blind', ['SALES_REP']);
  const page = await userPage(mgr.email);
  const acc = await ok(page, 'POST', '/accounts', { name: `G고객 ${tag}` });
  const lead = await ok(page, 'POST', '/leads', { companyName: `G이관Lead ${tag}`, contactName: '송하준' });
  const opp = await ok(page, 'POST', '/opportunities', { accountId: acc.id, name: `G이관기회 ${tag}` });
  for (const [kind, path, id] of [['Lead', 'leads', lead.id], ['영업기회', 'opportunities', opp.id]]) {
    await setRoles(blind.id, ['SALES_REP']);
    await page.goto(`${base}/${path}/${id}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '더보기' }).click();
    await page.getByRole('menuitem', { name: '소유자 이관' }).click();
    const dlg = page.getByRole('dialog').last();
    await dlg.locator('select').selectOption({ value: blind.id });
    await setRoles(blind.id, ['INTEGRATION_OPERATOR']);
    const res = await submitAndWait(page, dlg.locator('[data-action="submit"]'), (r) => r.request().method() === 'POST' && r.url().includes(`/api/v1/${path}/`), '제출');
    const body = await res.json().catch(() => null);
    check(res.status() === 422, `${kind} 단건 이관: 조회 권한 없는 후보 → ${res.status()} ${JSON.stringify(body?.errors?.map((e) => `${e.field}:${e.code}`))}`);
    await sleep(800);
    const text = await dlg.innerText();
    check(text.includes(body?.errors?.[0]?.message ?? '\u0000'), `${kind} 단건 이관: 422 문구가 창에 보임 — ${body?.errors?.[0]?.message}`);
    check((await dlg.locator('select').count()) === 1, `${kind} 단건 이관: 창이 남음`);
    note(`${kind} 422 뒤 선택 값: ${(await dlg.locator('select').inputValue()) === blind.id ? '유지' : '비워짐'}`);
  }

  // 2) 조회 범위 축소 + 늦은 응답. 창을 연 뒤 관리자가 범위를 좁히고 저장 → 403 → 권한 재조회 → 비우고 다시 읽기
  let n = 0;
  const scene = async ({ title, without, own, delay, open }) => {
    n += 1;
    const role = await customRole(`G범위${n}`, 'SALES_MANAGER');
    const user = await makeUser(`g-u${n}`, [role.code]);
    const p = await userPage(user.email);
    const ownerUserId = own ? user.id : mgr.id;
    const { dlg, submit, secret } = await open(p, ownerUserId);
    await narrow(role.id, without);
    if (delay) await p.route('**/api/v1/**', async (route) => {
      await sleep(delay);
      await route.continue().catch(() => {});
    });
    const res = await submitAndWait(p, submit, (r) => r.request().method() !== 'GET' && r.url().includes('/api/v1/'), title);
    await sleep(delay * 4 + 3000);
    const notice = await p.getByText(LOST).count();
    const kept = await dlg.locator('input, textarea').evaluateAll((els) => els.some((e) => e.value.includes('G입력'))).catch(() => false);
    const label = `${title} (${own ? '계속 보이는 대상' : '범위 밖이 되는 대상'}, 지연 ${delay}ms)`;
    note(`${label}: 저장 응답 ${res.status()}, 창의 입력 ${kept ? '남음' : '사라짐'}, 안내 ${notice}개, 주소 ${new URL(p.url()).pathname}`);
    check(kept ? notice === 0 : notice === 1, `${label}: 입력이 남거나, 사라졌으면 안내 한 줄`);
    if (!kept) {
      const after = await p.locator('body').innerText();
      check(!after.includes('G입력'), `${label}: 입력값을 다시 보여 주지 않음`);
      if (!own) check(!after.includes(secret), `${label}: 볼 수 없게 된 대상의 이름이 남지 않음`);
    }
    await p.context().close();
  };

  const leadEdit = async (p, ownerUserId) => {
    const secret = `G범위Lead${n} ${tag}`;
    const l = await ok(page, 'POST', '/leads', { companyName: secret, contactName: '송하준', ownerUserId });
    await p.goto(`${base}/leads/${l.id}`, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: '수정', exact: true }).click();
    const dlg = p.getByRole('dialog').last();
    await dlg.locator('input[type="text"]:not([role="combobox"])').first().fill(`G입력 ${tag}`);
    return { dlg, submit: dlg.locator('[data-action="submit"]'), secret };
  };
  const taskCancel = async (p, ownerUserId) => {
    const secret = `G범위Task${n} ${tag}`;
    const t = await ok(page, 'POST', '/tasks', { title: secret, dueDate: new Date().toISOString().slice(0, 10), accountId: acc.id, ownerUserId });
    await p.goto(`${base}/tasks?task=${t.id}`, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: 'Task 취소' }).click();
    const dlg = p.getByRole('dialog').last();
    await dlg.getByLabel('취소 사유').fill('G입력 사유');
    return { dlg, submit: dlg.locator('[data-action="cancel-confirm"]'), secret };
  };
  for (const delay of [0, 1500]) await scene({ title: 'Lead 수정 창', without: ['lead.update'], own: true, delay, open: leadEdit });
  await scene({ title: 'Lead 수정 창', without: ['lead.update'], own: false, delay: 1500, open: leadEdit });
  await scene({ title: 'Task 취소 창(사유)', without: ['task.cancel'], own: true, delay: 1500, open: taskCancel });
}

// ================================================================ H QA 재검수 결함(P7): 탭 따라가기·유휴 만료 가림·저장 404·미저장 줄·코드 문자열
const later = (ms = 16_000) => sleep(ms); // 상세의 staleTime(15초)이 지나야 창 복귀에서 다시 읽는다
const backToWindow = (p) => p.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
const lostCount = (p) => p.getByText(LOST).count();

/** 주소·방문 기록 key·미저장 줄이 놓인 곳·본문 앞부분 */
const where = (p) =>
  p.evaluate((lost) => {
    const at = [...document.querySelectorAll('span, p, div')].filter((e) => e.childElementCount === 0 && e.textContent.includes(lost)).map((e) => e.parentElement.outerHTML.slice(0, 200));
    return JSON.stringify({ path: location.pathname, key: history.state?.key, dialogs: document.querySelectorAll('.c-layer').length, at, main: document.querySelector('main')?.innerText.replace(/\s+/g, ' ').slice(0, 250) });
  }, LOST);

/** 다른 화면에 갔다가 뒤로 온다 */
async function leaveAndReturn(p, to = '/') {
  await p.locator(`a[href="${to}"]`).first().click();
  await p.waitForURL((u) => u.pathname === to);
  // 주소만 바뀌고 화면이 아직 그려지기 전에 뒤로 가면 '나갔다 온' 것이 아니다 — 홈이 그려져 앞 화면의 줄이 사라진 것을 본다
  await p.getByText(LOST).first().waitFor({ state: 'detached' });
  await p.waitForLoadState('networkidle');
  await p.goBack();
  await p.waitForLoadState('networkidle');
  await sleep(800);
}

async function loginTabFollow() {
  const one = await makeUser('h-one', ['SALES_REP']);
  const two = await makeUser('h-two', ['SALES_REP']);
  const a = await adminPage();
  const mustChange = { email: `p7-h-pw-${tag}@example.invalid` };
  await ok(a, 'POST', '/admin/users', { email: mustChange.email, displayName: `P7 h-pw ${tag}`, password: `${PW}-first`, roles: ['SALES_REP'] });
  const cases = [
    { label: '같은 사용자', email: one.email, password: PW, path: '/' },
    { label: '같은 기업의 다른 사용자', email: two.email, password: PW, path: '/' },
    { label: '다른 기업의 사용자', email: ADMIN_B, password: PW, path: '/accounts' }, // 운영 관리자의 첫 화면
    { label: '비밀번호 변경이 필요한 사용자', email: mustChange.email, password: `${PW}-first`, path: '/password-change' },
  ];
  for (const c of cases) {
    const ctx = await newContext();
    const first = await ctx.newPage();
    await signIn(first, one.email);
    const second = await ctx.newPage();
    await second.goto(`${base}/`, { waitUntil: 'networkidle' });
    await logoutUi(first);
    await second.waitForURL((u) => u.pathname === '/login');
    const me = [];
    second.on('request', (r) => r.url().includes('/api/v1/auth/me') && me.push(Date.now()));
    await first.getByLabel('이메일').fill(c.email);
    await first.getByLabel('비밀번호').fill(c.password);
    await first.getByRole('button', { name: '로그인' }).click();
    await first.waitForURL((u) => !u.pathname.startsWith('/login'));
    await second.bringToFront();
    await sleep(3000);
    const settled = me.length;
    await sleep(3000);
    check(new URL(second.url()).pathname === c.path, `${c.label}: 로그인 화면이던 탭이 ${new URL(second.url()).pathname}`);
    check(me.length === settled && new URL(first.url()).pathname === c.path, `${c.label}: 이후 3초 동안 /auth/me 추가 ${me.length - settled}건, 로그인한 탭 ${new URL(first.url()).pathname}`);
    await ctx.close();
  }
}

async function idleExpiry() {
  const user = await makeUser('h-idle', ['SALES_REP']);
  const setup = await userPage(user.email);
  const acc = await ok(setup, 'POST', '/accounts', { name: `H만료고객 ${tag}` });
  const opp = await ok(setup, 'POST', '/opportunities', { accountId: acc.id, name: `H만료기회 ${tag}` });
  const paths = ['/accounts', `/accounts/${acc.id}`, `/opportunities/${opp.id}`, '/leads', '/tasks'];
  const one = async (path, withWindow) => {
    const p = await userPage(user.email);
    await p.goto(`${base}${withWindow ? `/opportunities/${opp.id}` : path}`, { waitUntil: 'networkidle' });
    const me = [];
    p.on('request', (r) => r.url().includes('/api/v1/auth/me') && me.push(Date.now()));
    if (withWindow) await p.getByRole('button', { name: '수정', exact: true }).click();
    await p.evaluate(() => {
      const s = (window.__cover = { firstAt: 0, covered: 0, shownWhileCovered: 0, released: 0 });
      const look = () => {
        const on = document.querySelector('[data-covered], [data-slot="session-expired-form"]');
        if (on) {
          s.firstAt ||= Date.now();
          s.covered += 1;
          const app = [...document.body.children].filter((el) => !el.hasAttribute('data-over-cover') && el.tagName !== 'SCRIPT');
          if (app.some((el) => [el, ...el.querySelectorAll('input,textarea,h1,h2,td')].some((n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden'))) s.shownWhileCovered += 1;
        } else if (s.firstAt) s.released += 1;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    // 창을 연 입력은 5분 동안 '사용 중'이라 유휴를 늘린다 — 그 뒤에 만료된다
    await p.locator('[data-slot="session-expired-form"] input[type="password"]').waitFor({ timeout: 10 * 60_000 });
    await sleep(3000);
    const r = await p.evaluate(() => window.__cover);
    const around = me.filter((at) => Math.abs(at - r.firstAt) <= 5000).length;
    check(r.released === 0 && r.shownWhileCovered === 0 && around <= 4, `유휴 만료(${withWindow ? '수정 창 열림' : `창 없음 ${path.replace(/[0-9a-f-]{36}/, ':id')}`}): 가림 뒤 풀린 프레임 ${r.released}, 가린 채 내용이 보인 프레임 ${r.shownWhileCovered}(가림 ${r.covered}), 만료 앞뒤 5초 /auth/me ${around}건`);
    await p.context().close();
  };
  await Promise.all([...paths.map((path) => one(path, false)), ...paths.map(() => one(null, true))]);
}

async function transferThenSave() {
  const mgr = await makeUser('h-mgr', ['SALES_MANAGER']);
  const from = await makeUser('h-from', ['SALES_REP']);
  const to = await makeUser('h-to', ['SALES_REP']);
  const m = await userPage(mgr.email);
  const p = await userPage(from.email);
  const acc = await ok(p, 'POST', '/accounts', { name: `H이관고객 ${tag}` });
  for (const [kind, plural] of [['영업기회', 'opportunities'], ['Lead', 'leads']]) {
    const secret = `H비밀${kind} ${tag}`;
    const made = await ok(p, 'POST', `/${plural}`, plural === 'leads' ? { companyName: secret, contactName: '송하준' } : { accountId: acc.id, name: secret });
    await p.goto(`${base}/${plural}/${made.id}`, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: '수정', exact: true }).click();
    const dlg = p.getByRole('dialog').last();
    await dlg.locator('input[type="text"]:not([role="combobox"])').first().fill(`H입력 ${tag}`);
    await ok(m, 'POST', `/${plural}/${made.id}/actions/transfer`, { ownerUserId: to.id }, `/${plural}/${made.id}`);
    const res = await submitAndWait(p, dlg.locator('[data-action="submit"]'), (r) => r.request().method() === 'PATCH', `${kind} 이관 직후 저장`);
    await sleep(2500);
    const shown = async () => ({ inputs: await p.locator('input, textarea').evaluateAll((els) => els.filter((e) => e.value.includes('H입력')).length), text: await p.locator('body').innerText() });
    let now = await shown();
    check(res.status() === 404 && now.inputs === 0 && !now.text.includes(secret) && (await lostCount(p)) === 1, `${kind} 이관 직후 저장 → ${res.status()}: 옛 창 입력 ${now.inputs}곳, 옛 이름 ${now.text.includes(secret) ? '보임' : '없음'}, 미저장 줄 ${await lostCount(p)}개`);
    note(`${kind} 저장 뒤: ${await where(p)}`);
    await leaveAndReturn(p);
    note(`${kind} 돌아온 뒤: ${await where(p)}`);
    now = await shown();
    check(now.inputs === 0 && !now.text.includes(secret) && (await lostCount(p)) === 0, `${kind} 갔다가 돌아온 뒤: 입력·옛 이름 없음, 미저장 줄 ${await lostCount(p)}개`);
  }
}

// QA2-P7-09: 이관 뒤에도 요약 보기로 읽히는 고객사·담당자 — 범위가 줄었으므로 창과 옛 값이 내려가고 미저장 줄 하나
async function summaryAfterTransfer() {
  const mgr = await makeUser('h-smgr', ['SALES_MANAGER']);
  const from = await makeUser('h-sfrom', ['SALES_REP']);
  const to = await makeUser('h-sto', ['SALES_REP']);
  const m = await userPage(mgr.email);
  const p = await userPage(from.email);
  // 옛 값이 남는지 보려면 가려지는 칸을 채워 둔다
  const secrets = { registrationNo: String(Date.now()).slice(-10), websiteDomain: `h${tag}.example.invalid`.toLowerCase(), phone: '02-000-4321', jobTitle: `H직책 ${tag}` };
  const acc = await ok(p, 'POST', '/accounts', { name: `H요약고객 ${tag}`, jurisdiction: 'KR', registrationType: 'BRN', registrationNo: secrets.registrationNo, websiteDomain: secrets.websiteDomain, phone: secrets.phone });
  const contact = await ok(p, 'POST', '/contacts', { accountId: acc.id, name: `H요약담당 ${tag}`, jobTitle: secrets.jobTitle });
  const left = (values) => p.evaluate((vs) => {
    const all = document.documentElement.innerHTML + [...document.querySelectorAll('input, textarea, select')].map((e) => e.value).join(' ');
    return vs.filter((v) => all.includes(v));
  }, values);
  for (const [kind, plural, id, hidden] of [['담당자', 'contacts', contact.id, [secrets.jobTitle]], ['고객사', 'accounts', acc.id, [secrets.registrationNo, secrets.websiteDomain, secrets.phone]]]) {
    // 저장 거절 쪽이다(저장 없이 창에 돌아오는 쪽은 tests/narrowed-view)
    await p.goto(`${base}/${plural}/${id}`, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: '수정', exact: true }).click();
    const dlg = p.getByRole('dialog').last();
    await dlg.locator('input[type="text"]:not([role="combobox"])').first().fill(`H입력 ${tag}`);
    await ok(m, 'POST', `/${plural}/${id}/actions/transfer`, { ownerUserId: to.id }, `/${plural}/${id}`);
    const res = await submitAndWait(p, dlg.locator('[data-action="submit"]'), (r) => r.request().method() === 'PATCH', `${kind} 이관 직후 저장`);
    await sleep(5000);
    const remains = await left([...hidden, `H입력 ${tag}`]);
    const windows = await p.locator('.c-layer').count();
    const summary = await p.locator('[data-access-level="SUMMARY"]').count();
    check(res.status() === 404 && windows === 0 && summary === 1 && remains.length === 0 && (await lostCount(p)) === 1, `${kind} 이관 직후 저장 → ${res.status()}: 창 ${windows}개, ${summary ? '요약 보기' : '?'}, 남은 옛 값·입력 ${JSON.stringify(remains)}, 미저장 줄 ${await lostCount(p)}개`);
  }
}

// QA2-P7-10: 견적 조건 저장이 성공해도 품목에 적어 둔 것은 저장되지 않은 것이다
async function otherSaveThenGone() {
  const mgr = await makeUser('h-qmgr', ['SALES_MANAGER']);
  const from = await makeUser('h-qfrom', ['SALES_REP']);
  const to = await makeUser('h-qto', ['SALES_REP']);
  const a = await adminPage();
  const uom = (await ok(a, 'GET', '/lookups/units-of-measure')).items[0].id;
  const product = await ok(a, 'POST', '/products', { code: `H${tag}Q`.toUpperCase(), name: `H상품 ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true });
  const m = await userPage(mgr.email);
  const p = await userPage(from.email);
  const acc = await ok(p, 'POST', '/accounts', { name: `H견적고객 ${tag}` });
  const opp = await ok(p, 'POST', '/opportunities', { accountId: acc.id, name: `H견적기회 ${tag}` });
  const quote = await ok(p, 'POST', '/quotations', { opportunityId: opp.id, validUntil: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) });
  const rev = `/quotations/${quote.id}/revisions/1`;
  await ok(p, 'PUT', `${rev}/lines`, { lines: [{ productId: product.id, quantity: '2', unitPrice: '1000', discountRate: '0' }] }, rev);
  await p.goto(`${base}/quotes/${quote.id}`, { waitUntil: 'networkidle' });
  const qty = p.locator('input[aria-label="1행 수량"]');
  await qty.fill('7');
  await p.locator('[data-action="update"]').click();
  const dlg = p.getByRole('dialog').last();
  await dlg.locator('textarea').first().fill(`H조건 ${tag}`);
  const saved = await submitAndWait(p, dlg.locator('[data-action="submit"]'), (r) => r.request().method() === 'PATCH', '견적 조건 저장');
  await dlg.waitFor({ state: 'detached' });
  check(saved.status() === 200 && (await qty.inputValue()) === '7', `견적 조건 저장 → ${saved.status()}: 품목 입력 ${await qty.inputValue()}`);
  await ok(m, 'POST', `/opportunities/${opp.id}/actions/transfer`, { ownerUserId: to.id }, `/opportunities/${opp.id}`);
  await later();
  await backToWindow(p);
  await sleep(4000);
  note(`이관 뒤: ${await where(p)}`);
  check((await qty.count()) === 0 && (await lostCount(p)) === 1, `조건 저장 뒤 이관: 품목 입력 ${await qty.count()}곳, 미저장 줄 ${await lostCount(p)}개`);
}

// 품목 표는 입력을 시작한 개정의 번호·version으로만 저장한다: 남이 먼저 저장했거나 새 개정을 만들었으면 412
async function lineTableOverwrite() {
  const mgr = await makeUser('h-lmgr', ['SALES_MANAGER']);
  const owner = await makeUser('h-lrep', ['SALES_REP']);
  const a = await adminPage();
  const uom = (await ok(a, 'GET', '/lookups/units-of-measure')).items[0].id;
  const product = await ok(a, 'POST', '/products', { code: `H${tag}L`.toUpperCase(), name: `H표상품 ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true });
  const m = await userPage(mgr.email);
  const p = await userPage(owner.email);
  const other = await userPage(owner.email); // 다른 곳에서 저장하는 사람
  const line = (quantity) => ({ lines: [{ productId: product.id, quantity, unitPrice: '1000', discountRate: '0' }] });
  for (const kind of ['같은 개정 저장', '새 개정 생성']) {
    const acc = await ok(other, 'POST', '/accounts', { name: `H표고객 ${tag} ${kind}` });
    const opp = await ok(other, 'POST', '/opportunities', { accountId: acc.id, name: `H표기회 ${tag} ${kind}` });
    const quote = await ok(other, 'POST', '/quotations', { opportunityId: opp.id, validUntil: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) });
    const rev = `/quotations/${quote.id}/revisions/1`;
    await ok(other, 'PUT', `${rev}/lines`, line('2'), rev);
    await p.goto(`${base}/quotes/${quote.id}`, { waitUntil: 'networkidle' });
    const qty = p.locator('input[aria-label="1행 수량"]');
    await qty.fill('7');
    let latest = rev;
    if (kind === '같은 개정 저장') {
      await ok(other, 'PUT', `${rev}/lines`, line('5'), rev);
    } else {
      await ok(other, 'POST', `${rev}/actions/submit`, undefined, rev);
      await ok(m, 'POST', `${rev}/actions/reject`, { reason: 'H반려' }, rev);
      await ok(other, 'POST', `/quotations/${quote.id}/actions/revise`, { fromRevisionNo: 1, reason: 'H개정' }, `/quotations/${quote.id}`);
      latest = `/quotations/${quote.id}/revisions/2`;
    }
    const before = JSON.stringify((await ok(other, 'GET', latest)).lines.map((l) => l.quantity));
    await later();
    await backToWindow(p);
    await sleep(3000);
    const res = await submitAndWait(p, p.locator('[data-action="save-lines"]'), (r) => r.request().method() === 'PUT', `${kind} 뒤 임시 저장`);
    await sleep(1000);
    const after = JSON.stringify((await ok(other, 'GET', latest)).lines.map((l) => l.quantity));
    const banner = await p.getByText('다른 사용자가 먼저 수정했습니다.').count();
    check(res.status() === 412 && res.url().includes('/revisions/1/') && banner === 1 && before === after && (await qty.inputValue()) === '7', `${kind} 뒤 저장 → ${res.status()} ${new URL(res.url()).pathname.replace(/.*revisions/, 'revisions')}: 412 안내 ${banner}개, 서버 수량 ${before} → ${after}, 내 입력 ${await qty.inputValue()}`);
  }
}

async function lostLineAfterRevoke() {
  // 고객사·담당자 조회는 영업 담당자에게 고정 권한이라 뺄 수 없다 — Lead 조회(와 그것에 묶인 Task·활동)를 뺀다
  const role = await customRole('H Lead회수', 'SALES_REP');
  const user = await makeUser('h-rev', [role.code]);
  const p = await userPage(user.email);
  const lead = await ok(p, 'POST', '/leads', { companyName: `H회수Lead ${tag}`, contactName: '송하준' });
  await p.goto(`${base}/leads/${lead.id}`, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: '수정', exact: true }).click();
  await p.getByRole('dialog').last().locator('input[type="text"]:not([role="combobox"])').first().fill(`H입력 ${tag}`);
  await removePermissions(role.id, ['lead.', 'task.', 'activity.']);
  await later();
  await backToWindow(p);
  await sleep(4000);
  note(`권한 제거 뒤: ${await where(p)}`);
  check((await lostCount(p)) === 1, `조회 권한 제거 뒤 4초: 미저장 줄 ${await lostCount(p)}개`);
  await leaveAndReturn(p, '/dashboard');
  check((await lostCount(p)) === 0, `갔다가 돌아온 뒤: 미저장 줄 ${await lostCount(p)}개`);
}

async function savedWhileDropping() {
  const role = await customRole('H범위저장', 'SALES_MANAGER');
  const user = await makeUser('h-drop', [role.code]);
  const p = await userPage(user.email);
  const acc = await ok(p, 'POST', '/accounts', { name: `H범위고객 ${tag}` });
  const opp = await ok(p, 'POST', '/opportunities', { accountId: acc.id, name: `H범위기회 ${tag}` });
  await p.goto(`${base}/opportunities/${opp.id}`, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: '수정', exact: true }).click();
  const dlg = p.getByRole('dialog').last();
  await dlg.locator('input[type="text"]:not([role="combobox"])').first().fill(`H저장됨 ${tag}`);
  await narrow(role.id, ['task.read', 'task.create', 'task.update', 'task.complete', 'task.cancel', 'task.change_due', 'task.reassign']);
  await later();
  let savedAt = 0;
  let droppedAt = 0;
  await p.route('**/api/v1/**', async (route) => {
    await sleep(route.request().method() === 'GET' ? 300 : 3000);
    await route.continue().catch(() => {});
  });
  const response = p.waitForResponse((r) => r.request().method() === 'PATCH', { timeout: 30_000 }).then((r) => ((savedAt = Date.now()), r));
  await backToWindow(p);
  await dlg.locator('[data-action="submit"]').click();
  const gone = dlg.waitFor({ state: 'detached', timeout: 30_000 }).then(() => (droppedAt = Date.now()));
  const res = await response;
  await gone;
  await sleep(3000);
  check(res.status() === 200 && (await lostCount(p)) === 0, `저장 중 범위 축소(본인 대상): 저장 ${res.status()}, 창은 저장 응답 ${droppedAt < savedAt ? '전' : '뒤'}에 내려감, 미저장 줄 ${await lostCount(p)}개`);
  await p.unrouteAll({ behavior: 'ignoreErrors' });
}

async function codeEditGone() {
  const a = await adminPage();
  const sets = (await ok(a, 'GET', '/admin/code-sets')).items;
  const set = sets[0];
  const code = `H${tag}`.toUpperCase();
  const value = await ok(a, 'POST', `/admin/code-sets/${set.id}/values`, { code, label: `H코드 ${tag}` });
  const p = await userPage(ADMIN);
  await p.goto(`${base}/admin/codes?set=${set.code}`, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: `코드 편집: H코드 ${tag}` }).click();
  const dlg = p.getByRole('dialog').last();
  const label = dlg.getByLabel(/표시명/);
  await label.fill(`H입력 ${tag}`);
  await ok(a, 'DELETE', `/admin/code-sets/${set.id}/values/${value.id}`, undefined, `/admin/code-sets/${set.id}/values/${value.id}`);
  const res = await submitAndWait(p, dlg.locator('[data-action="submit"]'), (r) => r.request().method() === 'PATCH', '삭제된 코드 저장');
  await sleep(2000);
  const alerts = await dlg.getByRole('alert').allInnerTexts();
  check(res.status() === 404 && (await label.inputValue()) === `H입력 ${tag}` && alerts.join('').trim().length > 0, `삭제된 코드의 저장 → ${res.status()}: 창·입력 유지, 창 안 오류 "${alerts.join(' ').replace(/\s+/g, ' ')}"`);
}

async function noCodeStrings() {
  const sales = await makeUser('h-aud', ['SALES_MANAGER']);
  const operator = await makeUser('h-ops', ['INTEGRATION_OPERATOR']);
  const p = await userPage(sales.email);
  const acc = await ok(p, 'POST', '/accounts', { name: `H감사고객 ${tag}` });
  const opp = await ok(p, 'POST', '/opportunities', { accountId: acc.id, name: `H감사기회 ${tag}` });
  await ok(p, 'POST', '/quotations', { opportunityId: opp.id, validUntil: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) });
  const o = await userPage(operator.email);
  const mapped = await api(o, 'PUT', `/integration/mappings/CUSTOMER/${acc.id}`, { erpId: `ERP-H-${tag}` }, '"0"');
  note(`ERP 매핑 등록 → ${mapped.status} ${mapped.status >= 300 ? JSON.stringify(mapped.body?.errors) : ''}`);
  const a = await userPage(ADMIN);
  await a.goto(`${base}/admin/audit-log`, { waitUntil: 'networkidle' });
  for (let i = 0; i < 6 && (await a.locator('[data-action="load-more"]').count()); i += 1) {
    // 다음 쪽의 행이 붙을 때까지 — 이미 지난 load 상태를 기다리면 불러오는 중인 버튼을 다시 누르게 된다
    const rows = await a.locator('tbody tr').count();
    await a.locator('[data-action="load-more"]').click();
    await a.waitForFunction((n) => document.querySelectorAll('tbody tr').length > n, rows);
  }
  const text = await a.locator('tbody').innerText();
  note(`견적 생성 행: ${(await a.locator('tbody tr', { hasText: '견적 생성' }).first().innerText().catch(() => '없음')).replace(/\s+/g, ' ')}`);
  const found = [...new Set(text.match(/\b[a-z]+(_[a-z]+)+\b/g) ?? [])];
  check(found.length === 0 && text.includes('ERP 매핑 ·') && text.includes('견적 번호'), `감사 화면 ${await a.locator('tbody tr').count()}행: 소문자 코드 ${JSON.stringify(found)}, 요청 참조·견적 번호의 한글 표기 ${text.includes('ERP 매핑 ·') && text.includes('견적 번호') ? '보임' : '없음'}`);
  note(`감사 변경 값에 남은 대문자 코드(값은 §9.6대로 서버 값): ${JSON.stringify([...new Set(text.match(/\b[A-Z]{3,}(_[A-Z]+)*\b/g) ?? [])].filter((w) => w !== 'ERP'))}`);
  await a.goto(`${base}/admin/roles`, { waitUntil: 'networkidle' });
  await a.locator('tr[data-permission]').first().waitFor();
  const editor = await a.locator('[data-slot="role-permissions"]').innerText();
  const codes = editor.match(/\b[a-z]+\.[a-z_.]+\b/g) ?? [];
  check(codes.length === 0, `권한 편집표 ${await a.locator('tr[data-permission]').count()}행: 권한 코드 ${codes.length}개`);
}

async function sectionH() {
  // 하나가 멈춰도 다음 것을 본다
  // CRM_FLOW_H=이름,이름 이면 그 부분만
  const only = process.env.CRM_FLOW_H?.split(',');
  for (const part of [loginTabFollow, transferThenSave, summaryAfterTransfer, otherSaveThenGone, lineTableOverwrite, lostLineAfterRevoke, savedWhileDropping, codeEditGone, noCodeStrings, idleExpiry].filter((f) => !only || only.includes(f.name))) {
    try {
      await part();
    } catch (e) {
      check(false, `${part.name} 중단: ${e.message.split('\n').slice(0, 3).join(' / ')}`);
    }
    admin = undefined;
  }
}

// ================================================================ W 저장의 바탕: 창을 연 때의 대상·version으로만 저장한다(남의 저장 뒤는 412·409, 서버 값은 그대로)
const RELOAD = '최신 내용 불러오기';
const CONFIRM = '[data-action="submit"], [data-action^="confirm-"], [data-action$="-confirm"], [data-action="save-company"]';
const lastLayer = (p) => p.locator('.c-layer').last();

/** 확인 버튼이 눌리게 필수 칸을 채운다 */
async function fillRequired(dlg) {
  for (const group of await dlg.locator('[role="radiogroup"]').all()) {
    if (!(await group.locator('[aria-checked="true"]').count())) await group.locator('[role="radio"]').first().click();
  }
  for (const s of await dlg.locator('select').all()) {
    if (await s.inputValue()) continue;
    const value = await s.evaluate((e) => [...e.options].find((o) => o.value)?.value ?? '');
    if (value) await s.selectOption(value);
  }
  for (const f of await dlg.locator('textarea, input[type="text"], input:not([type]), input[type="datetime-local"]').all()) {
    if ((await f.getAttribute('role')) === 'combobox' || (await f.inputValue()) || !(await f.isEditable())) continue;
    const type = await f.getAttribute('type');
    await f.fill(type === 'datetime-local' ? `${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16)}` : 'H-DOC-1');
  }
}

/**
 * 창(또는 화면)을 연 뒤 남이 바꾸고 화면이 다시 읽은 다음 누른다.
 * `read()`는 서버의 지금 값. 거절 뒤 그대로 다시 눌러도 서버 값이 그대로여야 한다. `retry`면 `최신 내용 불러오기` 뒤 저장이 성공해야 한다.
 */
async function held(p, { label, open, other, read, button, statuses = [412], url, retry }) {
  // CRM_FLOW_W=정규식 이면 그 이름의 창만
  if (process.env.CRM_FLOW_W && !new RegExp(process.env.CRM_FLOW_W).test(label)) return;
  try {
    await open();
    await other();
    await later();
    await backToWindow(p);
    await sleep(3000);
    const before = JSON.stringify(await read());
    const press = async (what) => {
      const b = button ? p.locator(button).last() : lastLayer(p).locator(CONFIRM).last();
      return submitAndWait(p, b, (r) => r.request().method() !== 'GET' && r.url().includes('/api/v1/') && !r.url().endsWith('/calculate'), what);
    };
    const res = await press(label);
    await sleep(1200);
    if (res.status() === 412) note(`${label}: 412 안내 ${await p.getByText('다른 사용자가 먼저 수정').count()}개`);
    const path = new URL(res.url()).pathname.replace('/api/v1', '');
    check(statuses.includes(res.status()) && (!url || url.test(path)) && JSON.stringify(await read()) === before, `${label}: ${res.status()} ${path.replace(/[0-9a-f-]{36}/g, ':id')}, 서버 값 ${JSON.stringify(await read()) === before ? '그대로' : `바뀜 ${before} → ${JSON.stringify(await read())}`}`);
    const b = button ? p.locator(button).last() : lastLayer(p).locator(CONFIRM).last();
    if ((await b.count()) && (await b.isEnabled())) {
      const again = await press(`${label} 다시`);
      await sleep(800);
      check(again.status() >= 400 && JSON.stringify(await read()) === before, `${label} 그대로 다시 누름: ${again.status()}, 서버 값 ${JSON.stringify(await read()) === before ? '그대로' : '바뀜'}`);
    } else note(`${label}: 거절 뒤 버튼 없음·잠김`);
    if (!retry) return;
    await p.getByRole('button', { name: RELOAD }).last().click();
    await retry.afterReload?.();
    await sleep(2000);
    const ok2 = await press(`${label} 불러온 뒤`);
    await sleep(800);
    check(ok2.status() < 300, `${label} 불러온 뒤 저장: ${ok2.status()}`);
  } catch (e) {
    const shown = await p.locator('.c-layer').last().innerText({ timeout: 1000 }).catch(() => '');
    check(false, `${label} 중단: ${e.message.split('\n').slice(0, 3).join(' / ')}${shown ? ` · 창: ${shown.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
  }
}

const plain = (v) => {
  const s = String(v ?? '').replace(/,(?=\d{3})/g, '');
  return s !== '' && !Number.isNaN(Number(s)) ? String(Number(s)) : s;
};

/** 칸의 값이 `want`가 될 때까지 본다(다시 읽은 응답이 닿을 때까지). 끝내 다르면 지금 값을 돌려준다 */
async function shownAs(field, want) {
  const end = Date.now() + RESPONSE_MS;
  let now = await field.inputValue();
  while (plain(now) !== plain(want) && Date.now() < end) {
    await sleep(100);
    now = await field.inputValue();
  }
  return now;
}

/** `최신 내용 불러오기`를 누르고 다시 읽는 조회를 붙잡은 채 버튼과 Enter(폼 제출)가 아무것도 보내지 않는지 본 뒤 놓는다 */
async function reloadHeld(p, name) {
  let release;
  const gate = new Promise((r) => (release = r));
  let caught;
  const reading = new Promise((r) => (caught = r));
  const hold = async (route) => {
    if (route.request().method() === 'GET') {
      caught();
      await gate;
    }
    await route.continue();
  };
  let writes = 0;
  const count = (r) => {
    if (r.method() !== 'GET' && r.url().includes('/api/v1/') && !r.url().endsWith('/calculate')) writes += 1;
  };
  await p.route('**/api/v1/**', hold);
  p.on('request', count);
  try {
    await p.getByRole('button', { name: RELOAD }).last().click();
    // 다시 읽는 조회가 나가 붙잡혔다. 조회가 나가지 않으면 멈춰 있지 않고 실패한다
    let limit;
    const none = new Promise((_, fail) => (limit = setTimeout(() => fail(new Error('불러오기를 눌렀는데 조회가 나가지 않았다')), RESPONSE_MS)));
    await Promise.race([reading, none]).finally(() => clearTimeout(limit));
    const disabled = await lastLayer(p).locator('[data-action="submit"]').isDisabled();
    await lastLayer(p).locator('form').evaluate((f) => f.requestSubmit());
    // 저장이 나간다면 제출 처리 안에서 바로 나간다 — 화면이 두 번 그려질 때까지 왕복하면 요청 알림이 먼저 닿아 있다
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    check(disabled && writes === 0, `${name}: 불러오는 동안 저장 버튼 ${disabled ? '잠김' : '켜짐'}, 제출 뒤 나간 저장 ${writes}건`);
  } finally {
    p.off('request', count);
    release();
    // 놓아준 조회를 처리하는 중에 풀면 `route.continue`가 예외를 낸다 — 끝나기를 기다려 푼다
    await p.unrouteAll({ behavior: 'wait' });
  }
}

/**
 * 창을 열어 `mine`만 고치고 → 남이 `field` 칸을 바꿈 → 저장 412 → 불러오기 → (`retype`이면 연 때의 값을 다시 적고) 저장.
 * 저장한 뒤의 서버 값 `value()`가 누를 때 칸에 보인 값과 같아야 한다. 칸이 `mine`과 같은 창(칸 하나)은 `own`으로 준다.
 */
async function rebased(p, { label, open, mine, other, field, value, own, retype }) {
  const name = `${label}(${retype ? '다시 적음' : '안 적음'})`;
  if (process.env.CRM_FLOW_W && !new RegExp(process.env.CRM_FLOW_W).test(name)) return note(`${name}: 건너뜀(CRM_FLOW_W)`);
  try {
    await open();
    const box = field();
    await box.waitFor();
    const opening = await box.inputValue();
    await mine?.();
    const theirs = await other();
    const save = () => submitAndWait(p, lastLayer(p).locator('[data-action="submit"]'), (r) => r.request().method() !== 'GET' && r.url().includes('/api/v1/'), name);
    const first = await save();
    await reloadHeld(p, name);
    // 불러오기가 끝나야 배너가 사라진다 — 내 입력이 남는 칸은 값만 봐서는 끝났는지 알 수 없다
    await p.getByRole('button', { name: RELOAD }).last().waitFor({ state: 'detached', timeout: RESPONSE_MS });
    const after = await shownAs(box, own ?? theirs);
    check(first.status() === 412 && plain(after) === plain(own ?? theirs), `${name}: ${first.status()} → 불러온 뒤 칸 "${after}"${own ? ' (내 입력)' : ` (남의 값 ${theirs})`}`);
    if (retype) await box.fill(opening.replace(/,(?=\d{3})/g, ''));
    const shown = await box.inputValue();
    const res = await save();
    const saved = await value();
    check(res.status() < 300 && plain(saved) === plain(shown), `${name}: 저장 ${res.status()}, 칸 "${shown}" · 서버 "${saved}"`);
  } catch (e) {
    check(false, `${name} 중단: ${e.message.split('\n').slice(0, 3).join(' / ')}`);
  }
}

async function rebasedSection({ a, a2, rep, repWindow, uom }) {
  const operator = await makeUser('w-ops', ['INTEGRATION_OPERATOR']);
  const ops = await userPage(operator.email); // 매핑 창을 쓰는 사람
  const ops2 = await userPage(operator.email); // 다른 곳에서 저장하는 사람
  for (const retype of [false, true]) {
    const k = retype ? 'R' : 'K';

    const made = await ok(a2, 'POST', '/products', { code: `WR${k}${tag}`.toUpperCase(), name: `W바탕상품${k} ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true });
    const product = () => ok(a2, 'GET', `/products/${made.id}`);
    await rebased(a, {
      label: '상품 수정',
      retype,
      open: async () => {
        await a.goto(`${base}/products/${made.id}`, { waitUntil: 'networkidle' });
        await a.getByRole('button', { name: '수정', exact: true }).click();
      },
      mine: () => lastLayer(a).getByLabel(/명칭/).fill(`W바탕 내 이름${k} ${tag}`),
      other: async () => (await ok(a2, 'PATCH', `/products/${made.id}`, { basePrice: '2345' }, `/products/${made.id}`), '2345'),
      field: () => lastLayer(a).getByLabel(/기준가/),
      value: async () => (await product()).basePrice,
    });

    const label = `W바${k}${tag}`.slice(0, 30);
    const created = await ok(a2, 'POST', '/admin/pipeline/stages', { label, allowsQuoteSend: false }, '/admin/pipeline');
    const stageId = created.stages.find((x) => x.label === label).id;
    const stage = async () => (await ok(a2, 'GET', '/admin/pipeline')).stages.find((x) => x.id === stageId);
    const theirLabel = `W남${k}${tag}`.slice(0, 30);
    await rebased(a, {
      label: '단계 수정',
      retype,
      open: async () => {
        await a.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
        await a.locator(`tr[data-row-id="${stageId}"] [data-action="update"]`).click();
      },
      mine: () => lastLayer(a).locator('[name="allowsQuoteSend"]').check(),
      other: async () => (await ok(a2, 'PATCH', `/admin/pipeline/stages/${stageId}`, { label: theirLabel }, '/admin/pipeline'), theirLabel),
      field: () => lastLayer(a).getByLabel(/표시명/),
      value: async () => (await stage()).label,
    });
    await ok(a2, 'POST', `/admin/pipeline/stages/${stageId}/actions/deactivate`, undefined, '/admin/pipeline');

    const role = await customRole(`W바탕역할${k}`, 'SALES_REP');
    const rolePath = `/admin/roles/${role.id}`;
    const mineName = `W내역할${k} ${tag}`;
    await rebased(a, {
      label: '역할 이름',
      retype,
      own: mineName,
      open: async () => {
        await a.goto(`${base}/admin/roles?role=${role.id}`, { waitUntil: 'networkidle' });
        await a.getByRole('button', { name: '이름 변경' }).click();
      },
      mine: () => lastLayer(a).getByLabel(/역할 이름/).fill(mineName),
      other: async () => (await ok(a2, 'PATCH', rolePath, { name: `W남역할${k} ${tag}` }, rolePath), `W남역할${k} ${tag}`),
      field: () => lastLayer(a).getByLabel(/역할 이름/),
      value: async () => (await ok(a2, 'GET', rolePath)).name,
    });

    const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const acc = await ok(rep, 'POST', '/accounts', { name: `W바탕할일고객${k} ${tag}` });
    const task = await ok(rep, 'POST', '/tasks', { title: `W바탕할일${k} ${tag}`, dueDate: day(3), accountId: acc.id });
    await rebased(repWindow, {
      label: 'Task 기한 변경',
      retype,
      open: async () => {
        await repWindow.goto(`${base}/tasks?task=${task.id}`, { waitUntil: 'networkidle' });
        await repWindow.getByRole('button', { name: '기한 변경' }).last().click();
      },
      other: async () => (await ok(rep, 'POST', `/tasks/${task.id}/actions/change-due`, { dueDate: day(10) }, `/tasks/${task.id}`), day(10)),
      field: () => lastLayer(repWindow).locator('[name="dueDate"]'),
      value: async () => (await ok(rep, 'GET', `/tasks/${task.id}`)).dueDate,
    });

    for (const [type, kind, target] of [['PRODUCT', '품목', await ok(a2, 'POST', '/products', { code: `WM${k}${tag}`.toUpperCase(), name: `W매핑상품${k} ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true })], ['CUSTOMER', '고객', await ok(rep, 'POST', '/accounts', { name: `W매핑고객${k} ${tag}` })]]) {
      const q = type === 'PRODUCT' ? target.code : target.name;
      const row = async () => (await ok(ops2, 'GET', `/integration/mappings?targetType=${type}&q=${encodeURIComponent(q)}`)).items.find((m) => m.id === target.id);
      const put = async (body) => {
        const res = await api(ops2, 'PUT', `/integration/mappings/${type}/${target.id}`, body, `"${(await row()).version ?? 0}"`);
        if (res.status >= 300) throw new Error(`매핑 저장 ${res.status}`);
      };
      const eid = `ERP-${type[0]}${k}-${tag}`;
      await put(type === 'PRODUCT' ? { erpId: eid, erpUom: 'EA' } : { erpId: eid });
      const open = async () => {
        await ops.goto(`${base}/admin/erp-mapping?target=${type}&q=${encodeURIComponent(q)}`, { waitUntil: 'networkidle' });
        await ops.locator(`tr[data-row-id="${target.id}"] button`).first().click();
      };
      if (type === 'PRODUCT')
        await rebased(ops, {
          label: `ERP 매핑 점검 ${kind}`,
          retype,
          open,
          mine: () => lastLayer(ops).locator('[name="erpItemId"]').fill(`${eid}-내`),
          other: async () => (await put({ erpId: eid, erpUom: 'BOX' }), 'BOX'),
          field: () => lastLayer(ops).locator('[name="erpUom"]'),
          value: async () => (await row()).erpUom,
        });
      else
        await rebased(ops, {
          label: `ERP 매핑 점검 ${kind}`,
          retype,
          own: `${eid}-내`,
          open,
          mine: () => lastLayer(ops).locator('[name="erpCustomerId"]').fill(`${eid}-내`),
          other: async () => (await put({ erpId: `${eid}-남` }), `${eid}-남`),
          field: () => lastLayer(ops).locator('[name="erpCustomerId"]'),
          value: async () => (await row()).erpId,
        });
    }
  }
}

/** 사용자 역할 창: 고치지 않은 목록은 남의 변경을 되돌리지 않는다 — A(꺼진 역할) · B(더했다 끔, 그 뒤 남의 역할을 끔) · C(배경 재조회) */
async function userRolesRebased({ a, a2 }) {
  if (process.env.CRM_FLOW_W && !new RegExp(process.env.CRM_FLOW_W).test('사용자 역할')) return note('사용자 역할: 건너뜀(CRM_FLOW_W)');
  const roles = async (id) => [...(await ok(a2, 'GET', `/admin/users/${id}`)).roles].sort().join();
  const others = (id) => ok(a2, 'PUT', `/admin/users/${id}/roles`, { roles: ['SALES_REP', 'INTEGRATION_OPERATOR'] }, `/admin/users/${id}`);
  const theirs = 'INTEGRATION_OPERATOR,SALES_REP';
  const box = (code) => lastLayer(a).locator(`[data-role="${code}"] input`);
  const save = () => lastLayer(a).locator('[data-action="submit"]');
  const open = async (id) => {
    await a.goto(`${base}/admin/users?user=${id}`, { waitUntil: 'networkidle' });
    await a.locator('.c-drawer').getByRole('button', { name: '역할 변경' }).click();
    await box('SALES_MANAGER').waitFor();
  };
  const press = () => submitAndWait(a, save(), (r) => r.request().method() === 'PUT', '역할 변경');
  const reloaded = () => a.getByRole('button', { name: RELOAD }).last().waitFor({ state: 'detached', timeout: RESPONSE_MS });
  for (const which of ['A', 'B', 'C']) {
    const name = `사용자 역할 ${which}`;
    try {
      const u = await makeUser(`w-roles${which}`, ['SALES_REP']);
      if (which === 'A') {
        const off = await customRole('W꺼질역할', 'SALES_REP');
        await setRoles(u.id, ['SALES_REP', off.code]);
        await deactivate(u.id);
        await ok(a2, 'POST', `/admin/roles/${off.id}/actions/deactivate`, undefined, `/admin/roles/${off.id}`);
        // 활성 구성원의 역할은 끌 수 없다 — 끈 뒤 다시 활성화한다(비활성 사용자는 역할을 바꿀 수 없다)
        await ok(a2, 'POST', `/admin/users/${u.id}/actions/reactivate`, undefined, `/admin/users/${u.id}`);
      }
      await open(u.id);
      if (which === 'C') {
        const idle = await save().isDisabled();
        await others(u.id);
        await later();
        await backToWindow(a);
        // 다시 읽은 것이 화면에 닿은 것을 본 뒤에 판정한다(닿지 않으면 여기서 실패)
        await lastLayer(a).getByText(/현재 역할:.*연동 운영자/).waitFor({ timeout: RESPONSE_MS });
        check(idle && (await save().isDisabled()) && (await roles(u.id)) === theirs, `${name}: 배경 재조회 전후 저장 잠김(${idle} → ${await save().isDisabled()}), 서버 ${await roles(u.id)}`);
        continue;
      }
      if (which === 'B') await box('SALES_MANAGER').check();
      await others(u.id);
      const first = await press();
      await reloadHeld(a, name);
      await reloaded();
      if (which === 'B') await box('SALES_MANAGER').uncheck();
      await lastLayer(a).locator('[data-role="INTEGRATION_OPERATOR"] input:checked').waitFor({ timeout: RESPONSE_MS });
      const shown = await box('INTEGRATION_OPERATOR').isChecked();
      check(first.status() === 412 && shown && (await save().isDisabled()) && (await roles(u.id)) === theirs, `${name}: ${first.status()} → 불러온 뒤 남이 더한 역할 ${shown ? '체크' : '해제'}, 저장 ${(await save().isDisabled()) ? '잠김' : '켜짐'}, 서버 ${await roles(u.id)}`);
      if (which === 'B') {
        await box('INTEGRATION_OPERATOR').uncheck();
        const res = await press();
        check(res.status() < 300 && (await roles(u.id)) === 'SALES_REP', `${name}: 남이 더한 역할을 직접 끄고 저장 ${res.status()}, 서버 ${await roles(u.id)}`);
      }
    } catch (e) {
      check(false, `${name} 중단: ${e.message.split('\n').slice(0, 3).join(' / ')}`);
    }
  }
}

async function sectionW() {
  // 시험 백엔드의 유휴 만료가 2분이라, 잠시 쓰지 않는 창의 세션을 이어 둔다
  const alive = setInterval(() => {
    for (const c of contexts) for (const page of c.pages()) page.evaluate(() => fetch('/api/v1/pipeline-stages')).catch(() => {});
  }, 40_000);
  try {
    await sectionWBody();
  } finally {
    clearInterval(alive);
  }
}

async function sectionWBody() {
  const mgr = await makeUser('w-mgr', ['SALES_MANAGER']);
  const rep = await makeUser('w-rep', ['SALES_REP']);
  const a = await adminPage();
  const a2 = await userPage(ADMIN); // 다른 곳의 운영 관리자
  const uom = (await ok(a2, 'GET', '/lookups/units-of-measure')).items[0].id;
  const product = await ok(a2, 'POST', '/products', { code: `W${tag}`.toUpperCase(), name: `W상품 ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true });
  const m = await userPage(mgr.email);
  const o = await userPage(rep.email); // 다른 곳에서 저장하는 사람
  const p = await userPage(rep.email);
  const pm = await userPage(mgr.email);
  const line = (quantity) => ({ lines: [{ productId: product.id, quantity, unitPrice: '1000', discountRate: '0' }] });
  const act = (page, q, no, verb, body) => ok(page, 'POST', `/quotations/${q}/revisions/${no}/actions/${verb}`, body, `/quotations/${q}/revisions/${no}`);
  const revise = (q) => ok(o, 'POST', `/quotations/${q}/actions/revise`, { fromRevisionNo: 1, reason: 'W개정' }, `/quotations/${q}`);
  const state = (q, no) => async () => {
    const r = await ok(o, 'GET', `/quotations/${q}/revisions/${no}`);
    return { status: r.status, version: r.version, terms: r.terms, quantities: r.lines.map((l) => l.quantity) };
  };
  const makeQuote = async (name, upTo) => {
    const acc = await ok(o, 'POST', '/accounts', { name: `W고객 ${tag} ${name}` });
    await ok(o, 'POST', '/contacts', { accountId: acc.id, name: `W담당 ${tag}` });
    const opp = await ok(o, 'POST', '/opportunities', { accountId: acc.id, name: `W기회 ${tag} ${name}` });
    const q = (await ok(o, 'POST', '/quotations', { opportunityId: opp.id, validUntil: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) })).id;
    // 발송은 견적 발송을 허용하는 단계에서만 된다
    const stage = (await ok(o, 'GET', '/pipeline-stages')).items.find((s) => s.allowsQuoteSend && s.isActive && s.category === 'OPEN');
    await ok(o, 'POST', `/opportunities/${opp.id}/actions/change-stage`, { stageId: stage.id }, `/opportunities/${opp.id}`);
    await ok(o, 'PUT', `/quotations/${q}/revisions/1/lines`, line('2'), `/quotations/${q}/revisions/1`);
    if (upTo !== 'DRAFT') await act(o, q, 1, 'submit');
    if (upTo === 'APPROVED' || upTo === 'SENT') await act(m, q, 1, 'approve');
    if (upTo === 'SENT') await act(o, q, 1, 'send', {});
    return { q, opp: opp.id };
  };
  const openButton = async (page, q, name) => {
    await page.goto(`${base}/quotes/${q}`, { waitUntil: 'networkidle' });
    const b = page.getByRole('button', { name: new RegExp(`^(▶ )?${name.replace('▶ ', '')}$`) }).first();
    if (await b.count()) await b.click();
    else {
      await page.getByRole('button', { name: '더보기' }).first().click();
      await page.getByRole('menuitem', { name: name.replace('▶ ', '') }).click();
    }
    await lastLayer(page).waitFor();
  };

  // ── 견적의 행위 창: 남이 다음 개정까지 진행 → 연 때의 개정 번호로 가고, 새 개정은 그대로
  const quoteCases = [
    { name: '발송 기록(승인된 2차)', from: 'APPROVED', by: 'rep', open: '▶ 발송 기록', first: (q) => act(o, q, 1, 'withdraw', { reason: 'W철회' }), then: ['submit', 'approve'], verb: 'send' },
    { name: '견적 철회', from: 'APPROVED', by: 'rep', open: '철회', first: (q) => act(o, q, 1, 'withdraw', { reason: 'W철회' }), then: ['submit', 'approve'], verb: 'withdraw' },
    { name: '견적 승인', from: 'PENDING', by: 'mgr', open: '승인', first: (q) => act(m, q, 1, 'reject', { reason: 'W반려' }), then: ['submit'], verb: 'approve' },
    { name: '견적 반려', from: 'PENDING', by: 'mgr', open: '반려', first: (q) => act(m, q, 1, 'reject', { reason: 'W반려' }), then: ['submit'], verb: 'reject' },
    { name: '승인 요청', from: 'DRAFT', by: 'rep', open: '▶ 승인 요청', first: async (q) => { await act(o, q, 1, 'submit'); await act(m, q, 1, 'reject', { reason: 'W반려' }); }, then: [], verb: 'submit' },
    { name: '거절 기록', from: 'SENT', by: 'rep', open: '거절 기록', first: (q) => act(o, q, 1, 'decline', { reason: 'W거절' }), then: ['submit', 'approve', 'send'], verb: 'decline' },
    { name: '수락 기록', from: 'SENT', by: 'rep', open: '▶ 고객 수락 기록', first: (q) => act(o, q, 1, 'decline', { reason: 'W거절' }), then: ['submit', 'approve', 'send'], verb: 'accept' },
  ];
  for (const c of quoteCases) {
    const { q } = await makeQuote(c.name, c.from === 'PENDING' ? 'PENDING' : c.from);
    const page = c.by === 'mgr' ? pm : p;
    await held(page, {
      label: c.name,
      open: async () => {
        // 수락 시각은 발송 이후의 분이어야 한다
        if (c.verb === 'accept') await sleep(61_000);
        await openButton(page, q, c.open);
        await fillRequired(lastLayer(page));
      },
      other: async () => {
        await c.first(q);
        await revise(q);
        for (const verb of c.then) await act(verb === 'approve' ? m : o, q, 2, verb, verb === 'send' ? {} : undefined);
      },
      read: state(q, 2),
      statuses: [404, 409, 412],
      url: new RegExp(`/revisions/1/actions/${c.verb}$`),
    });
  }

  // ── 개정 작성 창: 남이 먼저 개정을 만들면 거절(개정이 두 개 생기지 않는다)
  {
    const { q } = await makeQuote('개정', 'SENT');
    await held(p, {
      label: '개정 작성',
      open: async () => {
        await openButton(p, q, '개정 작성');
        await fillRequired(lastLayer(p));
      },
      other: () => revise(q),
      read: async () => (await ok(o, 'GET', `/quotations/${q}`)).latestRevisionNo,
      statuses: [409, 412],
    });
  }

  // ── 조건 창: 같은 개정의 남의 저장 → 412, 불러온 뒤 성공 / 새 개정(version 숫자가 같아도) → 옛 개정으로 거절
  for (const kind of ['같은 개정', '새 개정']) {
    const { q } = await makeQuote(`조건 ${kind}`, 'DRAFT');
    const rev = `/quotations/${q}/revisions/1`;
    await held(p, {
      label: `조건 수정(${kind})`,
      open: async () => {
        await p.goto(`${base}/quotes/${q}`, { waitUntil: 'networkidle' });
        await p.locator('[data-action="update"]').click();
        await lastLayer(p).locator('textarea').first().fill(`W내 조건 ${tag}`);
      },
      other: async () => {
        if (kind === '같은 개정') return ok(o, 'PATCH', rev, { terms: 'W남의 조건' }, rev);
        await act(o, q, 1, 'submit');
        await act(m, q, 1, 'reject', { reason: 'W반려' });
        return revise(q);
      },
      read: state(q, kind === '같은 개정' ? 1 : 2),
      statuses: [409, 412],
      url: /\/revisions\/1$/,
      retry: {},
    });
  }

  // ── 품목 표: 거절 뒤 바로 다시 저장해도 덮지 않고, 불러온 뒤 다시 적어 저장하면 성공
  for (const kind of ['같은 개정', '새 개정']) {
    const { q } = await makeQuote(`표 ${kind}`, 'DRAFT');
    const rev = `/quotations/${q}/revisions/1`;
    const qty = p.locator('input[aria-label="1행 수량"]');
    await held(p, {
      label: `품목 표(${kind})`,
      open: async () => {
        await p.goto(`${base}/quotes/${q}`, { waitUntil: 'networkidle' });
        await qty.fill('7');
      },
      other: async () => {
        if (kind === '같은 개정') return ok(o, 'PUT', `${rev}/lines`, line('5'), rev);
        await act(o, q, 1, 'submit');
        await act(m, q, 1, 'reject', { reason: 'W반려' });
        return revise(q);
      },
      read: state(q, kind === '같은 개정' ? 1 : 2),
      button: '[data-action="save-lines"]',
      url: /\/revisions\/1\/lines$/,
      retry: {
        afterReload: async () => {
          await p.locator('[data-action="discard-reload"]').click();
          await sleep(2000);
          await qty.fill('9');
        },
      },
    });
  }

  // ── 고객사·담당자 확인 창
  {
    const acc = await ok(o, 'POST', '/accounts', { name: `W보관고객 ${tag}` });
    const contact = await ok(o, 'POST', '/contacts', { accountId: acc.id, name: `W비활성담당 ${tag}` });
    for (const [label, plural, id, item, patch] of [['담당자 비활성화', 'contacts', contact.id, '비활성화', { jobTitle: 'W남의 직책' }], ['고객사 보관', 'accounts', acc.id, '보관', { phone: '02-000-1111' }]]) {
      await held(pm, {
        label,
        open: async () => {
          await pm.goto(`${base}/${plural}/${id}`, { waitUntil: 'networkidle' });
          await pm.getByRole('button', { name: '더보기' }).first().click();
          await pm.getByRole('menuitem', { name: item }).click();
          await fillRequired(lastLayer(pm));
        },
        other: () => ok(m, 'PATCH', `/${plural}/${id}`, patch, `/${plural}/${id}`),
        read: () => ok(o, 'GET', `/${plural}/${id}`),
      });
    }
  }

  // ── 영업기회 단계 역행 사유 창
  {
    const acc = await ok(o, 'POST', '/accounts', { name: `W단계고객 ${tag}` });
    const opp = await ok(o, 'POST', '/opportunities', { accountId: acc.id, name: `W단계기회 ${tag}` });
    const stages = (await ok(o, 'GET', '/pipeline-stages')).items.filter((s) => s.category === 'OPEN' && s.isActive).sort((x, y) => x.sortOrder - y.sortOrder);
    await ok(o, 'POST', `/opportunities/${opp.id}/actions/change-stage`, { stageId: stages[1].id }, `/opportunities/${opp.id}`);
    await held(p, {
      label: '영업기회 단계 변경',
      open: async () => {
        await p.goto(`${base}/opportunities/${opp.id}`, { waitUntil: 'networkidle' });
        await p.locator(`[data-slot="stage-bar"] [data-stage-id="${stages[0].id}"]`).click();
        await fillRequired(lastLayer(p));
      },
      other: () => ok(o, 'PATCH', `/opportunities/${opp.id}`, { name: `W남의 이름 ${tag}` }, `/opportunities/${opp.id}`),
      read: async () => (await ok(o, 'GET', `/opportunities/${opp.id}`)).stage.id,
      // 412를 받아도 사유 창과 적은 사유가 남고, 불러온 뒤 같은 창에서 저장된다
      retry: {
        afterReload: async () => {
          await sleep(1500);
          const reason = await lastLayer(p).locator('textarea').first().inputValue({ timeout: 2000 }).catch(() => null);
          check(reason === 'H-DOC-1', `역행 사유 창: 412 뒤 불러와도 적은 사유 ${reason === 'H-DOC-1' ? '그대로' : `없음(${reason})`}`);
        },
      },
    });
  }

  // ── Lead 단계 이동 확인 창: 연 때의 version으로만 간다. 불러온 뒤 다시 열어 옮긴다
  {
    const lead = await ok(o, 'POST', '/leads', { companyName: `W리드 ${tag}`, contactName: '송하준' });
    const openMove = () => p.locator('[data-slot="stage-bar"] [data-stage-id="CONTACTING"]').click();
    await held(p, {
      label: 'Lead 단계 이동',
      open: async () => {
        await p.goto(`${base}/leads/${lead.id}`, { waitUntil: 'networkidle' });
        await openMove();
        await lastLayer(p).waitFor();
      },
      other: () => ok(o, 'PATCH', `/leads/${lead.id}`, { contactName: '남의 담당' }, `/leads/${lead.id}`),
      read: async () => (await ok(o, 'GET', `/leads/${lead.id}`)).status,
      retry: { afterReload: async () => { await sleep(1500); await openMove(); } },
    });
  }

  // ── 상품·단계 수정: 412 뒤 불러와 저장해도 내가 고치지 않은 칸은 남의 값이 남는다
  {
    const made = await ok(a2, 'POST', '/products', { code: `WE${tag}`.toUpperCase(), name: `W수정상품 ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true });
    const now = () => ok(a2, 'GET', `/products/${made.id}`);
    await held(a, {
      label: '상품 수정',
      open: async () => {
        await a.goto(`${base}/products/${made.id}`, { waitUntil: 'networkidle' });
        await a.getByRole('button', { name: '수정', exact: true }).click();
        await lastLayer(a).getByLabel(/명칭/).fill(`W내 상품명 ${tag}`);
      },
      other: () => ok(a2, 'PATCH', `/products/${made.id}`, { basePrice: '2000' }, `/products/${made.id}`),
      read: now,
      retry: {},
    });
    if (!process.env.CRM_FLOW_W || new RegExp(process.env.CRM_FLOW_W).test('상품 수정')) {
      const after = await now();
      check(after.name === `W내 상품명 ${tag}` && Number(after.basePrice) === 2000, `상품 수정 412 → 불러오기 → 저장: 명칭 "${after.name}", 남이 바꾼 기준가 ${after.basePrice}`);
    }

    const label = `W수${tag}`.slice(0, 30);
    const mine = `W내${tag}`.slice(0, 30);
    const created = await ok(a2, 'POST', '/admin/pipeline/stages', { label, allowsQuoteSend: false }, '/admin/pipeline');
    const id = created.stages.find((x) => x.label === label).id;
    const stageNow = async () => (await ok(a2, 'GET', '/admin/pipeline')).stages.find((x) => x.id === id);
    await held(a, {
      label: '단계 수정',
      open: async () => {
        await a.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
        await a.locator(`tr[data-row-id="${id}"] [data-action="update"]`).click();
        await lastLayer(a).getByLabel(/표시명/).fill(mine);
      },
      other: () => ok(a2, 'PATCH', `/admin/pipeline/stages/${id}`, { allowsQuoteSend: true }, '/admin/pipeline'),
      read: stageNow,
      retry: {},
    });
    if (!process.env.CRM_FLOW_W || new RegExp(process.env.CRM_FLOW_W).test('단계 수정')) {
      const after = await stageNow();
      check(after.label === mine && after.allowsQuoteSend === true, `단계 수정 412 → 불러오기 → 저장: 표시명 "${after.label}", 남이 켠 견적 발송 ${after.allowsQuoteSend}`);
    }
    await ok(a2, 'POST', `/admin/pipeline/stages/${id}/actions/deactivate`, undefined, '/admin/pipeline');
  }

  // ── 운영 관리자 화면
  {
    const user = await makeUser('w-target', ['SALES_REP']);
    await held(a, {
      label: '사용자 비활성 전환',
      open: async () => {
        await a.goto(`${base}/admin/users?user=${user.id}`, { waitUntil: 'networkidle' });
        await a.locator('[data-action="deactivate"]').click();
      },
      other: () => ok(a2, 'PATCH', `/admin/users/${user.id}`, { displayName: `W남의 이름 ${tag}` }, `/admin/users/${user.id}`),
      read: async () => (await ok(a2, 'GET', `/admin/users/${user.id}`)).status,
    });
    await held(a, {
      label: '상품 비활성 전환',
      open: async () => {
        await a.goto(`${base}/products/${product.id}`, { waitUntil: 'networkidle' });
        await a.locator('[data-action="deactivate"]').click();
      },
      other: () => ok(a2, 'PATCH', `/products/${product.id}`, { name: `W남의 상품 ${tag}` }, `/products/${product.id}`),
      read: async () => (await ok(a2, 'GET', `/products/${product.id}`)).isActive,
    });
    const role = await customRole('W역할', 'SALES_REP');
    await held(a, {
      label: '역할 비활성화',
      open: async () => {
        await a.goto(`${base}/admin/roles?role=${role.id}`, { waitUntil: 'networkidle' });
        await a.locator('[data-record="role"] [data-action="deactivate"]').click();
      },
      other: () => ok(a2, 'PATCH', `/admin/roles/${role.id}`, { name: `W남의 역할 ${tag}` }, `/admin/roles/${role.id}`),
      read: async () => (await ok(a2, 'GET', `/admin/roles/${role.id}`)).isActive,
    });
    const company = await ok(a2, 'GET', '/admin/company');
    await held(a, {
      label: '회사 설정',
      open: async () => {
        await a.goto(`${base}/admin/company`, { waitUntil: 'networkidle' });
        await a.getByLabel('기업명').fill(`W내 기업명 ${tag}`);
      },
      other: () => ok(a2, 'PATCH', '/admin/company', { name: `W남의 기업명 ${tag}` }, '/admin/company'),
      read: async () => (await ok(a2, 'GET', '/admin/company')).name,
      button: '[data-action="save-company"]',
    });
    await ok(a2, 'PATCH', '/admin/company', { name: company.name }, '/admin/company');

    const set = (await ok(a2, 'GET', '/admin/code-sets')).items[0];
    const value = await ok(a2, 'POST', `/admin/code-sets/${set.id}/values`, { code: `W${tag}`.toUpperCase(), label: `W코드 ${tag}`, sortOrder: 990, requiresNote: false });
    const valuePath = `/admin/code-sets/${set.id}/values/${value.id}`;
    await held(a, {
      label: '코드 편집',
      open: async () => {
        await a.goto(`${base}/admin/codes`, { waitUntil: 'networkidle' });
        await a.getByRole('button', { name: `코드 편집: W코드 ${tag}` }).click();
        await lastLayer(a).getByLabel('표시명').fill(`W내 코드 ${tag}`);
      },
      other: () => ok(a2, 'PATCH', valuePath, { label: `W남의 코드 ${tag}` }, valuePath),
      read: async () => (await ok(a2, 'GET', valuePath)).label,
    });

    const made = await ok(a2, 'POST', '/admin/pipeline/stages', { label: `W단계${tag}`.slice(0, 30), allowsQuoteSend: false }, '/admin/pipeline');
    const stage = made.stages.find((x) => x.label === `W단계${tag}`.slice(0, 30));
    const stageNow = async () => (await ok(a2, 'GET', '/admin/pipeline')).stages.find((x) => x.id === stage.id);
    await held(a, {
      label: '단계 비활성화',
      open: async () => {
        await a.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
        await a.locator(`tr[data-row-id="${stage.id}"] [data-action="deactivate"]`).click();
      },
      other: () => ok(a2, 'PATCH', `/admin/pipeline/stages/${stage.id}`, { label: `W남의${tag}`.slice(0, 30) }, '/admin/pipeline'),
      read: async () => (await stageNow()).isActive,
    });
    await ok(a2, 'POST', `/admin/pipeline/stages/${stage.id}/actions/deactivate`, undefined, '/admin/pipeline');
  }

  // ── 412 → 불러오기 → (안 적음 / 다시 적음) → 저장: 보이는 값과 서버 값이 같다(screen-spec §10 저장의 바탕)
  await rebasedSection({ a, a2, rep: o, repWindow: p, uom });
  await userRolesRebased({ a, a2 });

  // ── 담당자·고객사: 저장 없이 창에 돌아와 요약 보기가 된 경우 — 적었으면 줄 하나, 열기만 했으면 없음, 옛 값은 DOM 어디에도 없다
  {
    const owner = await makeUser('w-sfrom', ['SALES_REP']);
    const next = await makeUser('w-sto', ['SALES_REP']);
    const s = await userPage(owner.email);
    for (const typed of [true, false]) {
      const secrets = [`7${String(Date.now()).slice(-9)}`, '02-000-9876', `W직책 ${tag}`];
      const acc = await ok(s, 'POST', '/accounts', { name: `W요약 ${tag} ${typed}`, jurisdiction: 'KR', registrationType: 'BRN', registrationNo: secrets[0], phone: secrets[1], duplicateOverrideReason: 'W 시험 자료' });
      const contact = await ok(s, 'POST', '/contacts', { accountId: acc.id, name: `W요약담당 ${tag}`, jobTitle: secrets[2] });
      for (const [kind, plural, id, hidden] of [['담당자', 'contacts', contact.id, [secrets[2]]], ['고객사', 'accounts', acc.id, secrets.slice(0, 2)]]) {
        await s.goto(`${base}/${plural}/${id}`, { waitUntil: 'networkidle' });
        await s.getByRole('button', { name: '수정', exact: true }).click();
        if (typed) await lastLayer(s).locator('input[type="text"]:not([role="combobox"])').first().fill(`W입력 ${tag}`);
        await ok(m, 'POST', `/${plural}/${id}/actions/transfer`, { ownerUserId: next.id }, `/${plural}/${id}`);
        await later();
        await backToWindow(s);
        await sleep(4000);
        const remains = await s.evaluate((vs) => {
          const all = document.documentElement.innerHTML + [...document.querySelectorAll('input, textarea, select')].map((e) => e.value).join(' ');
          return vs.filter((v) => all.includes(v));
        }, [...hidden, `W입력 ${tag}`]);
        const windows = await s.locator('.c-layer').count();
        const summary = await s.locator('[data-access-level="SUMMARY"]').count();
        check(windows === 0 && summary === 1 && remains.length === 0 && (await lostCount(s)) === (typed ? 1 : 0), `${kind} 창 복귀(${typed ? '적음' : '열기만'}): 창 ${windows}개, 요약 ${summary}, 남은 옛 값 ${JSON.stringify(remains)}, 줄 ${await lostCount(s)}개`);
      }
    }
  }

  // ── 저장 404: Task 수정, 견적 품목 표
  {
    const next = await makeUser('w-nto', ['SALES_REP']);
    const t = await ok(o, 'POST', '/tasks', { title: `W할일 ${tag}`, dueDate: new Date().toISOString().slice(0, 10), accountId: (await ok(o, 'POST', '/accounts', { name: `W할일고객 ${tag}` })).id });
    await p.goto(`${base}/tasks?task=${t.id}`, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: '더보기' }).last().click();
    await p.getByRole('menuitem', { name: '수정' }).click();
    await lastLayer(p).locator('input[type="text"]:not([role="combobox"])').first().fill(`W입력 ${tag}`);
    await ok(m, 'POST', `/tasks/${t.id}/actions/reassign`, { ownerUserId: next.id }, `/tasks/${t.id}`);
    const saved = await submitAndWait(p, lastLayer(p).locator('[data-action="submit"]'), (r) => r.request().method() === 'PATCH', 'Task 저장');
    await sleep(4000);
    check(saved.status() === 404 && (await lostCount(p)) === 1 && !(await p.locator('body').innerText()).includes(`W입력 ${tag}`), `Task 수정 저장 → ${saved.status()}: 미저장 줄 ${await lostCount(p)}개`);

    const { q, opp } = await makeQuote('404', 'DRAFT');
    await p.goto(`${base}/quotes/${q}`, { waitUntil: 'networkidle' });
    await p.locator('input[aria-label="1행 수량"]').fill('7');
    await ok(m, 'POST', `/opportunities/${opp}/actions/transfer`, { ownerUserId: next.id }, `/opportunities/${opp}`);
    const res = await submitAndWait(p, p.locator('[data-action="save-lines"]'), (r) => r.request().method() === 'PUT', '품목 저장');
    await sleep(4000);
    check(res.status() === 404 && (await p.locator('input[aria-label="1행 수량"]').count()) === 0 && (await lostCount(p)) === 1, `품목 표 저장 → ${res.status()}: 미저장 줄 ${await lostCount(p)}개`);
  }
}

const SECTIONS = { w: sectionW, h: sectionH, g: sectionG, a: sectionA, b: sectionB, c: sectionC, d: sectionD, e: sectionE, f: sectionF, p6: sectionP6 };

async function main() {
  const wanted = process.argv.slice(2);
  const names = wanted.length ? wanted : ['a', 'b', 'c', 'e', 'f', 'g', 'h', 'w', 'p6', 'd'];
  const server = await createServer({ root: FRONTEND_DIR, logLevel: 'error', server: { port: PORT, strictPort: true, host: 'localhost' } });
  await server.listen();
  base = `http://localhost:${PORT}`;
  browser = await chromium.launch();
  try {
    for (const name of names) {
      section = name;
      steps = [];
      traffic = [];
      submitFailures = [];
      console.log(`--- ${name} 시작 ${stamp()}`);
      try {
        await SECTIONS[name]();
      } catch (e) {
        check(false, `흐름 중단: ${e.message.split('\n').slice(0, 4).join(' / ')}`);
      }
      const failed = steps.filter((s) => !s.ok).length;
      failedTotal += failed;
      writeFileSync(path.join(OUT, `live-p7-flow-${name}.md`), `# live-p7-flow ${name}\n\n${steps.map((s) => `- ${s.note ? '참고' : s.ok ? '통과' : '**실패**'} ${s.text}`).join('\n')}\n\n실패 ${failed}건\n`);
      if (failed) writeFileSync(path.join(OUT, `live-p7-flow-${name}-failure.log`), [...submitFailures, '', ...traffic, ''].join('\n'));
      console.log(`--- ${name} 끝 ${stamp()} 실패 ${failed}`);
      admin = undefined;
      for (const c of contexts.splice(0)) await c.close().catch(() => {});
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (pageErrors.length) console.log(`페이지 오류 ${pageErrors.length}건: ${pageErrors.slice(0, 5).join(' | ')}`);
  console.log(`live-p7-flow: 실패 ${failedTotal}`);
  process.exit(failedTotal || pageErrors.length ? 1 : 0);
}

await main();
