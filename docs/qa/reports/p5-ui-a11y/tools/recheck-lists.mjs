/* global document */
// P5-01 재확인 회귀: 견적 목록·승인함의 본문(main.p-body)·문서 넘침, 390·719·1440 × 라이트·다크
// frontend 폴더에서: node scripts/_p5r-lists.mjs <outDir>   (P5_PASS)
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const OUT = process.argv[2];
const browser = await chromium.launch();
const lctx = await browser.newContext();
const lp = await lctx.newPage();
await lp.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await lp.getByLabel('이메일').fill('sales-manager@example.invalid');
await lp.getByLabel('비밀번호').fill(process.env.P5_PASS);
await lp.getByRole('button', { name: '로그인' }).click();
await lp.waitForURL((u) => !u.pathname.startsWith('/login'));
const state = await lctx.storageState();
await lctx.close();
const out = [];
for (const p of ['/quotes', '/quotes/approvals']) {
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 719, 1440]) {
      const ctx = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: theme, storageState: state });
      await ctx.addInitScript((th) => { try { localStorage.setItem('chz-crm-theme', th); } catch { /* */ } }, theme);
      const page = await ctx.newPage();
      await page.goto(`${BASE}${p}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      const m = await page.evaluate(() => {
        const de = document.documentElement; const b = document.querySelector('main.p-body');
        return { mainSW: b?.scrollWidth, mainCW: b?.clientWidth, docSW: de.scrollWidth, docCW: de.clientWidth, docSH: de.scrollHeight, docCH: de.clientHeight, rows: document.querySelectorAll('tbody tr').length, dataTheme: de.getAttribute('data-theme') };
      });
      const bad = m.mainSW > m.mainCW + 1 || m.docSW > m.docCW + 1 || m.docSH > m.docCH + 1;
      out.push({ path: p, theme, width, ...m, bad });
      console.log(bad ? 'FAIL' : 'ok  ', p, theme, width, JSON.stringify(m));
      await ctx.close();
    }
  }
}
writeFileSync(path.join(OUT, 'axe', 'recheck-p5-01-lists.json'), JSON.stringify(out, null, 2));
await browser.close();
