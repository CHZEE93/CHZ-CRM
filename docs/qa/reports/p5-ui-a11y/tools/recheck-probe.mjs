/* global document, getComputedStyle */
// P5-01 재확인 경계 관찰: 경계 견적 품목 표 첫 행(큰 금액·긴 품목명)의 잘림·title, 합계 상자 금액 넘침
// frontend 폴더에서: node scripts/_p5r-probe.mjs <prep-edge.json> <outDir>   (P5_PASS)
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const [edgeF, OUT] = process.argv.slice(2);
const edge = JSON.parse(readFileSync(edgeF, 'utf8')).edge;
const browser = await chromium.launch();
const res = [];
for (const [name, { id }] of Object.entries(edge)) {
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 719, 1099, 1440]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
      await ctx.addInitScript((th) => { try { localStorage.setItem('chz-crm-theme', th); } catch { /* */ } }, theme);
      const page = await ctx.newPage();
      await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
      await page.getByLabel('이메일').fill('sales-rep@example.invalid');
      await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
      await page.getByRole('button', { name: '로그인' }).click();
      await page.waitForURL((u) => !u.pathname.startsWith('/login'));
      await page.goto(`${BASE}/quotes/${id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.c-itemswrap');
      await page.waitForTimeout(400);
      const o = await page.evaluate(() => {
        const w = document.querySelector('.c-itemswrap');
        const row = w.querySelector('tbody tr');
        const cells = [...row.querySelectorAll('td')].map((td) => {
          const inp = td.querySelector('input');
          const el = inp ?? td.querySelector('*:not(:has(*))') ?? td;
          const val = inp ? inp.value : td.textContent.trim();
          return { text: val.slice(0, 60), sw: el.scrollWidth, cw: el.clientWidth, clipped: el.scrollWidth > el.clientWidth + 1, title: el.getAttribute('title') ?? td.getAttribute('title') ?? td.querySelector('[title]')?.getAttribute('title') ?? null };
        });
        // 합계 상자 금액 넘침(글자 폭 > 칸 폭)
        const totals = [...document.querySelectorAll('[data-slot="quotation-document"] .c-total-wrap *, [data-slot="quotation-document"] [class*="total"] *')]
          .filter((e) => !e.children.length && /\d/.test(e.textContent))
          .map((e) => ({ text: e.textContent.trim(), sw: e.scrollWidth, cw: e.clientWidth, right: Math.round(e.getBoundingClientRect().right), cardRight: Math.round(e.closest('.p-card')?.getBoundingClientRect().right ?? 0) }));
        const head = [...document.querySelectorAll('[data-record="quotation"] a, [data-record="quotation"] dd, [data-record="quotation"] .p-kv *')]
          .filter((e) => !e.children.length && e.textContent.trim()).map((e) => ({ text: e.textContent.trim().slice(0, 30), clipped: e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' }));
        const m = document.querySelector('main.p-body');
        return { cells, totals: totals.slice(0, 10), headClipped: head.filter((h) => h.clipped), main: [m.scrollWidth, m.clientWidth] };
      });
      // 표를 첫 행이 보이게 두고 오른쪽 끝까지 스크롤
      await page.evaluate(() => { const w = document.querySelector('.c-itemswrap'); w.scrollIntoView({ block: 'start' }); document.querySelector('main.p-body').scrollTop -= 60; w.scrollLeft = w.scrollWidth; });
      await page.waitForTimeout(150);
      const shot = `probe-${name}__${theme}__${width}__first-row-right.png`;
      await page.screenshot({ path: path.join(OUT, 'shots-recheck', shot) });
      // 합계 상자
      await page.evaluate(() => { const t = [...document.querySelectorAll('[data-slot="quotation-document"] .p-card')].find((c) => /합계|세포함|총/.test(c.textContent)); (document.querySelector('.c-total-wrap') ?? t)?.scrollIntoView({ block: 'center' }); });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(OUT, 'shots-recheck', `probe-${name}__${theme}__${width}__totals.png`) });
      res.push({ name, theme, width, ...o, shot });
      console.log(name, theme, width, JSON.stringify(o).slice(0, 900));
      await ctx.close();
    }
  }
}
writeFileSync(path.join(OUT, 'axe', 'recheck-p5-01-edge-probe.json'), JSON.stringify(res, null, 2));
await browser.close();
