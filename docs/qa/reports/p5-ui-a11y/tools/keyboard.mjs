// QA-P5 키보드 전용 흐름: 로그인 → 고객사 등록 → 견적 작성 → 승인.
// 조작은 Tab/Shift+Tab/Enter/Space/화살표/Esc/글자 입력만 쓴다(마우스 클릭 0회). 화면 이동은 키보드 내비 링크로,
// 견적 작성 출발점(영업기회 상세)만 page.goto 로 연다(주소창 입력에 해당).
// 각 Tab 마다 activeElement 와 초점 표시(outline/box-shadow) 여부를 기록한다.
// 사용(frontend 폴더): node scripts/_p5-keyboard.mjs  (P5_OUT, P5_PASS, P5_THEME 환경 변수)
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OUT = process.env.P5_OUT;
const BASE = process.env.P5_BASE ?? 'http://127.0.0.1:5623';
const PASS = process.env.P5_PASS;
const THEME = process.env.P5_THEME ?? 'light';
const SHOTS = path.join(OUT, 'keyboard');
mkdirSync(SHOTS, { recursive: true });
const log = [];
const steps = [];
const ok = (t) => { steps.push({ ok: true, t }); console.log('✓', t); };
const bad = (t) => { steps.push({ ok: false, t }); console.log('✗', t); };
const check = (c, t) => (c ? ok(t) : bad(t));
const tag = Date.now().toString(36).slice(-5);

async function focusInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { tag: 'body', name: '', visible: false, indicator: false, inDialog: false };
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
    const shadow = cs.boxShadow && cs.boxShadow !== 'none';
    const name = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return {
      tag: el.tagName.toLowerCase(), role: el.getAttribute('role') ?? '', name,
      visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight,
      indicator: outline || !!shadow, outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`,
      inDialog: !!el.closest('[role=dialog],[role=alertdialog]'),
      focusVisible: el.matches(':focus-visible'),
    };
  });
}

async function tab(page, where, back = false) {
  await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  const f = await focusInfo(page);
  log.push({ where, key: back ? 'Shift+Tab' : 'Tab', ...f });
  return f;
}
async function tabTo(page, where, match, max = 80) {
  for (let i = 0; i < max; i++) {
    const f = await tab(page, where);
    if (match(f)) return f;
  }
  throw new Error(`${where}: Tab ${max}회 안에 대상에 못 닿음`);
}
const nameIs = (s) => (f) => f.name.includes(s);

async function loginKb(page, email) {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await tabTo(page, 'login', (f) => f.tag === 'input' && /이메일/.test(f.name), 20);
  await page.keyboard.type(email);
  await tabTo(page, 'login', (f) => f.tag === 'input' && /비밀번호/.test(f.name), 5);
  await page.keyboard.type(PASS);
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await page.waitForLoadState('networkidle');
}

async function dialogTrap(page, where, n = 40) {
  let escaped = 0, lost = 0;
  for (let i = 0; i < n; i++) {
    const f = await tab(page, `${where}:trap`, i % 5 === 4);
    if (f.tag === 'body') lost++;
    else if (!f.inDialog) escaped++;
  }
  return { escaped, lost };
}

const browser = await chromium.launch();
async function ctxFor() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: THEME });
  await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, THEME);
  return ctx;
}
const shot = (page, n) => page.screenshot({ path: path.join(SHOTS, `${n}__${THEME}.png`) });

try {
  // ---------- 1. 로그인 (영업 담당자)
  const rc = await ctxFor();
  const r = await rc.newPage();
  await loginKb(r, 'sales-rep@example.invalid');
  ok('[1] 로그인: Tab→이메일 입력, Tab→비밀번호 입력, Enter 로 제출 → 셸');
  // 첫 Tab 은 본문 건너뛰기 링크인가
  const first = await tab(r, 'shell-first');
  log.push({ note: 'shell 첫 Tab', ...first });
  check(/본문|건너뛰|skip/i.test(first.name), `[1] 셸 첫 Tab 대상 = "${first.name}" (본문 바로가기 링크 여부)`);
  await shot(r, '1-shell-first-tab');

  // ---------- 2. 고객사 등록
  await tabTo(r, 'nav', (f) => f.tag === 'button' && f.name === '고객', 60);
  await r.keyboard.press('Enter');
  await r.waitForTimeout(200);
  await tabTo(r, 'nav', (f) => f.tag === 'a' && f.name === '고객사', 10);
  await r.keyboard.press('Enter');
  await r.waitForURL(/\/accounts$/);
  await r.waitForLoadState('networkidle');
  ok('[2] 내비 «고객사» 링크에 Tab 으로 도달 → Enter 로 이동');
  const nf = await focusInfo(r);
  log.push({ note: '라우트 이동 직후 초점', ...nf });
  check(nf.tag !== 'body', `[2] 화면 이동 직후 초점 위치 = ${nf.tag} "${nf.name}" (body 면 초점 사라짐)`);
  await tabTo(r, 'accounts', nameIs('신규 고객사'), 60);
  await r.keyboard.press('Enter');
  await r.getByRole('dialog').waitFor();
  await r.waitForTimeout(300);
  const df = await focusInfo(r);
  check(df.inDialog, `[2] 모달 열림 → 초점이 모달 안(${df.tag} "${df.name}")`);
  const trap = await dialogTrap(r, 'account-dialog');
  check(trap.escaped === 0 && trap.lost === 0, `[2] 모달 초점 가둠: Tab/Shift+Tab 40회 중 모달 밖 ${trap.escaped}회, body ${trap.lost}회`);
  await shot(r, '2-account-dialog-focus');
  await r.keyboard.press('Escape');
  await r.waitForTimeout(400);
  const closed = (await r.getByRole('dialog').count()) === 0;
  const back = await focusInfo(r);
  check(closed, '[2] Esc 로 모달 닫힘(입력 없음)');
  check(back.name.includes('신규 고객사'), `[2] 닫힌 뒤 초점 복귀 = ${back.tag} "${back.name}" (기대: «＋ 신규 고객사»)`);
  // 다시 열어 등록
  if (!back.name.includes('신규 고객사')) await tabTo(r, 'accounts', nameIs('신규 고객사'), 60);
  await r.keyboard.press('Enter');
  await r.getByRole('dialog').waitFor();
  await r.waitForTimeout(300);
  const NAME = `키보드고객${tag}`;
  const REG = `${String(Date.now()).slice(-10)}`;
  // 초점이 첫 필드(표시명)인지 확인, 아니면 Tab 으로 찾아감
  let f = await focusInfo(r);
  if (!/표시명/.test(f.name)) f = await tabTo(r, 'acc-form', (x) => /표시명/.test(x.name), 20);
  await r.keyboard.type(NAME);
  await tabTo(r, 'acc-form', (x) => /등록번호/.test(x.name), 10);
  await r.keyboard.type(REG);
  await tabTo(r, 'acc-form', nameIs('등록완료'), 40);
  await shot(r, '2-account-submit-focus');
  await r.keyboard.press('Enter');
  await r.getByText(new RegExp(`${NAME}(을|를) 등록했습니다`)).first().waitFor({ timeout: 10000 });
  ok(`[2] 고객사 «${NAME}» 키보드만으로 등록(토스트 확인)`);
  await r.waitForTimeout(500);
  const after = await focusInfo(r);
  log.push({ note: '등록 후 초점', ...after });
  check(after.tag !== 'body', `[2] 등록 완료 뒤 초점 = ${after.tag} "${after.name}" (body 면 초점 사라짐)`);

  // ---------- 3. 견적 작성 (영업 담당자 소유 영업기회)
  const opps = await (await r.request.get(`${BASE}/api/v1/opportunities?pageSize=50`)).json();
  let opp = null;
  for (const o of (opps.items ?? []).filter((x) => x.status === 'OPEN')) {
    const q = await (await r.request.get(`${BASE}/api/v1/quotations?pageSize=5&opportunityId=${o.id}`)).json();
    if ((q.items ?? []).length === 0) { opp = o; break; }
  }
  log.push({ note: `견적 없는 OPEN 영업기회 ${opp?.opportunityNumber ?? '없음'}` });
  const prods = await (await r.request.get(`${BASE}/api/v1/products?pageSize=50`)).json();
  const prod = (prods.items ?? []).find((p) => p.isActive && p.isSellable) ?? (prods.items ?? [])[0];
  if (!opp || !prod) throw new Error(`영업기회(${!!opp})·상품(${!!prod}) 없음`);
  await r.goto(`${BASE}/opportunities/${opp.id}`, { waitUntil: 'networkidle' });
  await tabTo(r, 'opp', nameIs('더보기'), 60);
  await r.keyboard.press('Enter');
  await r.waitForTimeout(300);
  let mf = await focusInfo(r);
  log.push({ note: '더보기 메뉴 열림 직후', ...mf });
  for (let i = 0; i < 8 && !mf.name.includes('견적 작성'); i++) {
    await r.keyboard.press('ArrowDown');
    mf = await focusInfo(r);
    log.push({ where: 'opp-menu', key: 'ArrowDown', ...mf });
  }
  check(mf.name.includes('견적 작성'), `[3] 더보기 메뉴: 화살표로 «＋ 견적 작성» 도달 (현재 ${mf.role} "${mf.name}")`);
  await r.keyboard.press('Enter');
  await r.getByRole('dialog').waitFor();
  await r.waitForTimeout(300);
  const qd = await focusInfo(r);
  check(qd.inDialog, `[3] 견적 작성 모달 → 초점 모달 안(${qd.tag} "${qd.name}")`);
  const qtrap = await dialogTrap(r, 'quote-create-dialog', 30);
  check(qtrap.escaped === 0 && qtrap.lost === 0, `[3] 견적 작성 모달 초점 가둠: 모달 밖 ${qtrap.escaped}회, body ${qtrap.lost}회`);
  f = await focusInfo(r);
  // 날짜 입력은 세그먼트(월/일/연)마다 Tab 이 멈춘다 — «닫기» 다음 Tab = 첫 세그먼트
  await tabTo(r, 'quote-create', (x) => x.name === '닫기' && x.inDialog, 20);
  await tab(r, 'quote-create');
  await r.keyboard.type('12312099');
  await tabTo(r, 'quote-create', (x) => x.tag === 'button' && x.name === '작성', 20);
  await r.keyboard.press('Enter');
  await r.waitForURL(/\/quotes\/[0-9a-f-]+$/, { timeout: 15000 });
  await r.waitForSelector('[data-slot="lines-edit"]');
  const qid = new URL(r.url()).pathname.split('/').pop();
  ok(`[3] 견적 작성 → 문서형 견적 화면 ${qid}`);
  const qf = await focusInfo(r);
  log.push({ note: '견적 화면 진입 직후', ...qf });
  await tabTo(r, 'quote', (x) => /품목 검색/.test(x.name) || x.role === 'combobox', 80);
  await r.keyboard.type(prod.code ?? prod.name);
  await r.waitForSelector('[role="option"]', { timeout: 10000 });
  await r.waitForFunction(() => !document.querySelector('[data-slot="searching"]'));
  await r.keyboard.press('Enter');
  await r.waitForFunction(() => !document.querySelector('[data-slot="calc-status"]') && !document.querySelector('.p-dl.c-stale'), null, { timeout: 15000 });
  ok(`[3] 품목 검색 콤보박스: 입력 → Enter 로 «${prod.code ?? prod.name}» 추가`);
  await shot(r, '3-quote-line-added');
  await tabTo(r, 'quote', nameIs('임시 저장'), 120);
  await r.keyboard.press('Enter');
  await r.getByText('견적을 저장했습니다.').first().waitFor({ timeout: 10000 });
  ok('[3] «임시 저장» Tab+Enter → 저장 토스트');
  await r.waitForFunction(() => document.querySelector('[data-slot="record-actions"] [data-action="submit"]:not([aria-disabled])'), null, { timeout: 10000 });
  const sf = await focusInfo(r);
  log.push({ note: '저장 후 초점', ...sf });
  check(sf.tag !== 'body', `[3] 저장 후 초점 = ${sf.tag} "${sf.name}" (body 면 초점 사라짐)`);
  await r.keyboard.press('Shift+Tab'); await r.keyboard.press('Tab');
  if (!(await focusInfo(r)).name.includes('승인 요청')) {
    for (let i = 0; i < 6; i++) { const g = await tab(r, 'quote', true); if (g.name.includes('승인 요청')) break; }
  }
  if (!(await focusInfo(r)).name.includes('승인 요청')) await tabTo(r, 'quote', nameIs('승인 요청'), 120);
  await r.keyboard.press('Enter');
  await r.getByRole('dialog').waitFor();
  await r.waitForTimeout(300);
  await shot(r, '3-submit-dialog');
  await tabTo(r, 'submit-dialog', (x) => x.tag === 'button' && x.name === '승인 요청', 20);
  await r.keyboard.press('Enter');
  await r.getByText('승인을 요청했습니다.').first().waitFor({ timeout: 10000 });
  ok('[3] «▶ 승인 요청» → 확인 모달 «승인 요청» Enter → 토스트');

  if (process.env.P5_STOP_AFTER_SUBMIT) throw new Error('STOP_AFTER_SUBMIT(데이터 준비용 실행)');
  // ---------- 4. 승인 (영업 관리자)
  const mc = await ctxFor();
  const m = await mc.newPage();
  await loginKb(m, 'sales-manager@example.invalid');
  await tabTo(m, 'nav', (x) => x.tag === 'button' && x.name === '견적', 60);
  await m.keyboard.press('Enter');
  await m.waitForTimeout(200);
  await tabTo(m, 'nav', (x) => x.tag === 'a' && /승인함/.test(x.name), 10).catch(async () => {
    bad('[4] 내비에서 «승인함» 링크를 Tab 으로 찾지 못함 → 주소로 이동');
    await m.goto(`${BASE}/quotes/approvals`, { waitUntil: 'networkidle' });
  });
  if (!/approvals/.test(m.url())) { await m.keyboard.press('Enter'); await m.waitForURL(/approvals/); }
  await m.waitForSelector(`tr[data-row-id="${qid}"]`, { timeout: 15000 });
  ok('[4] 관리자 키보드 로그인 → 승인함');
  await tabTo(m, 'approvals', (x) => x.tag === 'a' && false, 0).catch(() => {});
  // 승인함에서 해당 행 링크까지 Tab
  const rowText = (await m.locator(`tr[data-row-id="${qid}"] a`).first().textContent()).trim();
  await tabTo(m, 'approvals', (x) => x.tag === 'a' && x.name.includes(rowText), 120);
  await m.keyboard.press('Enter');
  await m.waitForURL(new RegExp(`/quotes/${qid}`));
  await m.waitForSelector('[data-slot="record-actions"]');
  await tabTo(m, 'approve', (x) => x.tag === 'button' && x.name === '승인', 120);
  await m.keyboard.press('Enter');
  await m.getByRole('dialog').waitFor();
  await m.waitForTimeout(300);
  const ad = await focusInfo(m);
  check(ad.inDialog, `[4] 승인 확인 모달 → 초점 모달 안(${ad.tag} "${ad.name}")`);
  await m.keyboard.press('Escape');
  await m.waitForTimeout(300);
  const ab = await focusInfo(m);
  check((await m.getByRole('dialog').count()) === 0 && ab.name === '승인', `[4] Esc 닫힘 + 초점 «승인» 복귀 (현재 ${ab.tag} "${ab.name}")`);
  if (ab.name !== '승인') await tabTo(m, 'approve', (x) => x.tag === 'button' && x.name === '승인', 120);
  await m.keyboard.press('Enter');
  await m.getByRole('dialog').waitFor();
  await tabTo(m, 'approve-dialog', (x) => x.tag === 'button' && x.name === '승인' && x.inDialog, 20);
  await m.keyboard.press('Enter');
  await m.getByText('견적을 승인했습니다.').first().waitFor({ timeout: 10000 });
  ok('[4] 승인 Tab+Enter → 확인 모달 승인 → 토스트 «견적을 승인했습니다.»');
  await shot(m, '4-approved');
  const fin = await focusInfo(m);
  check(fin.tag !== 'body', `[4] 승인 후 초점 = ${fin.tag} "${fin.name}"`);
} catch (e) {
  bad(`중단: ${String(e).split('\n')[0].slice(0, 300)}`);
}
// 초점 표시 집계
const focused = log.filter((l) => l.tag && l.tag !== 'body' && l.key);
const noInd = focused.filter((l) => !l.indicator);
const bodyLoss = log.filter((l) => l.key && l.tag === 'body');
const summary = { theme: THEME, tabs: focused.length, noIndicator: noInd.length, bodyLoss: bodyLoss.length, noIndicatorSamples: [...new Map(noInd.map((l) => [`${l.where}|${l.tag}|${l.name}`, l])).values()].slice(0, 25) };
writeFileSync(path.join(SHOTS, `keyboard-${THEME}.json`), JSON.stringify({ steps, summary, log }, null, 2));
console.log(JSON.stringify(summary, null, 1).slice(0, 3000));
await browser.close();
