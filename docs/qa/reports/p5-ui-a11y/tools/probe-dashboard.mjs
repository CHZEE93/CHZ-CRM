// 대시보드 390px 문서 세로 넘침 원인 확인(1회성 관찰 스크립트). frontend 폴더에서 실행.
import { chromium } from '@playwright/test';
import path from 'node:path';
const OUT = process.env.P5_OUT;
const BASE = process.env.P5_BASE ?? 'http://127.0.0.1:5623';
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.getByLabel('이메일').fill('sales-manager@example.invalid');
await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
await page.getByRole('button', { name: '로그인' }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
for (const w of [390, 1440]) {
  await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
  await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  const info = await page.evaluate(() => {
    const de = document.documentElement;
    const tall = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.bottom > innerHeight + 1 && r.height > 0) {
        let p = el.parentElement, clipped = false;
        while (p && p !== document.body) { const cs = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(cs.overflowY) && p.getBoundingClientRect().bottom <= innerHeight + 1) { clipped = true; break; } p = p.parentElement; }
        if (!clipped) tall.push(`${el.tagName.toLowerCase()}.${(el.className?.baseVal ?? el.className ?? '').toString().split(' ').slice(0, 2).join('.')} top=${Math.round(r.top)} bottom=${Math.round(r.bottom)} pos=${getComputedStyle(el).position}`);
      }
    }
    return { scrollH: de.scrollHeight, clientH: de.clientHeight, bodyH: document.body.scrollHeight, tall: tall.slice(0, 12) };
  });
  console.log(w, JSON.stringify(info, null, 1));
  if (w === 390) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, 'shots', 'dashboard__light__390__doc-scrolled-bottom.png') });
  }
}
await browser.close();
