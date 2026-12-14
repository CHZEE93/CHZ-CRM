/* global document, getComputedStyle */
// P5-01 재확인: 견적 문서 /quotes/:id 를 상태 9종 + 경계 2건 × 390·719·1099·1440 × 라이트·다크로 열고 넘침을 잰다.
// frontend 폴더에서: node scripts/_p5r-measure.mjs <prep.json> <prep-edge.json> <outDir>   (P5_PASS)
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5623';
const [prepF, edgeF, OUT] = process.argv.slice(2);
const SHOTS = path.join(OUT, 'shots-recheck');
mkdirSync(SHOTS, { recursive: true });
const prep = JSON.parse(readFileSync(prepF, 'utf8'));
const edge = JSON.parse(readFileSync(edgeF, 'utf8'));
const targets = [
  ...Object.entries(prep.statuses).map(([k, v]) => ({ name: k, id: v.id })),
  ...Object.entries(edge.edge).map(([k, v]) => ({ name: k, id: v.id })),
];
const WIDTHS = [390, 719, 1099, 1440];
const THEMES = ['light', 'dark'];

const browser = await chromium.launch();
const lctx = await browser.newContext();
const lp = await lctx.newPage();
await lp.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await lp.getByLabel('이메일').fill('sales-rep@example.invalid');
await lp.getByLabel('비밀번호').fill(process.env.P5_PASS);
await lp.getByRole('button', { name: '로그인' }).click();
await lp.waitForURL((u) => !u.pathname.startsWith('/login'));
const state = await lctx.storageState();
const apiStatus = {};
for (const t of targets) {
  const r = await lp.request.get(`${BASE}/api/v1/quotations/${t.id}`);
  const j = await r.json();
  apiStatus[t.name] = { http: r.status(), status: j.status ?? null, lines: j.revision?.lines?.length ?? j.lines?.length ?? null };
}
await lctx.close();

function measure() {
  const de = document.documentElement;
  const main = document.querySelector('main.p-body');
  const o = {
    docSW: de.scrollWidth, docCW: de.clientWidth, docSH: de.scrollHeight, docCH: de.clientHeight,
    mainSW: main?.scrollWidth, mainCW: main?.clientWidth,
    dataTheme: de.getAttribute('data-theme'),
    chip: document.querySelector('[data-record="quotation"] [data-chip="status"]')?.textContent ?? null,
    narrowNote: document.querySelector('[data-slot="narrow-note"]')?.textContent ?? null,
    readonlyReason: document.querySelector('[data-slot="readonly-reason"]')?.textContent?.trim() ?? null,
    editorInputs: document.querySelectorAll('.c-itemswrap input, .c-itemswrap select, .c-itemswrap textarea').length,
    tables: [], offenders: [], clipped: [],
  };
  for (const w of document.querySelectorAll('.c-itemswrap')) {
    o.tables.push({ sw: w.scrollWidth, cw: w.clientWidth, ox: getComputedStyle(w).overflowX, right: Math.round(w.getBoundingClientRect().right) });
  }
  if (main) {
    const limit = main.getBoundingClientRect().right + 1;
    const clips = (el) => {
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true;
      }
      return false;
    };
    for (const el of main.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      const label = `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}`;
      if (r.right > limit && !clips(el) && o.offenders.length < 6) o.offenders.push(`${label} right=${Math.round(r.right)}`);
      // 글자 잘림: 자식이 글자뿐이고 overflow hidden/ellipsis로 잘린 요소(표 스크롤 영역은 제외)
      const cs = getComputedStyle(el);
      if (el.closest('.c-itemswrap')) continue;
      if ((cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis') && el.scrollWidth > el.clientWidth + 1 && el.textContent.trim() && o.clipped.length < 8) {
        o.clipped.push(`${label} "${el.textContent.trim().slice(0, 40)}" ${el.scrollWidth}/${el.clientWidth}${el.title ? ' title' : ''}`);
      }
    }
  }
  return o;
}

const rows = [];
let n = 0;
for (const t of targets) {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width, height: width <= 719 ? 844 : 900 }, colorScheme: theme, storageState: state });
      await ctx.addInitScript((th) => { try { localStorage.setItem('chz-crm-theme', th); } catch { /* */ } }, theme);
      const page = await ctx.newPage();
      const errs = [];
      page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
      const rec = { quote: t.name, theme, width };
      try {
        await page.goto(`${BASE}/quotes/${t.id}`, { waitUntil: 'networkidle', timeout: 30000 });
        await page.waitForSelector('[data-slot="quotation-document"]', { timeout: 15000 });
        await page.waitForTimeout(400);
        Object.assign(rec, await page.evaluate(measure));
        const shot = `${t.name}__${theme}__${width}.png`;
        await page.screenshot({ path: path.join(SHOTS, shot), fullPage: false });
        rec.shot = `shots-recheck/${shot}`;
        // 표를 끝까지 가로 스크롤한 모습(좁은 폭) — 본문은 그대로여야 한다
        if (width <= 719) {
          const moved = await page.evaluate(() => {
            const w = document.querySelector('.c-itemswrap');
            const m = document.querySelector('main.p-body');
            if (!w) return null;
            w.scrollIntoView({ block: 'center' });
            w.scrollLeft = w.scrollWidth;
            return { tableLeft: w.scrollLeft, mainLeft: m.scrollLeft };
          });
          rec.tableScrolled = moved;
          await page.waitForTimeout(150);
          await page.screenshot({ path: path.join(SHOTS, `${t.name}__${theme}__${width}__table-scrolled.png`) });
        }
        // 두 번째 탭(개정·상태 이력)도 본문 넘침만 잰다
        const tab = page.getByRole('tab', { name: '개정·상태 이력' });
        if (await tab.count()) {
          await tab.click();
          await page.waitForTimeout(400);
          rec.historyTab = await page.evaluate(() => {
            const de = document.documentElement; const m = document.querySelector('main.p-body');
            return { docSW: de.scrollWidth, docCW: de.clientWidth, mainSW: m?.scrollWidth, mainCW: m?.clientWidth };
          });
        }
        rec.consoleErr = errs.slice(0, 3);
        const histBad = rec.historyTab ? rec.historyTab.mainSW > rec.historyTab.mainCW + 1 || rec.historyTab.docSW > rec.historyTab.docCW + 1 : false;
        rec.bodyOverflow = rec.mainSW > rec.mainCW + 1 || rec.docSW > rec.docCW + 1;
        rec.vOverflowDoc = rec.docSH > rec.docCH + 1;
        rec.historyOverflow = histBad;
        rec.ok = true;
      } catch (e) {
        rec.ok = false;
        rec.error = String(e).slice(0, 300);
      }
      rows.push(rec);
      n++;
      console.log(`${rec.ok ? (rec.bodyOverflow || rec.historyOverflow || rec.offenders?.length ? 'FAIL' : 'ok  ') : 'ERR '} ${t.name} ${theme} ${width} main ${rec.mainSW}/${rec.mainCW} doc ${rec.docSW}/${rec.docCW} h${rec.docSH}/${rec.docCH} chip=${rec.chip} note=${rec.narrowNote ? 'Y' : '-'} lock=${rec.readonlyReason ? 'Y' : '-'} inputs=${rec.editorInputs} tbl=${JSON.stringify(rec.tables)} off=${rec.offenders?.length} clip=${rec.clipped?.length} ${rec.error ?? ''}`);
      await ctx.close();
    }
  }
}
writeFileSync(path.join(OUT, 'axe', 'recheck-p5-01.json'), JSON.stringify({ base: BASE, apiStatus, targets, rows }, null, 2));
console.log('apiStatus', JSON.stringify(apiStatus));
console.log(`DONE ${n}`);
await browser.close();
