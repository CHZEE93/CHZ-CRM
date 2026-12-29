/* global document, getComputedStyle, NodeFilter */
// 사용자 매뉴얼용 화면 캡처 — 개발 서버(vite, `/api` 프록시)로 **실제 백엔드 + 전달 Worker**에 붙어 업무 흐름을 UI로 한 번 통과하면서
// 장면마다 PNG(밝은 테마, 폭 1440)와 사이드카 JSON(화면에 보인 글자 + 눌러야 할 요소의 좌표)을 남긴다.
//
//   준비: bash scripts/manual-backend.sh up   (빈 DB → README 시드 → api·Worker)   — docs/manual/README.md 참고
//   실행: CRM_DEV_API=http://127.0.0.1:18171 CRM_MANUAL_ADMIN_PASSWORD=… CRM_MANUAL_USER_PASSWORD=… npm run manual:screenshots
//
// 환경 변수(값은 저장소에 두지 않는다): CRM_DEV_API · CRM_MANUAL_ADMIN_EMAIL(기본 admin@example.invalid) · CRM_MANUAL_ADMIN_PASSWORD · CRM_MANUAL_USER_PASSWORD
//   · CRM_MANUAL_PORT(개발 서버 포트, 기본 5199 — 백엔드의 CRM_MANUAL_ORIGIN과 같아야 한다)
// 출력: docs/manual/screenshots/<장>-<이름>.png + 같은 이름의 .json({ texts, marks }), menus.json(역할별 메뉴). 실패한 장면이 있으면 종료 코드 1.
// 데이터: 회사·사람 이름은 모두 가상, 이메일은 example.invalid. 같은 입력(빈 DB)이면 같은 화면(날짜·시각 표시만 실행 시점에 따라 다르다).
// 기존 live-*-flow.mjs와 같은 방식(로그인 UI + 페이지 안 fetch로 데이터 준비)을 재사용한다.
import { chromium } from '@playwright/test';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.resolve(FRONTEND_DIR, '../docs/manual/screenshots');
mkdirSync(SHOTS, { recursive: true });
// 지난 실행의 잔재가 남지 않게 비운다(같은 입력이면 같은 파일 집합)
for (const n of readdirSync(SHOTS)) if (/\.(png|json)$/.test(n)) rmSync(path.join(SHOTS, n));

const API = process.env.CRM_DEV_API ?? 'http://127.0.0.1:8000';
process.env.CRM_DEV_API = API;
const ADMIN = process.env.CRM_MANUAL_ADMIN_EMAIL ?? 'admin@example.invalid';
const ADMIN_PASS = process.env.CRM_MANUAL_ADMIN_PASSWORD;
const PASS = process.env.CRM_MANUAL_USER_PASSWORD;
const PORT = Number(process.env.CRM_MANUAL_PORT ?? 5199);
if (!ADMIN_PASS || !PASS) throw new Error('CRM_MANUAL_ADMIN_PASSWORD·CRM_MANUAL_USER_PASSWORD가 필요하다');
const REP = 'sales-rep@example.invalid';
const MGR = 'sales-manager@example.invalid';
const OPER = 'integration-operator@example.invalid';
const NEWUSER = 'hanul.kim@example.invalid';
const NEWUSER_PASS = `${PASS}x1`;

const failures = [];
let lastPage = null; // 실패한 장면의 화면을 CRM_MANUAL_DEBUG_DIR에 남긴다(디버깅용, 커밋하지 않는다)
const log = (m) => console.log(`[manual-screenshots] ${m}`);
async function step(label, fn) {
  try {
    await fn();
    log(`✓ ${label}`);
  } catch (e) {
    failures.push(`${label}: ${String(e.message).split('\n')[0]}`);
    log(`✗ ${label}: ${String(e.message).split('\n')[0]}`);
    if (process.env.CRM_MANUAL_DEBUG_DIR && lastPage) await lastPage.screenshot({ path: path.join(process.env.CRM_MANUAL_DEBUG_DIR, `fail-${label.replace(/[^\w가-힣-]/g, '_')}.png`) }).catch(() => {});
  }
}

// ------------------------------------------------------------------ 공통 도우미
async function login(page, base, email, password) {
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(password);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

const call = (page, method, p, body, ifMatchFrom) =>
  (lastPage = page) && page.evaluate(
    async ([method, p, body, ifMatchFrom]) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken };
      if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
      if (ifMatchFrom) headers['If-Match'] = (await fetch(`/api/v1${ifMatchFrom}`)).headers.get('ETag');
      const res = await fetch(`/api/v1${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    [method, p, body, ifMatchFrom],
  );
const must = async (label, promise, okStatus = [200, 201]) => {
  const r = await promise;
  if (!okStatus.includes(r.status)) throw new Error(`${label} 실패 ${r.status} ${JSON.stringify(r.body)?.slice(0, 600)}`);
  return r.body;
};

const settleDash = (page) => page.waitForFunction(() => !document.body.textContent.includes('해당 기간의 데이터가 없습니다.'), null, { timeout: 15000 }).catch(() => {});
const dialog = (page) => page.getByRole('dialog').last();
const waitToast = (page, text) => page.waitForFunction((t) => (document.querySelector('[data-state-region="toast"]')?.textContent ?? '').includes(t) || [...document.querySelectorAll('.p-toast')].some((x) => x.textContent.includes(t)), text, { timeout: 15000 });
const settle = (page) => page.waitForLoadState('networkidle').catch(() => {});

/** 화면에 보이는 글자(본문·속성) — 원본 문구 점검(build-manual)이 쓴다 */
const collectTexts = (page) =>
  page.evaluate(() => {
    const out = new Set();
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.nodeValue.replace(/\s+/g, ' ').trim();
      if (t && n.parentElement && visible(n.parentElement)) out.add(t);
    }
    for (const el of document.querySelectorAll('[aria-label],[title],[placeholder]')) {
      if (!visible(el)) continue;
      for (const a of ['aria-label', 'title', 'placeholder']) {
        const v = el.getAttribute(a)?.trim();
        if (v) out.add(v);
      }
    }
    for (const sel of document.querySelectorAll('select')) if (visible(sel)) for (const o of sel.options) out.add(o.textContent.trim());
    return [...out];
  });

/** marks: { 키: Locator | CSS 선택자 }. 화면 좌표(px)를 사이드카에 남긴다 — 생성 도구가 번호 표시를 그린다 */
async function snap(page, name, marks = {}, opts = {}) {
  lastPage = page;
  await settle(page);
  if (opts.before) await opts.before();
  await page.waitForTimeout(300); // 짧은 전환(서랍·모달 열림)이 끝나게 — 고정 지연은 이것 하나뿐, 상태 대기는 호출부에서
  const boxes = {};
  for (const [k, v] of Object.entries(marks)) {
    const loc = typeof v === 'string' ? page.locator(v) : v;
    const b = await loc.first().boundingBox({ timeout: 5000 }).catch(() => null);
    if (!b) {
      failures.push(`${name}: 표시 대상 '${k}' 위치를 찾지 못함`);
      log(`✗ ${name}: mark ${k} 없음`);
      continue;
    }
    boxes[k] = { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  }
  const texts = await collectTexts(page);
  const vp = page.viewportSize();
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
  writeFileSync(path.join(SHOTS, `${name}.json`), JSON.stringify({ name, width: vp.width, height: vp.height, marks: boxes, texts }, null, 2) + '\n');
}

async function newContext(browser, base, email, password = PASS, doLogin = true) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await ctx.newPage();
  if (doLogin) await login(page, base, email, password);
  return { ctx, page };
}

/** 주 메뉴의 보이는 항목(묶음 포함) — 역할별 메뉴 표(menus.json)의 원천. 앱이 바뀌면 이 표도 따라 바뀐다 */
async function readMenu(page) {
  const nav = page.getByRole('navigation', { name: '주 메뉴' });
  await nav.waitFor();
  for (const g of await nav.locator('button[aria-expanded="false"][aria-label]').all()) await g.click().catch(() => {});
  return nav.evaluate((el) => {
    const out = [];
    for (const n of el.querySelectorAll('a[aria-label], button[aria-label][aria-expanded]')) {
      const label = n.getAttribute('aria-label');
      if (n.tagName === 'BUTTON') out.push({ label, group: true });
      else out.push({ label, group: false, child: !!n.closest('ul ul, [data-slot="nav-children"], .c-nav-children') });
    }
    return out;
  });
}

// ------------------------------------------------------------------ 흐름
async function main() {
  const server = await createServer({ root: FRONTEND_DIR, logLevel: 'error', server: { port: PORT, strictPort: true, host: 'localhost' } });
  await server.listen();
  const base = `http://localhost:${PORT}`;
  const browser = await chromium.launch();
  const menus = {};
  const ctxs = [];
  try {
    // ============================================================ 0 시작하기: 로그인 화면(로그아웃 상태)
    await step('0-login', async () => {
      const anon = await newContext(browser, base, '', '', false);
      ctxs.push(anon.ctx);
      await anon.page.goto(`${base}/login`, { waitUntil: 'networkidle' });
      await snap(anon.page, '0-login', { email: anon.page.getByLabel('이메일'), password: anon.page.getByLabel('비밀번호'), submit: anon.page.getByRole('button', { name: '로그인' }) });
      await anon.ctx.close();
    });

    // ============================================================ 운영 관리자: 상품 시드 + 9장 사용자 화면
    const admin = await newContext(browser, base, ADMIN, ADMIN_PASS);
    ctxs.push(admin.ctx);
    const A = admin.page;
    const uoms = (await must('단위 조회', call(A, 'GET', '/lookups/units-of-measure'))).items;
    const uom = (uoms.find((u) => u.code === 'EA') ?? uoms[0]).id;
    const productSeeds = [
      ['CHZ-M100', '서보 모터 100W', 'GOODS', '120000'],
      ['CHZ-M200', '서보 모터 200W', 'GOODS', '180000'],
      ['CHZ-SV01', '설치 지원 서비스', 'SERVICE', '250000'],
    ];
    const products = {};
    for (const [code, name, type, basePrice] of productSeeds) products[code] = await must(`상품 ${code}`, call(A, 'POST', '/products', { code, name, type, uomId: uom, basePrice, isSellable: true }));
    menus.admin = await readMenu(A);

    await step('9-users', async () => {
      await A.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
      await snap(A, '9-users-list', { create: A.getByRole('button', { name: /사용자 등록/ }), search: A.getByRole('textbox').first() });
    });
    await step('9-user-new', async () => {
      await A.getByRole('button', { name: /사용자 등록/ }).click();
      const d = dialog(A);
      await d.getByLabel(/이메일/).fill(NEWUSER);
      await d.getByLabel(/표시명/).fill('김하늘');
      await d.getByLabel(/초기 비밀번호/).fill(NEWUSER_PASS);
      await d.getByRole('checkbox', { name: '영업 담당자' }).check();
      await snap(A, '9-user-new', { email: d.getByLabel(/이메일/), name: d.getByLabel(/표시명/), password: d.getByLabel(/초기 비밀번호/), role: d.getByRole('checkbox', { name: '영업 담당자' }), submit: d.getByRole('button', { name: '등록', exact: true }) });
      await d.getByRole('button', { name: '등록', exact: true }).click();
      // 등록하면 모달이 닫히고 새 사용자의 상세 서랍이 열린다
      await A.getByRole('dialog').getByRole('button', { name: '역할 변경' }).waitFor({ timeout: 10000 });
    });
    await step('9-user-roles', async () => {
      const drawer = A.getByRole('dialog').last();
      await snap(A, '9-user-drawer', { rename: drawer.getByRole('button', { name: '이름 수정' }), roles: drawer.getByRole('button', { name: '역할 변경' }), deactivate: drawer.getByRole('button', { name: '비활성', exact: true }) });
      await drawer.getByRole('button', { name: '역할 변경' }).click();
      const d = dialog(A);
      await snap(A, '9-user-roles', { roles: d.locator('input[type="checkbox"]').first(), submit: d.getByRole('button', { name: '역할 변경' }) });
      await A.keyboard.press('Escape');
      await A.keyboard.press('Escape');
    });

    // ============================================================ 새 사용자의 첫 로그인 → 비밀번호 변경 화면(0장)
    const fresh = await newContext(browser, base, NEWUSER, NEWUSER_PASS);
    ctxs.push(fresh.ctx);
    await step('0-password-change', async () => {
      const F = fresh.page;
      await F.waitForURL(/\/password-change/);
      await F.getByLabel('현재 비밀번호').waitFor();
      await snap(F, '0-password-change', { current: F.getByLabel('현재 비밀번호'), next: F.getByLabel('새 비밀번호', { exact: true }), confirm: F.getByLabel('새 비밀번호 확인'), submit: F.getByRole('button', { name: '비밀번호 변경', exact: true }) });
      await F.getByLabel('현재 비밀번호').fill(NEWUSER_PASS);
      await F.getByLabel('새 비밀번호', { exact: true }).fill(`${PASS}y2`);
      await F.getByLabel('새 비밀번호 확인').fill(`${PASS}y2`);
      await F.getByRole('button', { name: '비밀번호 변경', exact: true }).click();
      await F.waitForURL((u) => !u.pathname.startsWith('/password-change'), { timeout: 15000 });
    });
    // 김하늘이 소유한 영업 레코드(사용자 비활성화 이관 화면용)
    await step('김하늘 소유 레코드', async () => {
      const F = fresh.page;
      const acc = await must('김하늘 고객', call(F, 'POST', '/accounts', { name: '온새미로 식품' }));
      await must('김하늘 기회', call(F, 'POST', '/opportunities', { name: '온새미로 포장 라인', accountId: acc.id, expectedAmount: { currency: 'KRW', amount: '8000000' } }));
    });

    // ============================================================ 영업 담당자 시드(API)
    const rep = await newContext(browser, base, REP);
    ctxs.push(rep.ctx);
    const R = rep.page;
    const stages = (await must('단계', call(R, 'GET', '/pipeline-stages'))).items;
    const stageByKey = (k) => stages.find((s) => s.stageKey === k);
    const proposal = stageByKey('PROPOSAL');
    const moveStage = async (opp, stage) => must('단계 이동', call(R, 'POST', `/opportunities/${opp.id}/actions/change-stage`, { stageId: stage.id }, `/opportunities/${opp.id}`));
    const mkAccount = async (name, contactName, email) => {
      const acc = await must(`고객 ${name}`, call(R, 'POST', '/accounts', { name }));
      const c = await must(`담당자 ${contactName}`, call(R, 'POST', '/contacts', { accountId: acc.id, name: contactName, businessEmail: email, jobTitle: '구매 담당' }));
      return { acc, c };
    };
    const hanbit = await mkAccount('한빛정밀 주식회사', '김민준', 'minjun.kim@example.invalid');
    const saeron = await mkAccount('새론테크', '이서연', 'seoyeon.lee@example.invalid');
    const daon = await mkAccount('다온시스템', '박지후', 'jihu.park@example.invalid');
    const nuri = await mkAccount('누리전자', '최유나', 'yuna.choi@example.invalid');
    const mkOpp = async (name, o, amount, stage) => {
      const opp = await must(`기회 ${name}`, call(R, 'POST', '/opportunities', { name, accountId: o.acc.id, primaryContactId: o.c.id, expectedAmount: { currency: 'KRW', amount }, expectedCloseDate: '2027-03-31' }));
      if (stage) await moveStage(opp, stage);
      return opp;
    };
    const oppHanbit = await mkOpp('한빛정밀 라인 증설', hanbit, '50000000', proposal);
    const oppSaeron = await mkOpp('새론테크 모터 교체', saeron, '30000000', proposal);
    const oppDaon = await mkOpp('다온시스템 신규 설비', daon, '24000000', proposal);
    const oppNuri = await mkOpp('누리전자 예비품 공급', nuri, '9000000', null);
    await mkOpp('다온시스템 유지보수 계약', daon, '12000000', null);
    // 견적 B·C(API): 승인함에 2건이 쌓이게
    const mkQuote = async (opp, productCode, qty, submit) => {
      const q = await must('견적', call(R, 'POST', '/quotations', { opportunityId: opp.id, validUntil: '2099-12-31' }));
      const rev = `/quotations/${q.id}/revisions/1`;
      await must('품목', call(R, 'PUT', `${rev}/lines`, { lines: [{ productId: products[productCode].id, quantity: qty, unitPrice: productSeeds.find((s) => s[0] === productCode)[3], discountRate: '0' }] }, rev));
      if (submit) await must('승인 요청', call(R, 'POST', `${rev}/actions/submit`, undefined, rev));
      return q;
    };
    const quoteSaeron = await mkQuote(oppSaeron, 'CHZ-M200', '5', true); // 관리자가 반려(UI)
    await mkQuote(oppDaon, 'CHZ-M100', '10', true); // 승인함에 남는 건
    // 활동·Task(API): 홈·Task 목록에 지연 표시가 보이게(날짜는 고정 값 — 지난 기한)
    await must('Task', call(R, 'POST', '/tasks', { title: '한빛정밀 견적서 일정 확인', dueDate: '2026-01-05', accountId: hanbit.acc.id }));
    await must('Task', call(R, 'POST', '/tasks', { title: '새론테크 납기 조건 전화', dueDate: '2099-12-04', accountId: saeron.acc.id }));
    await must('Task', call(R, 'POST', '/tasks', { title: '누리전자 샘플 발송', dueDate: '2099-12-10', accountId: nuri.acc.id }));
    // Lead(API)
    const leadSeeds = [
      ['미래전기 주식회사', '정수아', 'LEAD1'],
      ['푸른기계', '오세훈', 'LEAD2'],
      ['하늘물류', '강다은', 'LEAD3'],
      ['별빛소재', '윤재민', 'LEAD4'],
    ];
    const leads = [];
    for (const [companyName, contactName] of leadSeeds) leads.push(await must(`Lead ${companyName}`, call(R, 'POST', '/leads', { companyName, contactName, email: `${contactName === '정수아' ? 'sua.jung' : contactName === '오세훈' ? 'sehun.oh' : contactName === '강다은' ? 'daeun.kang' : 'jaemin.yun'}@example.invalid`, phone: '010-0000-0000' })));
    await must('접촉중', call(R, 'POST', `/leads/${leads[1].id}/actions/start-contact`, undefined, `/leads/${leads[1].id}`));
    await must('접촉중', call(R, 'POST', `/leads/${leads[2].id}/actions/start-contact`, undefined, `/leads/${leads[2].id}`));
    await must('적격', call(R, 'POST', `/leads/${leads[2].id}/actions/qualify`, undefined, `/leads/${leads[2].id}`));
    menus.rep = await readMenu(R);

    // ============================================================ 0장 홈: 승인 요청이 남아 있고 Task가 열려 있는 지금 찍는다
    // 오늘 할 일 영역이 비지 않게 오늘(기업 시간대) 기한 Task를 하나 둔다
    const todayKst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    await must('Task', call(R, 'POST', '/tasks', { title: '한빛정밀 방문 일정 확정', dueDate: todayKst, accountId: hanbit.acc.id }));
    const snapHome = async (page, name, area) => {
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      await page.locator(`[data-screen="home"] [data-area="${area}"] tbody tr`).first().waitFor();
      await snap(page, name, { areas: page.locator(`[data-area="${area}"]`), refresh: page.getByRole('button', { name: '새로고침' }), nav: page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '홈' }) });
    };
    await step('0-home', () => snapHome(R, '0-home', 'today'));
    await step('0-home-manager', async () => {
      const m = await newContext(browser, base, MGR);
      ctxs.push(m.ctx);
      await snapHome(m.page, '0-home-manager', 'pendingApproval');
      await m.ctx.close();
    });
    // 세션 만료 창: 입력 중에 쿠키를 지우고 저장하면 401 → 입력하던 화면 위에 로그인 창
    await step('0-session-expired', async () => {
      const s = await newContext(browser, base, REP);
      ctxs.push(s.ctx);
      await s.page.goto(`${base}/accounts`, { waitUntil: 'networkidle' });
      await s.page.getByRole('button', { name: '＋ 신규 고객사' }).click();
      await s.page.getByRole('dialog', { name: '고객사를 등록합니다.' }).getByLabel('표시명').fill('해오름 테크');
      await s.ctx.clearCookies();
      await s.page.getByRole('dialog', { name: '고객사를 등록합니다.' }).getByRole('button', { name: '등록완료' }).click();
      const form = s.page.locator('[data-slot="session-expired-form"]');
      await form.waitFor();
      await snap(s.page, '0-session-expired', { password: form.getByLabel('비밀번호'), login: form.locator('[data-action="submit"]'), leave: form.locator('[data-action="to-login"]') });
      await s.ctx.close();
    });
    // 같은 창에서 다른 사용자(영업 관리자)로 로그인하면 이전 화면·입력은 내려가고 홈이 열린다
    await step('0-relogin-home', async () => {
      const s = await newContext(browser, base, REP);
      ctxs.push(s.ctx);
      await s.page.goto(`${base}/accounts`, { waitUntil: 'networkidle' });
      await s.page.getByRole('button', { name: '＋ 신규 고객사' }).click();
      const d = s.page.getByRole('dialog', { name: '고객사를 등록합니다.' });
      await d.getByLabel('표시명').fill('해오름 테크');
      await s.ctx.clearCookies();
      await d.getByRole('button', { name: '등록완료' }).click();
      const form = s.page.locator('[data-slot="session-expired-form"]');
      await form.getByLabel('이메일').fill(MGR);
      await form.getByLabel('비밀번호').fill(PASS);
      await form.locator('[data-action="submit"]').click();
      await s.page.waitForURL((u) => u.pathname === '/');
      await s.page.locator('[data-screen="home"] [data-area="pendingApproval"] tbody tr').first().waitFor();
      if (await d.count()) throw new Error('이전 사용자의 창이 남아 있다');
      await snap(s.page, '0-relogin-home', { nav: s.page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '홈' }) });
      await s.ctx.close();
    });

    // ============================================================ 1장 고객사·담당자
    await step('1-accounts-list', async () => {
      await R.goto(`${base}/accounts`, { waitUntil: 'networkidle' });
      await R.getByRole('button', { name: '＋ 신규 고객사' }).waitFor();
      await snap(R, '1-accounts-list', { create: R.getByRole('button', { name: '＋ 신규 고객사' }), search: R.getByRole('textbox', { name: '고객사 검색' }) });
    });
    await step('1-account-new', async () => {
      await R.getByRole('button', { name: '＋ 신규 고객사' }).click();
      const d = R.getByRole('dialog', { name: '고객사를 등록합니다.' });
      await d.getByLabel('표시명').fill('가람산업 주식회사');
      await d.getByLabel('등록번호').fill('123-45-67890');
      await d.getByLabel('웹 도메인').fill('garam.example.com');
      await d.getByLabel('전화').fill('02-555-0100');
      await snap(R, '1-account-new', { name: d.getByLabel('표시명'), regno: d.getByLabel('등록번호'), submit: d.getByRole('button', { name: '등록완료' }) });
      await d.getByRole('button', { name: '등록완료' }).click();
      await R.getByText('가람산업 주식회사', { exact: false }).first().waitFor({ timeout: 10000 });
    });
    await step('1-account-dup', async () => {
      await R.goto(`${base}/accounts`, { waitUntil: 'networkidle' });
      await R.getByRole('button', { name: '＋ 신규 고객사' }).click();
      const d = R.getByRole('dialog', { name: '고객사를 등록합니다.' });
      await d.getByLabel('표시명').fill('가람산업 서울지점');
      await d.getByLabel('등록번호').fill('123-45-67890');
      await d.locator('[data-dup="firm-active"]').waitFor({ timeout: 10000 });
      await snap(R, '1-account-dup', { warning: d.locator('[data-dup="firm-active"]'), regno: d.getByLabel('등록번호') });
      await d.getByRole('button', { name: '취소' }).click();
      await snap(R, '1-account-dup-leave', { discard: R.getByRole('button', { name: '버리고 닫기' }) });
      await R.getByRole('button', { name: '버리고 닫기' }).click(); // 입력한 내용이 사라진다는 확인 창
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    let garamUrl = '';
    let mgrPage = null;
    await step('1-account-detail', async () => {
      await R.getByRole('textbox', { name: '고객사 검색' }).fill('가람산업');
      await R.getByRole('textbox', { name: '고객사 검색' }).press('Enter');
      await R.getByRole('link', { name: '가람산업 주식회사', exact: true }).click();
      await R.locator('.c-rh-title h2', { hasText: '가람산업 주식회사' }).waitFor();
      garamUrl = R.url();
      await snap(R, '1-account-detail', { edit: R.locator('.c-rh-title').getByRole('button', { name: '수정' }), more: R.locator('.c-rh-title').getByRole('button', { name: '더보기' }) });
    });
    await step('1-account-edit', async () => {
      await R.locator('.c-rh-title').getByRole('button', { name: '수정' }).click();
      const d = R.getByRole('dialog', { name: '고객사를 수정합니다.' });
      await d.getByLabel('전화').fill('02-555-0199');
      await snap(R, '1-account-edit', { phone: d.getByLabel('전화'), save: d.getByRole('button', { name: '저장' }) });
      await d.getByRole('button', { name: '저장' }).click();
      await R.locator('.c-fields', { hasText: '02-555-0199' }).waitFor({ timeout: 10000 });
    });
    await step('1-contact-new', async () => {
      await R.locator('.c-rh-title').getByRole('button', { name: '더보기' }).click();
      await snap(R, '1-account-more-menu', { addContact: R.getByRole('menuitem', { name: '＋ 담당자 추가' }), archive: R.getByRole('menuitem', { name: '보관', exact: true }) });
      await R.getByRole('menuitem', { name: '＋ 담당자 추가' }).click();
      const d = R.getByRole('dialog', { name: '담당자를 등록합니다.' });
      await d.getByLabel('이름').fill('정도윤');
      await d.getByLabel('업무 이메일').fill('doyun.jung@example.invalid');
      await snap(R, '1-contact-new', { name: d.getByLabel('이름'), email: d.getByLabel('업무 이메일'), submit: d.getByRole('button', { name: '등록완료' }) });
      await d.getByRole('button', { name: '등록완료' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    await step('1-account-archive', async () => {
      await R.locator('.c-rh-title').getByRole('button', { name: '더보기' }).click();
      await R.getByRole('menuitem', { name: '보관', exact: true }).click();
      const d = dialog(R);
      await snap(R, '1-account-archive', { confirm: d.getByRole('button', { name: '보관', exact: true }) });
      await d.getByRole('button', { name: '보관', exact: true }).click();
      await R.locator('.c-rh-title .p-chip.gray', { hasText: '보관' }).waitFor({ timeout: 10000 });
      await snap(R, '1-account-archived', { chip: R.locator('.c-rh-title .p-chip.gray', { hasText: '보관' }) });
    });
    await step('1-account-reactivate', async () => {
      await A.goto(garamUrl, { waitUntil: 'networkidle' });
      await A.locator('.c-rh-title h2', { hasText: '가람산업 주식회사' }).waitFor();
      await A.locator('.c-rh-title').getByRole('button', { name: '더보기' }).click();
      await A.getByRole('menuitem', { name: '재활성화' }).click();
      const d = dialog(A);
      await snap(A, '1-account-reactivate', { confirm: d.getByRole('button', { name: '재활성화' }) });
      await d.getByRole('button', { name: '재활성화' }).click();
      await A.locator('.c-rh-title .p-st', { hasText: '활성' }).waitFor({ timeout: 10000 });
    });
    await step('1-account-transfer', async () => {
      const mgr = await newContext(browser, base, MGR);
      ctxs.push(mgr.ctx);
      menus.manager = await readMenu(mgr.page);
      const M = mgr.page;
      await M.goto(garamUrl, { waitUntil: 'networkidle' });
      await M.locator('.c-rh-title h2', { hasText: '가람산업 주식회사' }).waitFor();
      await M.locator('.c-rh-title').getByRole('button', { name: '더보기' }).click();
      await snap(M, '1-account-transfer-menu', { transfer: M.getByRole('menuitem', { name: /이관/ }).first() });
      await M.getByRole('menuitem', { name: /이관/ }).first().click();
      const d = dialog(M);
      await snap(M, '1-account-transfer', { owner: d.getByRole('combobox').first(), submit: d.getByRole('button', { name: /이관/ }).last() });
      await M.keyboard.press('Escape');
      mgrPage = M;
    });

    // ============================================================ 2장 Lead
    await step('2-leads-list', async () => {
      await R.goto(`${base}/leads`, { waitUntil: 'networkidle' });
      await snap(R, '2-leads-list', { create: R.getByRole('button', { name: '＋ 신규 Lead' }) });
    });
    await step('2-lead-new', async () => {
      await R.getByRole('button', { name: '＋ 신규 Lead' }).click();
      const d = R.getByRole('dialog', { name: 'Lead를 등록합니다.' });
      await d.getByLabel('회사').fill('솔빛에너지');
      await d.getByLabel('담당자 이름').fill('임하준');
      await d.getByLabel('전화').fill('010-0000-0001');
      await d.getByLabel('이메일').fill('hajun.lim@example.invalid');
      await d.getByLabel('출처').selectOption({ index: 1 });
      await snap(R, '2-lead-new', { company: d.getByLabel('회사'), contact: d.getByLabel('담당자 이름'), source: d.getByLabel('출처'), submit: d.getByRole('button', { name: '등록완료' }) });
      await d.getByRole('button', { name: '등록완료' }).click();
      await R.getByText('솔빛에너지 Lead를 등록했습니다.').waitFor({ timeout: 10000 });
    });
    const header = (p) => p.locator('.c-rh-title');
    await step('2-lead-detail', async () => {
      await R.getByRole('textbox', { name: 'Lead 검색' }).fill('솔빛에너지');
      await R.getByRole('textbox', { name: 'Lead 검색' }).press('Enter');
      await R.getByRole('link', { name: '솔빛에너지', exact: true }).click();
      await header(R).locator('h2', { hasText: '솔빛에너지' }).waitFor();
      await snap(R, '2-lead-detail', { stagebar: R.locator('[data-slot="stage-bar"]'), activityTab: R.getByRole('tab', { name: /^활동/ }), convert: header(R).getByRole('button', { name: '▶ 전환' }) });
    });
    await step('2-lead-stage', async () => {
      const bar = R.locator('[data-slot="stage-bar"]');
      await bar.locator('[data-stage-id="CONTACTING"]').click();
      const d = R.getByRole('dialog', { name: "'접촉중' 단계로 이동합니다." });
      await snap(R, '2-lead-stage-confirm', { move: d.getByRole('button', { name: '이동' }) });
      await d.getByRole('button', { name: '이동' }).click();
      await header(R).locator('.p-st', { hasText: '접촉중' }).waitFor({ timeout: 10000 });
      await bar.locator('[data-stage-id="QUALIFIED"]').click();
      await R.getByRole('dialog', { name: "'적격' 단계로 이동합니다." }).getByRole('button', { name: '이동' }).click();
      await header(R).locator('.p-st', { hasText: '적격' }).waitFor({ timeout: 10000 });
    });
    await step('2-lead-convert', async () => {
      await header(R).getByRole('button', { name: '▶ 전환' }).click();
      const d = R.getByRole('dialog', { name: 'Lead를 고객으로 전환합니다.' });
      await d.getByLabel('예상 금액').fill('1500000');
      await snap(R, '2-lead-convert', { account: d.locator('[data-section="account"]'), opportunity: d.locator('[data-section="opportunity"]'), submit: d.getByRole('button', { name: '전환', exact: true }) });
      await d.getByRole('button', { name: '전환', exact: true }).click();
      await R.getByText('임하준 Lead를 전환했습니다.').waitFor({ timeout: 15000 });
      await R.locator('[data-state-region="lead-conversion"]').waitFor();
      await snap(R, '2-lead-converted', { result: R.locator('[data-state-region="lead-conversion"]') });
    });
    await step('2-lead-disqualify', async () => {
      await R.goto(`${base}/leads/${leads[3].id}`, { waitUntil: 'networkidle' });
      await R.locator('[data-slot="stage-bar"]').getByRole('button', { name: '부적격 처리' }).click();
      const d = R.getByRole('dialog', { name: "'별빛소재' Lead를 부적격 처리합니다." });
      await d.getByLabel('사유').selectOption({ label: '기타' });
      await d.getByLabel('비고').fill('예산 계획 없음');
      await snap(R, '2-lead-disqualify', { reason: d.getByLabel('사유'), submit: d.getByRole('button', { name: '부적격 처리' }) });
      await d.getByRole('button', { name: '부적격 처리' }).click();
      await header(R).locator('.p-chip', { hasText: '부적격' }).waitFor({ timeout: 10000 });
      await snap(R, '2-lead-disqualified', { chip: header(R).locator('.p-chip', { hasText: '부적격' }) });
    });

    // ============================================================ 3장 영업기회
    await step('3-opps-list', async () => {
      await R.goto(`${base}/opportunities`, { waitUntil: 'networkidle' });
      await R.locator('tr[data-row-id]').first().waitFor();
      await snap(R, '3-opps-list', { create: R.getByRole('button', { name: '＋ 신규 영업기회' }), search: R.getByRole('textbox', { name: '영업기회 검색' }), kanban: R.getByText('Kanban', { exact: true }).first() });
    });
    await step('3-opp-new', async () => {
      await R.getByRole('button', { name: '＋ 신규 영업기회' }).click();
      const d = R.getByRole('dialog', { name: '영업기회를 등록합니다.' });
      await d.getByLabel('기회명').fill('누리전자 설비 교체');
      await d.getByRole('combobox', { name: '고객사' }).fill('누리전자');
      await R.getByRole('option', { name: /누리전자/ }).first().click();
      await d.getByLabel('예상 공급가액').fill('15000000');
      await snap(R, '3-opp-new', { name: d.getByLabel('기회명'), account: d.getByRole('combobox', { name: '고객사' }), amount: d.getByLabel('예상 공급가액'), submit: d.getByRole('button', { name: '등록완료' }) });
      await d.getByRole('button', { name: '등록완료' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    await step('3-opps-kanban', async () => {
      await R.goto(`${base}/opportunities?view=kanban`, { waitUntil: 'networkidle' });
      await R.locator('.c-kcard').first().waitFor();
      await snap(R, '3-opps-kanban', { board: R.locator('.c-board') });
    });
    await step('3-kanban-drag', async () => {
      const card = R.locator('.c-kcard', { hasText: '다온시스템 유지보수 계약' });
      const cols = R.locator('.c-kcol');
      const target = cols.nth(1);
      await card.hover();
      await R.mouse.down();
      const tb = await target.boundingBox();
      await R.mouse.move(tb.x + tb.width / 2, tb.y + 220, { steps: 10 });
      await snap(R, '3-kanban-dragging', { card, target });
      await R.mouse.up();
      await R.waitForSelector('.p-toast');
    });
    await step('3-opp-detail', async () => {
      await R.goto(`${base}/opportunities/${oppNuri.id}`, { waitUntil: 'networkidle' });
      await R.locator('[data-slot="stage-bar"]').waitFor();
      await snap(R, '3-opp-detail', { stagebar: R.locator('[data-slot="stage-bar"]'), lose: R.getByRole('button', { name: '실패 처리' }).first() });
    });
    await step('3-opp-stage-back', async () => {
      await R.goto(`${base}/opportunities/${oppHanbit.id}`, { waitUntil: 'networkidle' });
      await R.locator('[data-slot="stage-bar"] button.c-step').first().click();
      const d = R.getByRole('dialog', { name: '이전 단계로 되돌립니다.' });
      await d.getByLabel(/역행 사유/).fill('요구사항 재확인');
      await snap(R, '3-opp-stage-back', { reason: d.getByLabel(/역행 사유/), move: d.getByRole('button', { name: '이동' }) });
      await d.getByRole('button', { name: '취소' }).click();
    });
    await step('3-opp-lose', async () => {
      await R.goto(`${base}/opportunities/${oppNuri.id}`, { waitUntil: 'networkidle' });
      await R.getByRole('button', { name: '실패 처리' }).first().click();
      const d = R.getByRole('dialog', { name: /실패 처리합니다/ });
      await d.getByLabel('실패 사유').selectOption({ index: 1 });
      await snap(R, '3-opp-lose', { reason: d.getByLabel('실패 사유'), submit: d.getByRole('button', { name: '실패 처리' }) });
      await d.getByRole('button', { name: '취소' }).click();
    });

    // ============================================================ 4장 활동·Task
    await step('4-activity-new', async () => {
      await R.goto(`${base}/accounts/${saeron.acc.id}`, { waitUntil: 'networkidle' });
      await R.getByRole('tab', { name: /^활동/ }).click();
      await R.getByRole('button', { name: '＋ 활동 기록' }).click();
      const d = R.getByRole('dialog', { name: '활동을 기록합니다.' });
      await d.getByLabel(/제목/).fill('견적 일정 협의 통화');
      await d.getByLabel('내용').fill('납기 조건을 확인했습니다.');
      await snap(R, '4-activity-new', { subject: d.getByLabel(/제목/), body: d.getByLabel('내용'), submit: d.getByRole('button', { name: '기록' }) });
      await d.getByRole('button', { name: '기록' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    await step('4-task-new', async () => {
      await R.getByRole('tab', { name: /^개요/ }).click().catch(() => {});
      const panel = R.locator('[data-slot="related-task"], [data-state-region="related-task"]').first();
      await R.getByRole('button', { name: '＋ Task' }).first().click();
      const d = R.getByRole('dialog', { name: 'Task를 등록합니다.' });
      await d.getByLabel('제목').fill('견적서 발송');
      await d.getByLabel('기한', { exact: true }).fill('2099-12-05');
      await snap(R, '4-task-new', { title: d.getByLabel('제목'), due: d.getByLabel('기한', { exact: true }), submit: d.getByRole('button', { name: '등록' }) });
      await d.getByRole('button', { name: '등록' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
      void panel;
    });
    await step('4-tasks-list', async () => {
      await R.goto(`${base}/tasks`, { waitUntil: 'networkidle' });
      await R.getByText('한빛정밀 견적서 일정 확인').first().waitFor();
      await snap(R, '4-tasks-list', { overdue: R.getByText('지남').first(), complete: R.getByRole('button', { name: /완료 처리: 한빛정밀 견적서 일정 확인/ }) });
    });
    await step('4-task-done', async () => {
      await R.getByRole('button', { name: /완료 처리: 한빛정밀 견적서 일정 확인/ }).click();
      const d = R.getByRole('dialog', { name: /완료 처리합니다/ });
      await snap(R, '4-task-done', { confirm: d.getByRole('button', { name: '완료 처리' }) });
      await d.getByRole('button', { name: '완료 처리' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });

    // ============================================================ 5장 상품 카탈로그(운영 관리자)
    await step('5-products-list', async () => {
      await A.goto(`${base}/products`, { waitUntil: 'networkidle' });
      await A.getByRole('link', { name: 'CHZ-M100' }).waitFor();
      await snap(A, '5-products-list', { create: A.getByRole('button', { name: /신규 상품/ }), search: A.getByRole('textbox', { name: '상품 검색' }) });
    });
    await step('5-product-new', async () => {
      await A.getByRole('button', { name: /신규 상품/ }).click();
      const d = dialog(A);
      await d.getByRole('textbox', { name: /코드/ }).fill('CHZ-CB01');
      await d.getByRole('textbox', { name: /명칭/ }).fill('모터 연결 케이블');
      await d.getByRole('combobox', { name: /판매 단위/ }).selectOption({ index: 1 });
      await d.getByRole('textbox', { name: /기준가/ }).fill('15000');
      await snap(A, '5-product-new', { code: d.getByRole('textbox', { name: /코드/ }), name: d.getByRole('textbox', { name: /명칭/ }), uom: d.getByRole('combobox', { name: /판매 단위/ }), price: d.getByRole('textbox', { name: /기준가/ }), submit: d.getByRole('button', { name: '저장' }) });
      await d.getByRole('button', { name: '저장' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    await step('5-product-detail', async () => {
      await A.goto(`${base}/products`, { waitUntil: 'networkidle' });
      await A.getByRole('link', { name: 'CHZ-M100' }).click();
      await A.locator('.c-rh-title').waitFor();
      await snap(A, '5-product-detail', { edit: A.getByRole('button', { name: '수정' }), deactivate: A.getByRole('button', { name: '비활성', exact: true }) });
    });

    // ============================================================ 6장 견적(UI): 영업기회 → 신규 견적 → 품목 → 저장 → 승인 요청 → 승인 → 발송 → 수락
    let quoteId = '';
    const actionsBar = (p) => p.locator('[data-slot="record-actions"]');
    await step('6-quote-new', async () => {
      await R.goto(`${base}/opportunities/${oppHanbit.id}`, { waitUntil: 'networkidle' });
      await R.getByRole('button', { name: '더보기' }).click();
      await R.getByRole('menuitem', { name: '＋ 견적 작성' }).click();
      const d = dialog(R);
      await d.getByLabel(/유효 기한/).fill('2099-12-31');
      await snap(R, '6-quote-new', { valid: d.getByLabel(/유효 기한/), submit: d.getByRole('button', { name: '작성', exact: true }) });
      await d.getByRole('button', { name: '작성', exact: true }).click();
      await R.waitForURL(/\/quotes\/[0-9a-f-]+$/);
      quoteId = new URL(R.url()).pathname.split('/').pop();
      await R.waitForSelector('[data-slot="lines-edit"]');
    });
    await step('6-quote-draft-empty', async () => {
      await snap(R, '6-quote-draft-empty', { search: R.getByRole('combobox', { name: '품목 검색' }), submit: actionsBar(R).getByRole('button', { name: '▶ 승인 요청' }) });
    });
    await step('6-quote-lines', async () => {
      await R.getByRole('combobox', { name: '품목 검색' }).focus();
      await R.keyboard.type('CHZ-M100');
      await R.waitForSelector('[role="option"][data-product="CHZ-M100"]');
      await R.waitForFunction(() => !document.querySelector('[data-slot="searching"]'));
      await R.keyboard.press('Enter');
      await R.keyboard.press('Control+A');
      await R.keyboard.type('3');
      await R.waitForFunction(() => !document.querySelector('[data-slot="calc-status"]') && !document.querySelector('.p-dl.c-stale'), null, { timeout: 15000 });
      await snap(R, '6-quote-lines', { search: R.getByRole('combobox', { name: '품목 검색' }), lines: R.locator('[data-slot="lines-edit"]'), save: actionsBar(R).getByRole('button', { name: '임시 저장' }), totals: R.locator('[data-slot="totals"], .p-dl').first() });
    });
    await step('6-quote-saved', async () => {
      await actionsBar(R).getByRole('button', { name: '임시 저장' }).click();
      await waitToast(R, '견적을 저장했습니다.');
      await R.waitForFunction(() => document.querySelector('[data-slot="record-actions"] [data-action="submit"]:not([aria-disabled])'));
      await snap(R, '6-quote-saved', { submit: actionsBar(R).getByRole('button', { name: '▶ 승인 요청' }) });
    });
    await step('6-quote-submit', async () => {
      await actionsBar(R).getByRole('button', { name: '▶ 승인 요청' }).click();
      const d = dialog(R);
      await d.waitFor();
      await snap(R, '6-quote-submit', { totals: d.locator('[data-slot="totals"]'), confirm: d.getByRole('button', { name: '승인 요청', exact: true }) });
      await d.getByRole('button', { name: '승인 요청', exact: true }).click();
      await waitToast(R, '승인을 요청했습니다.');
      await R.waitForFunction(() => document.querySelector('[data-record="quotation"] [data-chip="status"]')?.textContent === '승인대기', null, { timeout: 10000 });
      await snap(R, '6-quote-pending', { chip: R.locator('[data-record="quotation"] [data-chip="status"]').first() });
    });
    // 관리자(영업 관리자) — 승인함 → 승인 / 반려
    const mgr2 = mgrPage ? { page: mgrPage } : await newContext(browser, base, MGR);
    const M = mgr2.page;
    await step('6-approvals', async () => {
      await M.goto(`${base}/quotes/approvals`, { waitUntil: 'networkidle' });
      await M.waitForSelector('tr[data-row-id]');
      await snap(M, '6-approvals', { list: M.locator('table').first(), first: M.locator(`tr[data-row-id="${quoteId}"] a`).first() });
    });
    await step('6-quote-approve', async () => {
      await M.goto(`${base}/quotes/${quoteId}`, { waitUntil: 'networkidle' });
      await M.waitForSelector('[data-slot="record-actions"]');
      await snap(M, '6-quote-review', { approve: actionsBar(M).getByRole('button', { name: '승인', exact: true }), reject: actionsBar(M).getByRole('button', { name: '반려', exact: true }) });
      await actionsBar(M).getByRole('button', { name: '승인', exact: true }).click();
      const d = dialog(M);
      await snap(M, '6-quote-approve', { confirm: d.getByRole('button', { name: '승인', exact: true }) });
      await d.getByRole('button', { name: '승인', exact: true }).click();
      await waitToast(M, '견적을 승인했습니다.');
    });
    await step('6-quote-reject', async () => {
      await M.goto(`${base}/quotes/${quoteSaeron.id}`, { waitUntil: 'networkidle' });
      await M.waitForSelector('[data-slot="record-actions"]');
      await actionsBar(M).getByRole('button', { name: '반려', exact: true }).click();
      const d = dialog(M);
      await d.getByRole('textbox').fill('단가 근거를 보완해주세요.');
      await snap(M, '6-quote-reject', { reason: d.getByRole('textbox'), confirm: d.getByRole('button', { name: '반려', exact: true }) });
      await d.getByRole('button', { name: '반려', exact: true }).click();
      await waitToast(M, '견적을 반려했습니다.');
    });
    await step('6-quote-revise', async () => {
      await R.goto(`${base}/quotes/${quoteSaeron.id}`, { waitUntil: 'networkidle' });
      await R.waitForSelector('[data-slot="record-actions"]');
      await snap(R, '6-quote-rejected', { revise: actionsBar(R).getByRole('button', { name: '개정 작성' }), chip: R.locator('[data-record="quotation"] [data-chip="status"]').first() });
      await R.getByRole('tab', { name: '개정·상태 이력' }).click();
      await snap(R, '6-quote-revisions', { open: R.locator('[data-revision="1"]').getByRole('button', { name: '상태 이력 보기' }) });
      await R.locator('[data-revision="1"]').getByRole('button', { name: '상태 이력 보기' }).click();
      await R.waitForSelector('[data-slot="status-history"]');
      await snap(R, '6-quote-history', { history: R.locator('[data-slot="status-history"]') });
    });
    await step('6-quote-send', async () => {
      await R.goto(`${base}/quotes/${quoteId}`, { waitUntil: 'networkidle' });
      await R.waitForSelector('[data-slot="record-actions"]');
      await actionsBar(R).getByRole('button', { name: '▶ 발송 기록' }).click();
      const d = dialog(R);
      await d.getByLabel('방법 메모').fill('이메일');
      await snap(R, '6-quote-send', { memo: d.getByLabel('방법 메모'), confirm: d.getByRole('button', { name: '발송 기록', exact: true }) });
      await d.getByRole('button', { name: '발송 기록', exact: true }).click();
      await waitToast(R, '발송을 기록했습니다.');
      await R.waitForFunction(() => document.querySelector('[data-record="quotation"] [data-chip="status"]')?.textContent === '발송됨', null, { timeout: 10000 });
    });
    await step('6-quote-accept', async () => {
      // 수락 시각은 발송 시각 이후여야 한다 — 분 단위 입력이라 발송한 분이 지난 뒤에 입력한다
      const kst = (d) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d).replace(' ', 'T');
      const sentAt = Date.parse((await must('견적 조회', call(R, 'GET', `/quotations/${quoteId}`))).latestRevision.sentAt);
      while (kst(new Date()) === kst(new Date(sentAt))) await new Promise((res) => setTimeout(res, 2000));
      await actionsBar(R).getByRole('button', { name: '▶ 고객 수락 기록' }).click();
      const d = dialog(R);
      await d.getByLabel('고객 담당자').selectOption(hanbit.c.id);
      await d.getByRole('radio', { name: '이메일' }).click();
      await d.getByLabel('실제 수락 시각').fill(kst(new Date()));
      await d.getByLabel('증빙 참조').fill('DOC-HANBIT-0001');
      await snap(R, '6-quote-accept', { contact: d.getByLabel('고객 담당자'), channel: d.getByRole('radio', { name: '이메일' }), at: d.getByLabel('실제 수락 시각'), evidence: d.getByLabel('증빙 참조'), confirm: d.getByRole('button', { name: '수락 기록' }) });
      await d.getByRole('button', { name: '수락 기록' }).click();
      await waitToast(R, '수락을 기록했습니다.');
      await R.waitForFunction(() => document.querySelector('[data-record="quotation"] [data-chip="status"]')?.textContent === '수락됨', null, { timeout: 10000 });
      await R.waitForSelector('[data-chip="erp"]');
    });

    // ============================================================ 7장 ERP 연동 요청(연동 운영자)
    const op = await newContext(browser, base, OPER);
    ctxs.push(op.ctx);
    const O = op.page;
    menus.operator = await readMenu(O);
    const quote = await must('견적', call(R, 'GET', `/quotations/${quoteId}`));
    const requestId = quote.integration.requestId;
    const detailOf = async () => (await must('요청 조회', call(O, 'GET', `/integration/requests/${requestId}`)));
    const until = async (fn, what) => {
      for (let i = 0; i < 60; i += 1) {
        const v = await fn();
        if (v) return v;
        await new Promise((res) => setTimeout(res, 1000));
      }
      throw new Error(`시간 초과: ${what}`);
    };
    // 매핑을 등록하기 전에 찍어야 「미매핑」이 보인다. 창은 저장하지 않고 닫는다
    await step('7-erp-mapping', async () => {
      await O.goto(`${base}/admin/erp-mapping`, { waitUntil: 'networkidle' });
      await O.locator('tr[data-row-id]').first().waitFor();
      const row = O.locator('tr[data-row-id] [data-row-link]').first();
      await snap(O, '7-erp-mapping', { target: O.getByRole('radiogroup', { name: '대상' }), search: O.getByRole('textbox', { name: '매핑 검색' }), mapping: O.getByRole('radiogroup', { name: '매핑 여부' }), row });
      await row.click();
      const d = dialog(O);
      await d.getByLabel(/대상 Item/).waitFor();
      await snap(O, '7-erp-mapping-form', { item: d.getByLabel(/대상 Item/), uom: d.getByLabel(/동등 단위/), submit: d.getByRole('button', { name: '매핑 등록' }) });
      await d.getByRole('button', { name: '취소' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    await step('7-integrations-list', async () => {
      await until(async () => ((await detailOf()).status === 'ACTION_REQUIRED' ? true : null), '조치 필요');
      await O.goto(`${base}/admin/integrations`, { waitUntil: 'networkidle' });
      await O.waitForSelector('tr[data-row-id]');
      await snap(O, '7-integrations-list', { count: O.locator('[data-slot="action-required-count"]'), search: O.getByRole('textbox', { name: '연동 요청 검색' }), row: O.locator(`tr[data-row-id="${requestId}"] [data-row-link]`) });
    });
    await step('7-integration-drawer', async () => {
      await O.locator(`tr[data-row-id="${requestId}"] [data-row-link]`).click();
      await O.waitForSelector('[data-slot="integration-banner"]');
      await snap(O, '7-integration-drawer', { banner: O.locator('[data-slot="integration-banner"]'), mapCustomer: O.locator('[data-action="map-customer"]'), retry: O.locator('[data-action="retry"]') });
    });
    await step('7-mapping-customer', async () => {
      await O.locator('[data-action="map-customer"]').click();
      const d = dialog(O);
      await d.getByLabel(/대상 고객 ID/).fill('ERP-C-0001');
      await snap(O, '7-mapping-customer', { id: d.getByLabel(/대상 고객 ID/), submit: O.locator('[data-action="submit"]') });
      await O.locator('[data-action="submit"]').click();
      await O.waitForFunction(() => !document.querySelector('[role="dialog"] input'), null, { timeout: 10000 });
    });
    await step('7-retry', async () => {
      await O.locator('[data-action="retry"]').click();
      const d = dialog(O);
      await d.getByLabel('재시도 사유').fill('고객 매핑 정정 후 재개');
      await snap(O, '7-retry', { reason: d.getByLabel('재시도 사유'), confirm: O.locator('[data-action="confirm-retry"]') });
      await O.locator('[data-action="confirm-retry"]').click();
      await O.waitForFunction(() => !document.querySelector('[data-action="confirm-retry"]'));
      await until(async () => {
        const dd = await detailOf();
        return dd.status === 'ACTION_REQUIRED' && dd.actionCode === 'UNMAPPED_ITEM' ? dd : null;
      }, '품목 미매핑');
      await O.reload({ waitUntil: 'networkidle' });
      await O.waitForSelector('[data-slot="integration-body"]');
      await O.waitForFunction(() => document.querySelector('[data-slot="action-message"]')?.textContent?.includes('견적 품목'), null, { timeout: 15000 });
      await snap(O, '7-item-unmapped', { banner: O.locator('[data-slot="integration-banner"]'), mapLine: O.locator('[data-action="map-line"]').first() });
    });
    await step('7-mapping-item', async () => {
      const second = await detailOf();
      const line = second.lines[0];
      await O.locator('[data-action="map-line"]').first().click();
      const d = dialog(O);
      await d.getByLabel(/대상 Item/).fill(`ERP-I-${line.uomCode}-0001`);
      await d.getByLabel(/동등 단위/).fill(line.uomCode);
      await snap(O, '7-mapping-item', { item: d.getByLabel(/대상 Item/), uom: d.getByLabel(/동등 단위/), submit: O.locator('[data-action="submit"]') });
      await O.locator('[data-action="submit"]').click();
      await O.waitForFunction(() => !document.querySelector('[role="dialog"] input'), null, { timeout: 10000 });
      await O.locator('[data-action="retry"]').click();
      await dialog(O).getByLabel('재시도 사유').fill('품목 매핑 후 재개');
      await O.locator('[data-action="confirm-retry"]').click();
      await O.waitForFunction(() => !document.querySelector('[data-action="confirm-retry"]'));
      await until(async () => ((await detailOf()).status === 'SUCCEEDED' ? true : null), '성공');
      await O.reload({ waitUntil: 'networkidle' });
      await O.waitForFunction(() => document.querySelector('[data-slot="integration-body"] [data-chip="mock"]'), null, { timeout: 15000 });
      await snap(O, '7-integration-success', { summary: O.locator('[data-slot="integration-summary"]') });
    });

    // ============================================================ 8장 대시보드(영업 관리자)
    await step('8-dashboard', async () => {
      await M.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
      await snap(M, '8-dashboard-month', { period: M.getByText('월별', { exact: true }), prev: M.getByRole('button', { name: '이전 기간' }), next: M.getByRole('button', { name: '다음 기간' }) });
      await M.getByText('전체', { exact: true }).first().click(); // 기간 필터 '전체' — 날짜에 따라 달라지지 않게
      await settleDash(M);
      await snap(M, '8-dashboard', { period: M.getByText('월별', { exact: true }), all: M.getByText('전체', { exact: true }).first(), quotes: M.getByText('견적 현황', { exact: true }) });
    });
    await step('0-layout', async () => {
      await R.goto(`${base}/opportunities`, { waitUntil: 'networkidle' });
      await R.locator('tr[data-row-id]').first().waitFor();
      await snap(R, '0-layout', { nav: R.getByRole('navigation', { name: '주 메뉴' }), search: R.locator('[data-slot="global-search"]'), settings: R.getByRole('link', { name: '환경설정' }), logout: R.locator('[data-action="logout"]') });
    });
    await step('0-settings', async () => {
      await R.goto(`${base}/settings`, { waitUntil: 'networkidle' });
      await snap(R, '0-settings', { theme: R.getByRole('radiogroup').first() });
    });

    // ============================================================ 9장 나머지(운영 관리자)
    await step('9-user-deactivate', async () => {
      await A.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
      await A.getByRole('textbox').first().fill('김하늘');
      await A.keyboard.press('Enter');
      await A.getByRole('cell', { name: '김하늘' }).first().click();
      await A.getByRole('dialog').getByRole('button', { name: '비활성', exact: true }).click();
      await dialog(A).getByRole('button', { name: '비활성으로 바꾸기' }).click();
      const d = dialog(A);
      await d.getByLabel(/이관받을 사용자/).waitFor();
      const select = d.getByLabel(/이관받을 사용자/);
      await select.selectOption({ label: await select.locator('option').filter({ hasText: '영업' }).first().textContent() }).catch(async () => select.selectOption({ index: 1 }));
      await snap(A, '9-user-transfer', { target: d.getByLabel(/이관받을 사용자/), confirm: d.getByRole('button', { name: '이관하고 비활성화' }) });
      await d.getByRole('button', { name: '이관하고 비활성화' }).click();
    });
    await step('9-codes', async () => {
      await A.goto(`${base}/admin/codes`, { waitUntil: 'networkidle' });
      await snap(A, '9-codes', { add: A.getByRole('button', { name: /코드 추가/ }), groups: A.getByText('코드 그룹', { exact: true }), edit: A.getByRole('button', { name: /코드 편집/ }).first() });
    });
    await step('9-code-edit', async () => {
      await A.getByRole('button', { name: /코드 편집/ }).first().click();
      const d = dialog(A);
      await d.locator('[data-slot="code-actions"]').waitFor();
      await snap(A, '9-code-edit', { actions: d.locator('[data-slot="code-actions"]'), save: d.getByRole('button', { name: '저장' }) });
      await d.getByRole('button', { name: '취소' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    await step('9-company', async () => {
      await A.goto(`${base}/admin/company`, { waitUntil: 'networkidle' });
      await snap(A, '9-company', { save: A.getByRole('button', { name: '변경사항 저장' }) });
    });
    await step('9-audit', async () => {
      await A.goto(`${base}/admin/audit-log`, { waitUntil: 'networkidle' });
      await snap(A, '9-audit', { table: A.locator('table').first() });
    });
    // 역할·권한: 기본 역할은 바꾸지 않고, 복사해 만든 새 역할에서만 고친다(저장하지 않는다)
    const rolePanel = A.locator('[data-record="role"]');
    await step('9-roles', async () => {
      await A.goto(`${base}/admin/roles`, { waitUntil: 'networkidle' });
      await A.locator('[data-role-id]', { hasText: '영업 담당자' }).click();
      await rolePanel.locator('#role-name', { hasText: '영업 담당자' }).waitFor();
      await rolePanel.locator('[data-slot="role-permissions"] select').first().waitFor();
      await snap(A, '9-roles', { list: A.locator('nav[aria-labelledby="role-list-title"]'), table: rolePanel.locator('[data-slot="role-permissions"]'), copy: rolePanel.getByRole('button', { name: '이 역할 복사' }) });
    });
    await step('9-roles-copy', async () => {
      await rolePanel.getByRole('button', { name: '이 역할 복사' }).click();
      const d = dialog(A);
      await d.getByLabel(/새 역할 이름/).fill('내근 영업');
      await snap(A, '9-roles-copy', { name: d.getByLabel(/새 역할 이름/), submit: d.getByRole('button', { name: '만들기' }) });
      await d.getByRole('button', { name: '만들기' }).click();
      await rolePanel.locator('#role-name', { hasText: '내근 영업' }).waitFor({ timeout: 10000 });
    });
    await step('9-roles-edit', async () => {
      await A.goto(A.url(), { waitUntil: 'networkidle' }); // 복사 안내(토스트)가 화면을 가리지 않게 다시 연다
      const scope = rolePanel.getByRole('combobox', { name: '활동 조회 범위' }); // 고객·담당자 조회는 잠겨 있어 활동 조회로 보인다
      await scope.selectOption('');
      const save = rolePanel.locator('[data-action="update-permissions"]');
      await rolePanel.locator('[data-slot="change-summary"]').waitFor();
      await scope.scrollIntoViewIfNeeded();
      await save.scrollIntoViewIfNeeded();
      await snap(A, '9-roles-edit', { scope, summary: rolePanel.locator('[data-slot="change-summary"]'), save });
      await rolePanel.locator('[data-action="discard"]').click();
      await rolePanel.locator('[data-slot="change-summary"]').waitFor({ state: 'hidden' });
    });
    await step('9-roles-deactivate', async () => {
      await A.goto(A.url(), { waitUntil: 'networkidle' });
      await rolePanel.locator('#role-name', { hasText: '내근 영업' }).waitFor();
      const off = rolePanel.getByRole('button', { name: '비활성화' });
      await snap(A, '9-roles-state', { rename: rolePanel.getByRole('button', { name: '이름 변경' }), off });
      await off.click();
      const d = dialog(A);
      await snap(A, '9-roles-deactivate', { confirm: d.getByRole('button', { name: '비활성화' }) });
      await d.locator('[data-action="role-action-cancel"]').click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    });
    // 파이프라인 단계: 저장하지 않는다(3장의 칸반·단계 바가 달라지지 않게)
    await step('9-pipeline', async () => {
      await A.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
      await A.locator('tr[data-row-id]').first().waitFor();
      await snap(A, '9-pipeline', { add: A.locator('[data-action="new-stage"]'), edit: A.locator('tr[data-row-id] [data-action="update"]').first(), order: A.getByRole('button', { name: /순서 바꾸기/ }).first() });
    });
    await step('9-pipeline-edit', async () => {
      await A.locator('[data-action="new-stage"]').click();
      const d = dialog(A);
      await d.getByLabel(/표시명/).fill('현장 실사');
      await snap(A, '9-pipeline-edit', { label: d.getByLabel(/표시명/), send: d.getByLabel('이 단계에서 견적 발송 가능'), submit: d.getByRole('button', { name: '저장' }) });
      await d.getByRole('button', { name: '취소' }).click();
      await A.getByRole('button', { name: '버리고 닫기' }).click();
    });

    // ============================================================ PHASE 7 장면
    // 앞 장면의 목록·대시보드가 달라지지 않게 자료를 만드는 장면은 모두 끝에 둔다
    const discardIfAsked = async (page) => {
      const discard = page.getByRole('button', { name: '버리고 닫기' });
      await discard.click({ timeout: 2000 }).catch(() => {});
    };
    const closeDialog = async (page, d) => {
      await d.getByRole('button', { name: '취소' }).click();
      await discardIfAsked(page);
      await d.waitFor({ state: 'hidden', timeout: 10000 });
    };
    const mkUser = (name, email) => must(`사용자 ${name}`, call(A, 'POST', '/admin/users', { displayName: name, email, password: `${PASS}u1`, roles: ['SALES_REP'] }));
    const transfer = (kind, record, to) => must('이관', call(M, 'POST', `/${kind}/${record.id}/actions/transfer`, { ownerUserId: to.id }, `/${kind}/${record.id}`));
    const openUser = async (name) => {
      await A.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
      await A.getByRole('textbox').first().fill(name);
      await A.keyboard.press('Enter');
      await A.getByRole('cell', { name }).first().click();
      const drawer = A.getByRole('dialog').last();
      await drawer.getByRole('button', { name: '역할 변경' }).waitFor({ timeout: 10000 });
      return drawer;
    };

    await step('0-version-conflict', async () => {
      await R.goto(`${base}/accounts/${saeron.acc.id}`, { waitUntil: 'networkidle' });
      await header(R).getByRole('button', { name: '수정' }).click();
      const d = R.getByRole('dialog', { name: '고객사를 수정합니다.' });
      await d.getByLabel('전화').fill('02-555-0111');
      // 창을 연 뒤 다른 곳에서 먼저 저장된 상황
      await must('먼저 저장', call(R, 'PATCH', `/accounts/${saeron.acc.id}`, { phone: '02-555-0122' }, `/accounts/${saeron.acc.id}`));
      await d.getByRole('button', { name: '저장' }).click();
      const reload = d.getByRole('button', { name: '최신 내용 불러오기' });
      await reload.waitFor({ timeout: 10000 });
      await snap(R, '0-version-conflict', { reload, save: d.getByRole('button', { name: '저장' }) });
      await closeDialog(R, d);
    });
    await step('0-logout-confirm', async () => {
      const opp = await mkOpp('누리전자 추가 공급', nuri, '3000000', null);
      const q = await mkQuote(opp, 'CHZ-M100', '2', false);
      await R.goto(`${base}/quotes/${q.id}`, { waitUntil: 'networkidle' });
      await R.getByLabel('1행 수량').fill('4');
      await R.locator('[data-slot="unsaved-note"]').waitFor();
      await R.locator('[data-action="logout"]').filter({ visible: true }).first().click();
      const keep = R.getByRole('button', { name: '계속 입력' });
      await keep.waitFor();
      await snap(R, '0-logout-confirm', { keep, leave: R.getByRole('button', { name: '나가기' }) });
      await keep.click();
    });
    await step('4-task-restricted', async () => {
      const opp = await mkOpp('누리전자 창고 증설', nuri, '7000000', null);
      await must('Task', call(R, 'POST', '/tasks', { title: '창고 증설 현장 방문', dueDate: '2099-12-01', accountId: nuri.acc.id, opportunityId: opp.id }));
      const manager = await must('관리자 확인', call(M, 'GET', '/auth/me'));
      await transfer('opportunities', opp, { id: manager.user.id });
      await R.goto(`${base}/tasks`, { waitUntil: 'networkidle' });
      const restricted = R.getByText('접근 권한이 없는 거래').first();
      await restricted.waitFor({ timeout: 10000 });
      await snap(R, '4-task-restricted', { restricted });
    });

    // 담당자가 비활성인 재개: 로그인하지 않는 새 사용자에게 넘긴 뒤 닫고, 그 사용자를 비활성화한다
    let leadGone = null;
    let oppGone = null;
    await step('재개 자료', async () => {
      const gone = await mkUser('서지안', 'jian.seo@example.invalid');
      leadGone = await must('Lead', call(R, 'POST', '/leads', { companyName: '노을전자', contactName: '배서준', email: 'seojun.bae@example.invalid', phone: '010-0000-0002' }));
      oppGone = await mkOpp('누리전자 검사 장비', nuri, '6000000', null);
      await transfer('leads', leadGone, gone);
      await transfer('opportunities', oppGone, gone);
      await M.goto(`${base}/leads/${leadGone.id}`, { waitUntil: 'networkidle' });
      await M.locator('[data-slot="stage-bar"]').getByRole('button', { name: '부적격 처리' }).click();
      let d = M.getByRole('dialog', { name: "'노을전자' Lead를 부적격 처리합니다." });
      await d.getByLabel('사유').selectOption({ label: '기타' });
      await d.getByLabel('비고').fill('예산 보류');
      await d.getByRole('button', { name: '부적격 처리' }).click();
      await header(M).locator('.p-chip', { hasText: '부적격' }).waitFor({ timeout: 10000 });
      await M.goto(`${base}/opportunities/${oppGone.id}`, { waitUntil: 'networkidle' });
      await M.getByRole('button', { name: '실패 처리' }).first().click();
      d = M.getByRole('dialog', { name: /실패 처리합니다/ });
      await d.getByLabel('실패 사유').selectOption({ index: 1 });
      await d.getByRole('button', { name: '실패 처리' }).click();
      await d.waitFor({ state: 'hidden', timeout: 10000 });
      await must('비활성', call(A, 'POST', `/admin/users/${gone.id}/actions/deactivate`, undefined, `/admin/users/${gone.id}`));
    });
    const snapReopen = async (name, url, title) => {
      await M.goto(url, { waitUntil: 'networkidle' });
      await header(M).getByRole('button', { name: '재개', exact: true }).click();
      const d = M.getByRole('dialog', { name: title });
      const owner = d.getByLabel('새 담당자');
      await owner.waitFor({ timeout: 10000 });
      await d.getByLabel('재개 사유').fill('고객이 다시 검토를 요청');
      await snap(M, name, { reason: d.getByLabel('재개 사유'), owner, submit: d.getByRole('button', { name: '재개', exact: true }) });
      await closeDialog(M, d);
    };
    await step('2-lead-reopen-owner', () => snapReopen('2-lead-reopen-owner', `${base}/leads/${leadGone.id}`, /Lead를 재개합니다/));
    await step('3-opp-reopen-owner', () => snapReopen('3-opp-reopen-owner', `${base}/opportunities/${oppGone.id}`, /영업기회를 재개합니다/));

    await step('9-user-new-rejected', async () => {
      await A.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
      await A.getByRole('button', { name: /사용자 등록/ }).click();
      const d = dialog(A);
      await d.getByLabel(/이메일/).fill(NEWUSER);
      await d.getByLabel(/표시명/).fill('김하늘');
      await d.getByLabel(/초기 비밀번호/).fill(NEWUSER_PASS);
      await d.getByRole('checkbox', { name: '영업 담당자' }).check();
      await d.getByRole('button', { name: '등록', exact: true }).click();
      await d.getByText('이 이메일로는 등록할 수 없습니다.').first().waitFor({ timeout: 10000 });
      // 초기 비밀번호 칸은 가려진 채로 찍힌다(type=password)
      await snap(A, '9-user-new-rejected', { email: d.getByLabel(/이메일/) });
      await closeDialog(A, d);
    });

    const LOCKED_EMAIL = 'dohyun.nam@example.invalid';
    await step('9-role-warning', async () => {
      const holder = await mkUser('남도현', LOCKED_EMAIL);
      const opp = await mkOpp('누리전자 라인 점검', nuri, '2000000', null);
      await transfer('opportunities', opp, holder);
      const drawer = await openUser('남도현');
      await drawer.getByRole('button', { name: '역할 변경' }).click();
      const d = dialog(A);
      await d.getByRole('checkbox', { name: '연동 운영자' }).check();
      await d.getByRole('checkbox', { name: '영업 담당자' }).uncheck();
      await d.getByRole('button', { name: '역할 변경' }).click();
      const warning = A.locator('[data-slot="ownership-warnings"]');
      await warning.waitFor({ timeout: 10000 });
      await snap(A, '9-role-warning', { warning, close: warning.getByRole('button', { name: '닫기' }) });
    });
    // 잠금은 계정 단위라 다른 장면에 쓰지 않는 계정으로 한다. 5번째 실패까지는 일반 실패 안내, 그다음 시도에서 잠금 안내가 보인다
    await step('0-login-locked', async () => {
      const anon = await newContext(browser, base, '', '', false);
      ctxs.push(anon.ctx);
      const P = anon.page;
      await P.goto(`${base}/login`, { waitUntil: 'networkidle' });
      for (let i = 0; i < 6; i += 1) {
        await P.getByLabel('이메일').fill(LOCKED_EMAIL);
        await P.getByLabel('비밀번호').fill(`${PASS}-wrong`);
        await Promise.all([P.waitForResponse((r) => r.url().includes('/auth/login')), P.getByRole('button', { name: '로그인' }).click()]);
      }
      await P.getByText('로그인 시도가 많아 잠시 잠겼습니다.').first().waitFor({ timeout: 10000 });
      await snap(P, '0-login-locked');
      await anon.ctx.close();
    });
    await step('9-user-unlock', async () => {
      const drawer = await openUser('남도현');
      const unlock = drawer.getByRole('button', { name: '로그인 잠금 해제' });
      await unlock.click();
      await waitToast(A, '로그인 잠금을 해제 처리했습니다.');
      await snap(A, '9-user-unlock', { unlock });
    });
    writeFileSync(path.join(SHOTS, 'menus.json'), JSON.stringify(menus, null, 2) + '\n');
  } finally {
    for (const c of ctxs) await c.close().catch(() => {});
    await browser.close();
    await server.close();
  }
  if (failures.length) {
    console.error(`[manual-screenshots] 실패 ${failures.length}건\n` + failures.map((f) => ' - ' + f).join('\n'));
    process.exit(1);
  }
  console.log('[manual-screenshots] 완료');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
