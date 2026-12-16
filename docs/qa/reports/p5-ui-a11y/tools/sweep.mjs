// QA-P5 화면 일괄 점검: 라이트·다크 × 1440·390 스크린샷, 가로 넘침 측정, axe-core 검사.
// 사용(frontend 폴더에서, @axe-core/playwright 는 --no-save 로 이 워크스페이스에만 설치):
//   node ../docs/qa/reports/p5-ui-a11y/tools/sweep.mjs <theme light|dark> [screen-name-filter]
// 환경: P5_BASE(기본 http://127.0.0.1:5623), P5_ADMIN/P5_ADMIN_PASS, P5_MGR/P5_PASS
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.P5_OUT ?? path.resolve(HERE, '..');
const SHOTS = path.join(OUT, 'shots');
const AXE = path.join(OUT, 'axe');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(AXE, { recursive: true });

const BASE = process.env.P5_BASE ?? 'http://127.0.0.1:5623';
const THEME = process.argv[2] ?? 'light';
const FILTER = process.argv[3];
const USERS = {
  admin: [process.env.P5_ADMIN ?? 'admin@example.invalid', process.env.P5_ADMIN_PASS],
  mgr: [process.env.P5_MGR ?? 'sales-manager@example.invalid', process.env.P5_PASS],
  rep: [process.env.P5_REP ?? 'sales-rep@example.invalid', process.env.P5_PASS],
  op: [process.env.P5_OP ?? 'integration-operator@example.invalid', process.env.P5_PASS],
};
const WIDTHS = [1440, 390];

async function login(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(USERS[who][0]);
  await page.getByLabel('비밀번호').fill(USERS[who][1]);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  const state = await ctx.storageState();
  // 상세 ID 찾기(API, 세션 쿠키 공유)
  const ids = {};
  const first = async (key, url, pick = (x) => x.id) => {
    try {
      const r = await page.request.get(`${BASE}${url}`);
      if (!r.ok()) return;
      const j = await r.json();
      const arr = j.items ?? j.data ?? (Array.isArray(j) ? j : []);
      if (arr.length) ids[key] = pick(arr[0]);
    } catch { /* 없음 */ }
  };
  await first('account', '/api/v1/accounts?pageSize=5');
  await first('contact', '/api/v1/contacts?pageSize=5');
  await first('lead', '/api/v1/leads?pageSize=5');
  await first('opportunity', '/api/v1/opportunities?pageSize=5');
  await first('product', '/api/v1/products?pageSize=5');
  await first('quote', '/api/v1/quotations?pageSize=5&status=SUBMITTED');
  await first('quoteAny', '/api/v1/quotations?pageSize=5');
  await first('quoteDraft', '/api/v1/quotations?pageSize=5&status=DRAFT');
  await ctx.close();
  return { state, ids };
}

function screens(ids, mids) {
  const s = [
    { name: 'login', path: '/login', who: null },
    { name: 'home', path: '/', who: 'admin' },
    { name: 'home-mgr', path: '/', who: 'mgr' },
    { name: 'dashboard', path: '/dashboard', who: 'mgr' },
    { name: 'leads', path: '/leads', who: 'mgr' },
    { name: 'opportunities', path: '/opportunities', who: 'mgr' },
    { name: 'accounts', path: '/accounts', who: 'admin' },
    { name: 'accounts-empty', path: '/accounts?q=zzzz-no-match-p5', who: 'admin', note: '빈 상태(미일치 검색)' },
    { name: 'accounts-error', path: '/accounts', who: 'admin', fail: '**/api/v1/accounts?**', note: '오류 상태(목록 API 500 주입)' },
    { name: 'contacts', path: '/contacts', who: 'admin' },
    { name: 'tasks', path: '/tasks', who: 'mgr' },
    { name: 'activities', path: '/activities', who: 'mgr' },
    { name: 'quotes', path: '/quotes', who: 'mgr' },
    { name: 'quote-approvals', path: '/quotes/approvals', who: 'mgr' },
    { name: 'products', path: '/products', who: 'admin' },
    { name: 'admin-users', path: '/admin/users', who: 'admin' },
    { name: 'admin-roles', path: '/admin/roles', who: 'admin' },
    { name: 'admin-company', path: '/admin/company', who: 'admin' },
    { name: 'admin-codes', path: '/admin/codes', who: 'admin' },
    { name: 'admin-pipeline', path: '/admin/pipeline', who: 'admin' },
    { name: 'admin-integrations', path: '/admin/integrations', who: 'op' },
    { name: 'admin-erp-mapping', path: '/admin/erp-mapping', who: 'op' },
    { name: 'admin-audit-log', path: '/admin/audit-log', who: 'admin' },
    { name: 'settings', path: '/settings', who: 'admin' },
    { name: 'not-found', path: '/no-such-page-p5', who: 'admin' },
  ];
  if (ids.account) s.push({ name: 'account-detail', path: `/accounts/${ids.account}`, who: 'admin' });
  if (ids.contact) s.push({ name: 'contact-detail', path: `/contacts/${ids.contact}`, who: 'admin' });
  if (mids.lead) s.push({ name: 'lead-detail', path: `/leads/${mids.lead}`, who: 'mgr' });
  if (mids.opportunity) s.push({ name: 'opportunity-detail', path: `/opportunities/${mids.opportunity}`, who: 'mgr' });
  if (ids.product) s.push({ name: 'product-detail', path: `/products/${ids.product}`, who: 'admin' });
  if (mids.quote) s.push({ name: 'quote-detail-submitted', path: `/quotes/${mids.quote}`, who: 'mgr', note: '승인 대기 견적(문서형)' });
  if (mids.quoteAny) s.push({ name: 'quote-detail', path: `/quotes/${mids.quoteAny}`, who: 'mgr' });
  if (mids.quoteDraft) s.push({ name: 'quote-detail-draft', path: `/quotes/${mids.quoteDraft}`, who: 'mgr', note: '작성중 견적(편집 표)' });
  return s;
}

const browser = await chromium.launch();
const sessions = {};
for (const who of ['admin', 'mgr', 'op']) sessions[who] = await login(browser, who);
const NAMES = FILTER ? FILTER.split(',') : null;
const list = screens(sessions.admin.ids, sessions.mgr.ids).filter((s) => !NAMES || NAMES.includes(s.name));
// 재확인용: 관리자(영업 권한 없음)로 연 '권한 없음 상태' 화면(최초 1차 실행과 같은 조건)
if (process.env.P5_FORCE_ADMIN) for (const s of list) { s.who = 'admin'; s.name = `${s.name}@admin`; }
const results = [];

for (const sc of list) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({
      viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: THEME,
      storageState: sc.who ? sessions[sc.who].state : undefined,
    });
    await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, THEME);
    const page = await ctx.newPage();
    const consoleErr = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErr.push(m.text().slice(0, 200)); });
    if (sc.fail) await page.route(sc.fail, (r) => r.fulfill({ status: 500, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'Internal Server Error', status: 500, code: 'INTERNAL_ERROR', traceId: 'p5' }) }));
    const rec = { screen: sc.name, path: sc.path, theme: THEME, width, note: sc.note ?? '' };
    try {
      await page.goto(`${BASE}${sc.path}`, { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForTimeout(700);
      rec.finalPath = new URL(page.url()).pathname;
      rec.dataTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      Object.assign(rec, await page.evaluate(() => {
        const de = document.documentElement;
        const vw = de.clientWidth;
        const offenders = [];
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.right > vw + 1) {
            // 가로 스크롤 컨테이너 안이면 의도된 스크롤로 보고 제외
            let p = el.parentElement, clipped = false;
            while (p && p !== document.body) {
              const cs = getComputedStyle(p);
              if (/(auto|scroll|hidden|clip)/.test(cs.overflowX) && p.getBoundingClientRect().right <= vw + 1) { clipped = true; break; }
              p = p.parentElement;
            }
            if (!clipped) offenders.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''} right=${Math.round(r.right)}`);
          }
        }
        const h1 = document.querySelector('h1');
        return {
          scrollWidth: de.scrollWidth, clientWidth: vw, hOverflow: de.scrollWidth > vw,
          bodyScrollWidth: document.body.scrollWidth,
          offenders: offenders.slice(0, 8), offenderCount: offenders.length,
          h1: h1 ? h1.textContent.trim().slice(0, 60) : null,
          alerts: [...document.querySelectorAll('[role=alert],[role=status]')].map((e) => e.textContent.trim().slice(0, 80)).filter(Boolean).slice(0, 4),
        };
      }));
      const shot = `${sc.name}__${THEME}__${width}.png`;
      await page.screenshot({ path: path.join(SHOTS, shot), fullPage: true });
      rec.shot = `shots/${shot}`;
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
      rec.axe = axe.violations.map((v) => ({
        id: v.id, impact: v.impact, help: v.help, count: v.nodes.length,
        nodes: v.nodes.slice(0, 3).map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary ?? '').slice(0, 300), html: n.html.slice(0, 160) })),
      }));
      rec.consoleErr = consoleErr.slice(0, 5);
      rec.ok = true;
    } catch (e) {
      rec.ok = false;
      rec.error = String(e).slice(0, 300);
    }
    results.push(rec);
    console.log(`${rec.ok ? 'OK ' : 'ERR'} ${sc.name} ${THEME} ${width} overflow=${rec.hOverflow} offenders=${rec.offenderCount ?? '-'} axe=${rec.axe ? rec.axe.reduce((a, v) => a + v.count, 0) : '-'} ${rec.finalPath ?? ''} ${rec.error ?? ''}`);
    await ctx.close();
  }
}
writeFileSync(path.join(AXE, `sweep-${THEME}${FILTER ? '-' + (process.env.P5_TAG ?? 'part') : ''}.json`), JSON.stringify({ base: BASE, theme: THEME, ids: { admin: sessions.admin.ids, mgr: sessions.mgr.ids }, results }, null, 2));
await browser.close();
