/* global document, getComputedStyle */
// P5-09 회색 칩: 이번 데이터에 회색 칩이 없어 본문 안에 <span class="p-chip gray">를 넣고 그려진 색·대비 + axe를 잰다(브라우저 안에서만, 코드 수정 아님)
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const OUT = process.argv[2];
const browser = await chromium.launch();
const out = [];
for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill('sales-manager@example.invalid');
  await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.goto(`${BASE}/quotes`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const r = await page.evaluate(() => {
    const host = document.querySelector('main.p-body h1') ?? document.querySelector('main.p-body');
    const s = document.createElement('span'); s.className = 'p-chip gray'; s.id = 'p5gray'; s.textContent = '철회됨';
    host.after(s);
    const c = getComputedStyle(s);
    return { color: c.color, bg: c.backgroundColor };
  });
  const ax = await new AxeBuilder({ page }).include('#p5gray').withRules(['color-contrast']).analyze();
  r.axe = ax.violations.map((v) => `${v.id}:${v.nodes[0]?.failureSummary?.replace(/\s+/g, ' ').slice(0, 160)}`);
  r.axePass = ax.passes.map((v) => v.id);
  r.theme = theme;
  out.push(r); console.log(JSON.stringify(r));
  await ctx.close();
}
writeFileSync(path.join(OUT, 'axe', 'last-gray-chip.json'), JSON.stringify(out, null, 2));
await browser.close();
