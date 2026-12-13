/* global document, window, location -- page.evaluate 안의 브라우저 코드가 쓴다 */
// V8-FE-b 대시보드 실서버 브라우저 대조 — 개발 서버(vite, `/api` 프록시)로 **실제 백엔드**에 붙어 역할별 화면을 확인한다(수동 실행, CI 아님).
//
//   (백엔드를 띄우고 시드 + 영업 담당자 2명을 둔다. 영업기회·견적은 스크립트가 직접 만든다. CRM_AUTH_ALLOWED_ORIGINS='["http://localhost:5199"]')
//   (CRM_LIVE_REP2_EMAIL은 선택 — 없으면 운영 관리자 API로 두 번째 영업 담당자를 만든다)
//   CRM_DEV_API=http://127.0.0.1:18171 CRM_LIVE_REP_EMAIL=… CRM_LIVE_MANAGER_EMAIL=… CRM_LIVE_OPERATOR_EMAIL=… CRM_LIVE_USER_PASSWORD=… CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… npm run live-dashboard-flow
//
// 로그인(UI): 영업 담당자 2 · 영업 관리자 · 운영 관리자 · 연동 운영자 = 5회(+ 시작할 때 두 영업 담당자가 자기 고객·영업기회·견적을 API로 만든다 — 빈 DB에서도 통과해야 하므로 기존 데이터를 전제하지 않는다).
// 결과: docs/dashboard-check/live-flow.md, 스크린샷 docs/screenshots/dashboard-live-*.png. 실패가 하나라도 있으면 종료 코드 1.
import { chromium } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(FRONTEND_DIR, 'docs/dashboard-check');
const SHOTS = path.join(FRONTEND_DIR, 'docs/screenshots');
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });

const API = process.env.CRM_DEV_API ?? 'http://127.0.0.1:8000';
process.env.CRM_DEV_API = API;
const PASS = process.env.CRM_LIVE_USER_PASSWORD;
const ADMIN_PASS = process.env.CRM_LIVE_ADMIN_PASSWORD;
const ACCOUNTS = {
  rep1: [process.env.CRM_LIVE_REP_EMAIL, PASS],
  rep2: [process.env.CRM_LIVE_REP2_EMAIL, PASS],
  mgr: [process.env.CRM_LIVE_MANAGER_EMAIL, PASS],
  admin: [process.env.CRM_LIVE_ADMIN_EMAIL, ADMIN_PASS],
  operator: [process.env.CRM_LIVE_OPERATOR_EMAIL, PASS],
};
const PORT = Number(process.env.CRM_FLOW_PORT ?? 5199);
for (const [k, [e, p]] of Object.entries(ACCOUNTS)) if ((!e && k !== 'rep2') || !p) throw new Error(`${k} 계정 환경 변수가 필요하다`);

const steps = [];
const facts = [];
const ok = (m) => steps.push({ ok: true, text: m });
const bad = (m) => steps.push({ ok: false, text: m });
const check = (cond, m) => (cond ? ok(m) : bad(m));
const fact = (m) => facts.push(m);
const consoleMsgs = [];
const reportReqs = [];

async function newPage(browser, base, key, width = 1440, passwordOverride) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(`[${key}] [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleMsgs.push(`[${key}] [pageerror] ${e.message}`));
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/reports/')) reportReqs.push({ key, url: new URL(r.url()).pathname + new URL(r.url()).search });
  });
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(ACCOUNTS[key][0]);
  await page.getByLabel('비밀번호').fill(passwordOverride ?? ACCOUNTS[key][1]);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  consoleMsgs.length = 0; // 로그인 화면의 로그아웃 상태 /auth/me 401은 정상
  return { ctx, page };
}

const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(SHOTS, `dashboard-live-${name}.png`), fullPage: true, ...opts });

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => document.querySelector('[data-area]') && ![...document.querySelectorAll('[data-area] [data-state-region]')].some((e) => e.getAttribute('data-state') === 'loading'), null, { timeout: 15000 }).catch(() => {});
}

async function open(page, base, query) {
  await page.goto(`${base}/dashboard${query}`, { waitUntil: 'networkidle' });
  await settle(page);
}

const grab = (page) =>
  page.evaluate(() => {
    const t = (el) => (el?.innerText ?? '').replace(/\s+/g, ' ').trim();
    const rows = (sel) => [...document.querySelectorAll(`${sel} tbody tr`)].map((tr) => [...tr.children].map((c) => t(c)));
    return {
      areas: Object.fromEntries(
        [...document.querySelectorAll('[data-area]')].map((a) => [
          a.dataset.area,
          { text: t(a), state: a.querySelector('[data-state-region]')?.getAttribute('data-state') ?? null, def: t(a.querySelector('.c-dash-def')), asof: t(a.querySelector('.c-dash-asof')), note: t(a.querySelector('.c-dash-note')) },
        ]),
      ),
      pipelineTotal: t(document.querySelector('[data-slot="pipeline-total"]')),
      stages: rows('[data-slot="pipeline-stages"]'),
      closeStats: t(document.querySelector('[data-slot="close-stats"]')),
      lost: rows('[data-slot="lost-reasons"]'),
      owners: rows('[data-slot="owners"]'),
      quotationTotal: t(document.querySelector('[data-slot="quotation-total"]')),
      quotes: rows('[data-slot="quotation-statuses"]'),
      filter: t(document.querySelector('[data-slot="period"]')),
      alerts: [...document.querySelectorAll('[role="alert"]')].map((e) => t(e)),
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      url: location.pathname + location.search,
      menu: [...document.querySelectorAll('a')].filter((a) => a.getAttribute('href') === '/dashboard').length,
      body: t(document.querySelector('main') ?? document.body),
    };
  });

const api = (page, p) =>
  page.evaluate(async (p) => {
    const res = await fetch(`/api/v1${p}`);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, p);

/** 조건 대기: 화면 텍스트에 기대 문구가 나타날 때까지(기본 제한 시간 안에서) 기다린다. 끝내 안 나타나면 false — 호출한 쪽의 check가 실패로 남긴다 */
const waitText = (page, selector, text) =>
  page
    .waitForFunction(([s, t]) => [...document.querySelectorAll(s)].some((e) => (e.textContent ?? '').includes(t)), [selector, text])
    .then(() => true, () => false);

const moneyDigits = (s) => s.replace(/[^0-9.]/g, '');

const tag = Date.now().toString(36);
// 아래 "직접 입력" 단계가 쓰는 기간 — 시드 영업기회의 예상 수주일은 이 안에 둔다(기간 안의 파이프라인이 비지 않게)
const CUSTOM_FROM = '2026-12-01';
const CUSTOM_TO = '2026-12-31';
const SEED_CLOSE = '2026-12-20';

/** 같은 출처 fetch(세션 쿠키·CSRF) — 시드용 */
const call = (page, method, p, body) =>
  page.evaluate(
    async ([method, p, body]) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken };
      if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
      const res = await fetch(`/api/v1${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    [method, p, body],
  );

/** 영업 담당자가 자기 고객·영업기회(기간 안 예상 수주일)·견적 하나를 만든다 — 빈 DB에서도 네 영역이 값을 갖게 한다 */
async function seedOwn(page, label, amount) {
  const must = (r, what) => {
    if (r.status !== 201) throw new Error(`시드 ${label} ${what} 실패 ${r.status} ${JSON.stringify(r.body?.errors ?? r.body?.code ?? '')}`);
    return r.body;
  };
  const acc = must(await call(page, 'POST', '/accounts', { name: `대시보드흐름 고객 ${label} ${tag}` }), '고객');
  const opp = must(await call(page, 'POST', '/opportunities', { name: `대시보드흐름 기회 ${label} ${tag}`, accountId: acc.id, expectedAmount: { currency: 'KRW', amount }, expectedCloseDate: SEED_CLOSE }), '영업기회');
  must(await call(page, 'POST', '/quotations', { opportunityId: opp.id, validUntil: '2099-12-31' }), '견적');
}

async function main() {
  const server = await createServer({ root: FRONTEND_DIR, logLevel: 'error', server: { port: PORT, strictPort: true, host: 'localhost' } });
  await server.listen();
  const base = `http://localhost:${PORT}`;
  const browser = await chromium.launch();
  const kanban = async (page) => {
    await page.goto(`${base}/opportunities?view=kanban`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('.c-kcol') && !document.querySelector('[data-state-region="kanban-column"][data-state="loading"]'), null, { timeout: 15000 }).catch(() => {});
    return page.evaluate(() => [...document.querySelectorAll('.c-kcol')].map((c) => [c.querySelector('.c-kl1')?.childNodes[0]?.textContent?.trim(), c.querySelector('.c-kn')?.textContent?.trim(), c.querySelector('.c-ksum')?.textContent?.trim()]));
  };
  try {
    // ================================================================ 시드 — 각 영업 담당자가 자기 데이터를 만든다(기존 데이터를 전제하지 않는다)
    if (!ACCOUNTS.rep2[0]) {
      // 두 번째 영업 담당자가 환경 변수로 주어지지 않으면 운영 관리자 API로 만든다(README 시드에는 영업 담당자가 한 명뿐이다)
      const email = `dashboard-rep2-${tag}@example.invalid`;
      const { ctx, page } = await newPage(browser, base, 'admin');
      const r = await call(page, 'POST', '/admin/users', { email, displayName: `대시보드흐름 담당자2 ${tag}`, password: PASS, roles: ['SALES_REP'] });
      if (r.status !== 201) throw new Error(`시드 두 번째 영업 담당자 만들기 실패 ${r.status} ${JSON.stringify(r.body?.errors ?? r.body?.code ?? '')}`);
      ACCOUNTS.rep2[0] = email;
      await ctx.close();
      // 관리자가 만든 사용자는 첫 로그인 뒤 비밀번호를 바꿔야 업무 API를 쓸 수 있다(P4-C, 403 PASSWORD_CHANGE_REQUIRED) — 실행마다 만든 값으로 바꾼다(출력 안 함)
      const newPw = randomBytes(12).toString('hex');
      const first = await newPage(browser, base, 'rep2', 1440, PASS);
      const ch = await call(first.page, 'POST', '/auth/password', { currentPassword: PASS, newPassword: newPw });
      if (ch.status !== 204) throw new Error(`시드 두 번째 영업 담당자 비밀번호 변경 실패 ${ch.status} ${JSON.stringify(ch.body?.errors ?? ch.body?.code ?? '')}`);
      const meAfter = await api(first.page, '/auth/me');
      if (meAfter.status !== 200 || meAfter.body?.mustChangePassword !== false) throw new Error(`시드 두 번째 영업 담당자 비밀번호 변경 뒤 mustChangePassword가 false가 아니다(me ${meAfter.status}, ${meAfter.body?.mustChangePassword})`);
      ACCOUNTS.rep2[1] = newPw;
      await first.ctx.close();
    }
    for (const [key, amount] of [['rep1', '2000000'], ['rep2', '3000000']]) {
      const { ctx, page } = await newPage(browser, base, key);
      await seedOwn(page, key, amount);
      await ctx.close();
    }
    ok('시드: 영업 담당자 2명이 각자 고객·영업기회(예상 수주일 기간 안)·견적을 API로 만들었다');

    // ================================================================ 영업 담당자 둘 / 영업 관리자 — 전체 기간
    const data = {};
    for (const key of ['rep1', 'rep2', 'mgr']) {
      const { ctx, page } = await newPage(browser, base, key);
      await open(page, base, '?period=all');
      const g = await grab(page);
      data[key] = g;
      check(g.menu > 0, `[${key}] 메뉴에 대시보드가 보인다`);
      check(Object.values(g.areas).every((a) => a.state === 'success'), `[${key}] 전체 기간: 네 영역 모두 정상(${Object.entries(g.areas).map(([k, a]) => `${k.replace('dashboard-', '')}=${a.state}`).join(', ')})`);
      check(g.scrollW <= g.innerW, `[${key}] 1440 가로 스크롤 없음`);
      await shot(page, `${key}-all-1440`);
      fact(`[${key}] ${g.pipelineTotal} / 단계 ${JSON.stringify(g.stages)} / 성공·실패 ${g.closeStats} / 담당자 ${JSON.stringify(g.owners)} / 견적 ${g.quotationTotal} ${JSON.stringify(g.quotes)}`);
      // API 원본과 화면
      const p = await api(page, '/reports/pipeline-summary');
      const o = await api(page, '/reports/owner-performance');
      const q = await api(page, '/reports/quotation-summary');
      const c = await api(page, '/reports/close-performance');
      fact(`[${key}] 응답 definition — pipeline: ${p.body.definition} | close: ${c.body.definition} | owners: ${o.body.definition} | quotations: ${q.body.definition}`);
      fact(`[${key}] 응답 금액 — totalAmounts ${JSON.stringify(p.body.totalAmounts)} · won ${JSON.stringify(c.body.won.amounts)} · successRate ${c.body.successRate}`);
      const defs = Object.values(g.areas).map((a) => a.def);
      fact(`[${key}] 화면 ⓘ: ${JSON.stringify(defs)}`);
      check(defs.every((d) => d.startsWith('ⓘ ') && d.length > 20 && !/[A-Z]+_[A-Z0-9_]+_V\d/.test(d)), `[${key}] 화면 ⓘ는 정의 본문(서버 definition 코드 글자가 아니다)`);
      check(g.stages.every((s, i) => s[0] === p.body.stages.sort((a, b) => a.sortOrder - b.sortOrder)[i].label && s[1] === `${p.body.stages[i].count}건`), `[${key}] 단계 건수 = 응답`);
      // 영업기회 목록 total과 같은지(진행 중, 단계별)
      let same = true;
      for (const s of p.body.stages) {
        const l = await api(page, `/opportunities?status=OPEN&stageId=${s.stageId}&pageSize=1`);
        if (l.body.total !== s.count) same = false;
      }
      check(same, `[${key}] 단계별 건수 = 영업기회 목록(진행 중·단계) total`);
      // Kanban 열 건수
      const kb = await kanban(page);
      fact(`[${key}] Kanban 열 ${JSON.stringify(kb)}`);
      check(g.stages.length === kb.length && g.stages.every((s, i) => s[0] === kb[i][0] && s[1] === kb[i][1]), `[${key}] 단계별 건수·이름 = Kanban 열 머리`);
      check(g.stages.every((s, i) => moneyDigits(kb[i][2] ?? '') === moneyDigits(s[2])), `[${key}] 단계별 금액 = Kanban 열 합계`);
      await shot(page, `${key}-kanban`, { fullPage: false });
      await ctx.close();
    }
    const mine1 = data.rep1.owners.map((r) => r[0]);
    const mine2 = data.rep2.owners.map((r) => r[0]);
    // 시드 사용자 표시 이름은 `영업 담당자(개발용 · sales-rep)` 형식으로 구분되지만 같은 역할을 다른 이메일로 다시 시드한 경우까지 고려해 — 줄 수와 진행 중 건수(= 자기 파이프라인 합)로 구분한다
    const openOf = (g) => g.stages.reduce((a, s) => a + parseInt(s[1], 10), 0);
    check(mine1.length === 1 && mine2.length === 1 && data.rep1.owners[0][3] === `${openOf(data.rep1)}건` && data.rep2.owners[0][3] === `${openOf(data.rep2)}건`, `영업 담당자 담당자별 실적: 각자 자기 한 줄만, 진행 중 = 자기 파이프라인 합(${data.rep1.owners[0][3]} / ${data.rep2.owners[0][3]})`);
    check(data.mgr.owners.length >= 2, `영업 관리자 담당자별 실적 ${data.mgr.owners.length}줄(${data.mgr.owners.map((r) => r[0]).join(', ')})`);
    const sum = (g) => g.stages.reduce((a, s) => a + parseInt(s[1], 10), 0);
    check(sum(data.rep1) + sum(data.rep2) < sum(data.mgr) || sum(data.rep1) + sum(data.rep2) <= sum(data.mgr), `파이프라인 건수: 담당자1 ${sum(data.rep1)} + 담당자2 ${sum(data.rep2)} ≤ 관리자 ${sum(data.mgr)}(관리자 = 전체)`);

    // ================================================================ 영업 관리자 — 기간·오류·390
    {
      const { ctx, page } = await newPage(browser, base, 'mgr');
      await open(page, base, '');
      let g = await grab(page);
      fact(`[mgr] 기본(이번 달) ${g.filter} · 파이프라인 ${g.pipelineTotal} · 성공·실패 ${g.closeStats}`);
      await shot(page, 'mgr-month-1440');
      const quoteMonth = JSON.stringify(g.quotes);
      check(g.areas['dashboard-quotations'].note.includes('기간 필터 적용 안 함'), '견적 현황 머리에 "기간 필터 적용 안 함" 표기');
      // 분기·직접 입력·전체 전환(화면 조작)
      await page.getByRole('radio', { name: '분기별' }).check().catch(async () => page.getByText('분기별', { exact: true }).click());
      await settle(page);
      g = await grab(page);
      check(JSON.stringify(g.quotes) === quoteMonth && g.areas['dashboard-quotations'].note.includes('기간 필터 적용 안 함'), '분기별: 견적 현황 그대로 + 표기 유지');
      fact(`[mgr] 분기 ${g.url} ${g.filter}`);
      await shot(page, 'mgr-quarter-1440');
      await page.getByText('직접 입력', { exact: true }).click();
      await settle(page);
      g = await grab(page);
      check(JSON.stringify(g.quotes) === quoteMonth, '직접 입력: 견적 현황 그대로');
      await shot(page, 'mgr-custom-initial-1440');
      // 시작일 > 종료일
      const before = reportReqs.length;
      const inputs = page.locator('[data-slot="period"] input[type="date"]');
      await inputs.nth(0).fill('2026-12-10');
      await inputs.nth(1).fill('2026-12-01');
      await waitText(page, '[role="alert"]', '시작일이 종료일보다 늦을 수 없습니다.');
      await page.waitForLoadState('networkidle');
      g = await grab(page);
      const sent = reportReqs.slice(before).filter((r) => r.url.includes('from=2026-12-10') && r.url.includes('to=2026-12-01') && !r.url.includes('quotation'));
      check(sent.length === 0, '시작일 > 종료일: 서버 요청을 보내지 않는다(제출 전 차단)');
      check(g.alerts.some((a) => a.includes('시작일이 종료일보다 늦을 수 없습니다.')), `시작일 > 종료일: 기간 필터 아래 안내(${JSON.stringify(g.alerts)})`);
      fact(`[mgr] 시작일>종료일 화면: ${JSON.stringify(Object.fromEntries(Object.entries(g.areas).map(([k, a]) => [k, a.text])))}`);
      await shot(page, 'mgr-custom-invalid-1440');
      // 서버 422 — 화면이 막는 값을 실제 서버에 보낸다: 조회 주소의 from·to를 바꿔 실제 서버가 422를 돌려주게 한다(응답은 서버 것 그대로)
      await open(page, base, '');
      let seen422 = null;
      await page.route('**/api/v1/reports/*', async (route) => {
        const u = new URL(route.request().url());
        if (u.pathname.endsWith('quotation-summary')) return route.fallback();
        u.searchParams.set('from', '2026-12-10');
        u.searchParams.set('to', '2026-12-01');
        return route.continue({ url: u.toString() });
      });
      const resp422 = page.waitForResponse((res) => res.url().includes('/reports/') && res.status() === 422).then((res) => res.json().catch(() => null), () => null);
      await page.getByRole('button', { name: '다음 기간' }).click();
      seen422 = await resp422;
      if (seen422?.errors?.[0]?.message) await waitText(page, '[role="alert"]', seen422.errors[0].message);
      await page.waitForLoadState('networkidle');
      g = await grab(page);
      fact(`[mgr] 실제 서버 422 본문: ${JSON.stringify(seen422?.errors)} / 화면 알림 ${JSON.stringify(g.alerts)} / 영역 ${Object.values(g.areas).map((a) => a.state).join('/')}`);
      check(seen422?.errors?.[0]?.field === 'from' && seen422.errors[0].code === 'OUT_OF_RANGE', '실제 서버가 422 OUT_OF_RANGE(field from)를 돌려줬다');
      check(g.alerts.some((a) => a.includes(seen422?.errors?.[0]?.message ?? '∅')), '서버 422 문구가 기간 필터 아래에 표시된다');
      check(!g.areas['dashboard-pipeline'].text.includes('집계를 불러오지 못했습니다.'), '서버 422: 영역마다 일반 오류 문구를 되풀이하지 않는다');
      await shot(page, 'mgr-server-422-1440');
      await page.unroute('**/api/v1/reports/*');
      // 올바른 직접 입력(12월)
      await open(page, base, `?period=custom&from=${CUSTOM_FROM}&to=${CUSTOM_TO}`);
      await inputs.nth(0).fill(CUSTOM_FROM);
      await inputs.nth(1).fill(CUSTOM_TO);
      await settle(page);
      g = await grab(page);
      check(JSON.stringify(g.quotes) === quoteMonth, '직접 입력 12월: 견적 현황 그대로');
      check(Object.values(g.areas).every((a) => a.state === 'success'), '직접 입력 12월: 네 영역 정상');
      await shot(page, 'mgr-custom-1440');
      // 전체
      await page.getByText('전체', { exact: true }).first().click();
      await settle(page);
      g = await grab(page);
      check(JSON.stringify(g.quotes) === quoteMonth && g.areas['dashboard-quotations'].note.includes('기간 필터 적용 안 함'), '전체: 견적 현황 그대로 + 표기');
      // 빈 기간
      await open(page, base, '?at=2025-01');
      g = await grab(page);
      fact(`[mgr] 빈 기간(2025-01): ${JSON.stringify(Object.fromEntries(Object.entries(g.areas).map(([k, a]) => [k, `${a.state}: ${a.text}`])))}`);
      check(g.areas['dashboard-close'].text.includes('자료 없음') || g.areas['dashboard-close'].text.includes('해당 기간의 데이터가 없습니다.'), `빈 기간: 성공·실패 영역(${g.areas['dashboard-close'].text})`);
      check(g.areas['dashboard-close'].text.includes('자료 없음'), '빈 기간: 성공률 "자료 없음"이 보인다');
      await shot(page, 'mgr-empty-1440');
      // 형식 오류 URL
      for (const q of ['?period=custom&from=abc&to=2026-12-31', '?period=custom&from=2026-13-45&to=2026-12-31', '?period=month&at=abc', '?period=zzz']) {
        const errs = consoleMsgs.length;
        await open(page, base, q);
        g = await grab(page);
        fact(`[mgr] 주소 ${q} → 화면 ${g.filter} · 영역 ${Object.values(g.areas).map((a) => a.state).join('/')} · 알림 ${JSON.stringify(g.alerts)}`);
        check(consoleMsgs.length === errs, `주소 ${q}: 콘솔 오류 없음`);
        await shot(page, `mgr-badurl-${q.includes('from=abc') ? 'from-abc' : q.includes('13-45') ? 'date-1345' : q.includes('at=abc') ? 'at-abc' : 'period-zzz'}`, { fullPage: false });
      }
      // 390
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, base, '?period=all');
      g = await grab(page);
      check(g.scrollW <= g.innerW, `390폭 가로 스크롤 없음(${g.scrollW}/${g.innerW})`);
      await shot(page, 'mgr-all-390');
      await ctx.close();
    }

    // ================================================================ report.read 없는 역할
    for (const key of ['admin', 'operator']) {
      const { ctx, page } = await newPage(browser, base, key);
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      const menu = await grab(page);
      check(menu.menu === 0, `[${key}] 메뉴에 대시보드가 없다(권한 없는 메뉴는 숨김)`);
      await shot(page, `${key}-home-menu`, { fullPage: false });
      const before = reportReqs.length;
      await page.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
      await waitText(page, 'main, body', '이 화면을 볼 권한이 없습니다.');
      await page.waitForLoadState('networkidle');
      const g = await grab(page);
      const reqs = reportReqs.slice(before);
      fact(`[${key}] 직접 주소: 보고서 요청 ${reqs.length}건(${reqs.map((r) => r.url.split('?')[0].split('/').pop()).join(',')}) · 영역 ${JSON.stringify(Object.fromEntries(Object.entries(g.areas).map(([k, a]) => [k, a.text])))} · 본문 ${g.body.slice(0, 160)}`);
      const forbiddenCount = (g.body.match(/이 화면을 볼 권한이 없습니다\./g) ?? []).length;
      check(forbiddenCount === 1, `[${key}] 직접 주소: 권한 없음 문구가 화면에 정확히 1번(${forbiddenCount}번)`);
      check(reqs.length === 0, `[${key}] 직접 주소: 권한 없는 사용자는 집계 API를 부르지 않는다(${reqs.length}건)`);
      await shot(page, `${key}-direct`);
      await ctx.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
  check(consoleMsgs.length === 0, `콘솔 오류·경고 ${consoleMsgs.length}건${consoleMsgs.length ? ': ' + consoleMsgs.slice(0, 6).join(' | ') : ''}`);
  const failed = steps.filter((s) => !s.ok);
  writeFileSync(
    path.join(OUT, 'live-flow.md'),
    ['# 대시보드 실서버 브라우저 대조 (V8-FE-b)', '', `실행 ${new Date().toISOString()} · 백엔드 ${API}`, '', '## 점검', '', ...steps.map((s) => `- ${s.ok ? '✓' : '✗'} ${s.text}`), '', '## 관찰', '', ...facts.map((f) => `- ${f}`), '', `## 실패: ${failed.length}건`, ''].join('\n'),
  );
  console.log(`[live-dashboard-flow] ${steps.length - failed.length}/${steps.length} 통과 · 실패 ${failed.length}건`);
  for (const f of failed) console.log(' ✗ ' + f.text);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
