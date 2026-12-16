/* global document, getComputedStyle, innerWidth, innerHeight */
// P5-03 공통 스타일(.p-app .p-body { position: relative }) 영향 재확인:
// c-sr 를 쓰는 화면 9곳 × 390·719·1440 × 라이트·다크 — 문서·본문 가로/세로 넘침, c-sr 요소가 보이지 않는지(1px·clip),
// c-sr 의 위치 기준(offsetParent)이 본문인지, 그리고 고정·절대 위치 요소(모달·드롭다운·콤보 목록·품목 검색 팝오버·스티키 이름 줄·토스트) 위치.
// frontend 폴더에서: node scripts/_p5f-csr.mjs <outDir>   (P5_PASS, P5_ADMIN_PASS)
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5623';
const OUT = process.argv[2];
const SHOTS = path.join(OUT, 'shots-csr');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(path.join(OUT, 'axe'), { recursive: true });
const browser = await chromium.launch();
const creds = { admin: ['admin@example.invalid', process.env.P5_ADMIN_PASS], mgr: ['sales-manager@example.invalid', process.env.P5_PASS], rep: ['sales-rep@example.invalid', process.env.P5_PASS] };
const states = {};
const ids = {};
for (const [k, [e, p]] of Object.entries(creds)) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(e);
  await page.getByLabel('비밀번호').fill(p);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  states[k] = await ctx.storageState();
  const get = async (u) => { const r = await page.request.get(`${BASE}/api/v1${u}`); return r.ok() ? r.json() : {}; };
  if (k === 'admin') ids.account = (await get('/accounts?pageSize=5')).items?.[0]?.id;
  if (k === 'rep') {
    ids.draft = (await get('/quotations?pageSize=50&status=DRAFT')).items?.[0]?.id;
    const qs = (await get('/quotations?pageSize=50')).items ?? [];
    ids.pending = qs.find((q) => q.status === 'PENDING_APPROVAL')?.id ?? qs.find((q) => q.status !== 'DRAFT')?.id;
    // 견적이 있는 영업기회(OpportunityQuotations 표)
    ids.opp = qs[0]?.opportunity?.id ?? qs[0]?.opportunityId;
  }
  await ctx.close();
}
console.log('ids', JSON.stringify(ids));

// 9곳: c-sr 사용 소스 파일 → 그것이 그려지는 대표 화면
const SCREENS = [
  { key: '1-codes', src: 'admin/CodesPage.tsx(편집 열 이름)', path: '/admin/codes', who: 'admin' },
  { key: '2-dashboard', src: 'dashboard/DashboardPage.tsx(표 caption 4)', path: '/dashboard', who: 'mgr' },
  { key: '3-account-detail', src: 'detail/actions.tsx(비활성 행위 사유)', path: `/accounts/${ids.account}`, who: 'admin', menu: '더보기' },
  { key: '4-contact-create-combobox', src: 'forms/Combobox.tsx(검색 결과 알림)', path: '/contacts', who: 'admin', combo: true },
  { key: '5-quotes-list', src: 'list/DataGrid.tsx(빠른 행위 열 이름)', path: '/quotes', who: 'mgr' },
  { key: '6-quote-draft', src: 'quotation/LineEditor.tsx(저장 사유·caption)', path: `/quotes/${ids.draft}`, who: 'rep', qpop: true },
  { key: '7-quote-readonly', src: 'quotation/LineTable.tsx(열 이름·caption)', path: `/quotes/${ids.pending}`, who: 'rep', sticky: true },
  { key: '8-opportunity-detail', src: 'quotation/OpportunityQuotations.tsx(caption)', path: `/opportunities/${ids.opp}`, who: 'rep', menu: '더보기' },
  { key: '9-accounts-announcer', src: 'ui/states.tsx(목록 알림 영역)', path: '/accounts', who: 'admin', modal: '＋ 신규 고객사' },
];

const measure = () => {
  const de = document.documentElement;
  const main = document.querySelector('main.p-body');
  const mr = main?.getBoundingClientRect();
  const srs = [...document.querySelectorAll('.c-sr')].map((e) => {
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    const op = e.offsetParent;
    return {
      w: Math.round(r.width), h: Math.round(r.height), clip: cs.clip, pos: cs.position,
      inMain: !!main && main.contains(e),
      parentIsMainOrInside: !!op && !!main && (op === main || main.contains(op)),
      top: Math.round(r.top), left: Math.round(r.left),
      text: e.textContent.trim().slice(0, 24),
    };
  });
  return {
    docSW: de.scrollWidth, docCW: de.clientWidth, docSH: de.scrollHeight, docCH: de.clientHeight,
    mainSW: main?.scrollWidth, mainCW: main?.clientWidth, mainPos: main ? getComputedStyle(main).position : null,
    mainRect: mr ? [Math.round(mr.left), Math.round(mr.top), Math.round(mr.right), Math.round(mr.bottom)] : null,
    srCount: srs.length,
    srVisible: srs.filter((s) => s.w > 1 || s.h > 1 || s.clip === 'auto').length,
    srInMainNotAnchored: srs.filter((s) => s.inMain && !s.parentIsMainOrInside).length,
    srSamples: srs.slice(0, 4),
    dataTheme: de.getAttribute('data-theme'),
  };
};
const rectOf = (sel) => (page) => page.evaluate((s) => {
  const e = document.querySelector(s);
  if (!e) return null;
  const r = e.getBoundingClientRect();
  return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), vw: innerWidth, vh: innerHeight, pos: getComputedStyle(e).position };
}, sel);
const inView = (r) => !!r && r.l >= -1 && r.t >= -1 && r.r <= r.vw + 1 && r.b <= r.vh + 1;

const rows = [];
for (const sc of SCREENS) {
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 719, 1440]) {
      const ctx = await browser.newContext({ viewport: { width, height: width === 1440 ? 900 : 844 }, colorScheme: theme, storageState: states[sc.who] });
      await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, theme);
      const page = await ctx.newPage();
      const rec = { screen: sc.key, src: sc.src, path: sc.path, theme, width, extra: {} };
      try {
        await page.goto(`${BASE}${sc.path}`, { waitUntil: 'networkidle', timeout: 30000 });
        await page.waitForTimeout(600);
        Object.assign(rec, await page.evaluate(measure));
        const base = `${sc.key}__${theme}__${width}`;
        await page.screenshot({ path: path.join(SHOTS, `${base}.png`) });
        // 본문을 끝까지 스크롤 — 문서는 움직이지 않아야 하고 셸(상단바)은 제자리
        rec.afterScroll = await page.evaluate(() => {
          const m = document.querySelector('main.p-body');
          m.scrollTop = m.scrollHeight;
          window.scrollTo(0, 99999);
          const tb = document.querySelector('.p-topbar, header');
          return { winY: Math.round(window.scrollY), mainTop: m.scrollTop, topbarTop: tb ? Math.round(tb.getBoundingClientRect().top) : null };
        });
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOTS, `${base}__scrolled-bottom.png`) });
        await page.evaluate(() => { document.querySelector('main.p-body').scrollTop = 0; });
        if (sc.sticky) {
          // 스티키 이름 줄: 본문을 400px 내려도 본문 위쪽에 붙어 있어야 한다
          rec.extra.sticky = await page.evaluate(() => {
            const m = document.querySelector('main.p-body'); const t = document.querySelector('.c-rh-title');
            if (!t) return null;
            m.scrollTop = 400;
            const tr = t.getBoundingClientRect(); const mr = m.getBoundingClientRect();
            return { titleTop: Math.round(tr.top), mainTop: Math.round(mr.top), stuck: Math.abs(tr.top - mr.top) <= 2 };
          });
          await page.waitForTimeout(150);
          await page.screenshot({ path: path.join(SHOTS, `${base}__sticky.png`) });
          await page.evaluate(() => { document.querySelector('main.p-body').scrollTop = 0; });
        }
        if (sc.menu) {
          const btn = page.getByRole('button', { name: sc.menu }).first();
          if (await btn.count()) {
            await btn.scrollIntoViewIfNeeded();
            await btn.click();
            await page.waitForTimeout(300);
            const b = await btn.boundingBox();
            const m = await rectOf('[role="menu"]')(page);
            rec.extra.menu = { menu: m, btn: b && { l: Math.round(b.x), t: Math.round(b.y), r: Math.round(b.x + b.width), b: Math.round(b.y + b.height) }, inView: inView(m), nearButton: !!(m && b) && Math.abs(m.t - (b.y + b.height)) < 40 || !!(m && b) && Math.abs(m.b - b.y) < 40 };
            await page.screenshot({ path: path.join(SHOTS, `${base}__menu.png`) });
            await page.keyboard.press('Escape');
          }
        }
        if (sc.modal) {
          await page.getByRole('button', { name: sc.modal }).first().click();
          await page.getByRole('dialog').waitFor();
          await page.waitForTimeout(300);
          const d = await rectOf('[role="dialog"]')(page);
          rec.extra.modal = { dialog: d, inView: inView(d), docSH: await page.evaluate(() => document.documentElement.scrollHeight), docCH: await page.evaluate(() => document.documentElement.clientHeight) };
          // 빈 값 제출 → 안내문(P5-07 확인용 화면도 겸함)
          await page.getByRole('dialog').getByRole('button', { name: '등록완료' }).click().catch(() => {});
          await page.waitForTimeout(300);
          rec.extra.modalHint = await page.evaluate(() => {
            const h = document.querySelector('[role="dialog"] .p-modal-f .c-f-hint');
            if (!h) return null;
            const r = h.getBoundingClientRect();
            const lh = parseFloat(getComputedStyle(h).lineHeight) || 18;
            return { text: h.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), lines: Math.round(r.height / lh) };
          });
          await page.screenshot({ path: path.join(SHOTS, `${base}__modal.png`) });
          await page.keyboard.press('Escape');
        }
        if (sc.combo) {
          await page.getByRole('button', { name: '＋ 신규 담당자' }).first().click();
          await page.getByRole('dialog').waitFor();
          const cb = page.getByRole('dialog').getByRole('combobox').first();
          await cb.click();
          await cb.pressSequentially('고객', { delay: 30 });
          await page.waitForTimeout(1200);
          const list = await rectOf('[role="dialog"] .c-combo-list, [role="listbox"]')(page);
          const box = await cb.boundingBox();
          rec.extra.combo = { list, inputBottom: box ? Math.round(box.y + box.height) : null, belowInput: !!(list && box) && Math.abs(list.t - (box.y + box.height)) < 12, inView: inView(list),
            status: await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] .c-sr[role="status"]')].map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)} "${e.textContent.trim().slice(0, 30)}"`; })) };
          await page.screenshot({ path: path.join(SHOTS, `${base}__combo.png`) });
        }
        if (sc.qpop && width === 1440) {
          const cb = page.getByRole('combobox', { name: '품목 검색' });
          if (await cb.count()) {
            await cb.click();
            await cb.pressSequentially('P', { delay: 30 });
            await page.waitForTimeout(1500);
            const pop = await rectOf('.c-qpop')(page);
            const box = await cb.boundingBox();
            rec.extra.qpop = { pop, inputBottom: box ? Math.round(box.y + box.height) : null, belowInput: !!(pop && box) && Math.abs(pop.t - (box.y + box.height)) < 12 };
            await page.screenshot({ path: path.join(SHOTS, `${base}__qpop.png`) });
          }
        }
        rec.ok = true;
      } catch (e) {
        rec.ok = false;
        rec.error = String(e).slice(0, 300);
      }
      const bad = rec.ok && (rec.docSW > rec.docCW + 1 || rec.docSH > rec.docCH + 1 || rec.mainSW > rec.mainCW + 1 || rec.srVisible > 0 || rec.srInMainNotAnchored > 0 || (rec.afterScroll && rec.afterScroll.winY !== 0));
      rec.bad = !!bad;
      rows.push(rec);
      console.log(`${rec.ok ? (bad ? 'FAIL' : 'ok  ') : 'ERR '} ${sc.key} ${theme} ${width} doc ${rec.docSW}/${rec.docCW} h${rec.docSH}/${rec.docCH} main ${rec.mainSW}/${rec.mainCW} pos=${rec.mainPos} sr=${rec.srCount} srVis=${rec.srVisible} srNotAnch=${rec.srInMainNotAnchored} winY=${rec.afterScroll?.winY} ${JSON.stringify(rec.extra)} ${rec.error ?? ''}`);
      await ctx.close();
    }
  }
}
writeFileSync(path.join(OUT, 'axe', 'csr-impact.json'), JSON.stringify({ ids, rows }, null, 2));
await browser.close();
