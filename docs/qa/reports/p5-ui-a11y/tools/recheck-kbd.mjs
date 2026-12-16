/* global document */
// P5-01 재확인 부수 관찰: 좁은 폭 품목 표 스크롤 영역(.c-itemswrap)에 키보드로 닿고 가로 스크롤할 수 있는가 + axe 해당 규칙
// frontend 폴더에서: node scripts/_p5r-kbd.mjs <prep.json> <outDir>   (P5_PASS)
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const [prepF, OUT] = process.argv.slice(2);
const prep = JSON.parse(readFileSync(prepF, 'utf8')).statuses;
const browser = await chromium.launch();
const out = [];
for (const [st, { id }] of Object.entries(prep)) {
  for (const width of [390, 719]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.getByLabel('이메일').fill('sales-rep@example.invalid');
    await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
    await page.getByRole('button', { name: '로그인' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    await page.goto(`${BASE}/quotes/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.c-itemswrap');
    await page.waitForTimeout(300);
    const info = await page.evaluate(() => {
      const w = document.querySelector('.c-itemswrap');
      return { tabindex: w.getAttribute('tabindex'), role: w.getAttribute('role'), label: w.getAttribute('aria-label'), focusables: w.querySelectorAll('a,button,input,select,textarea,[tabindex]').length, sw: w.scrollWidth, cw: w.clientWidth };
    });
    // Tab 120회 안에 표 영역(또는 그 안)에 초점이 가는가
    let reached = null;
    for (let i = 0; i < 120; i++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => { const w = document.querySelector('.c-itemswrap'); const a = document.activeElement; return { inWrap: !!(w && (a === w || w.contains(a))), tag: a?.tagName }; });
      if (r.inWrap) { reached = i + 1; break; }
    }
    let scrolled = null;
    if (reached) {
      for (let k = 0; k < 20; k++) await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(800);
      scrolled = await page.evaluate(() => document.querySelector('.c-itemswrap').scrollLeft);
    }
    const axe = await new AxeBuilder({ page }).withRules(['scrollable-region-focusable']).analyze();
    const rec = { status: st, width, ...info, tabReached: reached, scrollLeftAfterArrows: scrolled, axe: axe.violations.map((v) => `${v.id}:${v.impact}:${v.nodes.length}`) };
    out.push(rec);
    console.log(JSON.stringify(rec));
    await ctx.close();
  }
}
writeFileSync(path.join(OUT, 'axe', 'recheck-p5-01-table-keyboard.json'), JSON.stringify(out, null, 2));
await browser.close();
