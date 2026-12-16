/* global document, getComputedStyle, innerWidth, innerHeight */
// P5 재확인 개별 항목: P5-06 본문 바로가기, P5-04 품목 빈 안내 색(품목 0건 작성중 견적), 토스트 위치(고객사 등록 → 토스트).
// frontend 폴더에서: node scripts/_p5f-misc.mjs <outDir>   (P5_PASS, P5_EMPTY_DRAFT=품목 0건 작성중 견적 id)
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const OUT = process.argv[2];
const SH = path.join(OUT, 'shots-misc');
mkdirSync(SH, { recursive: true });
const browser = await chromium.launch();
const res = [];
const tag = Date.now().toString(36).slice(-5);
async function open(theme, width, email) {
  const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle');
  return { ctx, page };
}
const act = (page) => page.evaluate(() => {
  const el = document.activeElement;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return { tag: el.tagName.toLowerCase(), id: el.id, cls: String(el.className).slice(0, 40), name: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], color: cs.color, bg: cs.backgroundColor, focusVisible: el.matches(':focus-visible'), outline: `${cs.outlineStyle} ${cs.outlineWidth}`, boxShadow: cs.boxShadow };
});

for (const theme of ['light', 'dark']) {
  for (const width of [1440, 390]) {
    // ---- P5-06 본문 바로가기
    {
      const { ctx, page } = await open(theme, width, 'sales-rep@example.invalid');
      const rec = { item: 'P5-06', theme, width };
      try {
        await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(400);
        await page.keyboard.press('Tab');
        rec.firstTab = await act(page);
        rec.firstTabInView = rec.firstTab.rect[0] >= 0 && rec.firstTab.rect[1] >= 0 && rec.firstTab.rect[3] <= (width === 390 ? 844 : 900);
        await page.screenshot({ path: path.join(SH, `p5-06-first-tab__${theme}__${width}.png`) });
        const ax = await new AxeBuilder({ page }).include('.c-skip').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
        rec.axeSkip = ax.violations.map((v) => `${v.id}:${v.impact}:${v.nodes.length} ${v.nodes[0]?.failureSummary?.replace(/\s+/g, ' ').slice(0, 160) ?? ''}`);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(200);
        rec.afterEnter = await act(page);
        rec.urlAfter = new URL(page.url()).pathname + new URL(page.url()).hash;
        await page.screenshot({ path: path.join(SH, `p5-06-after-enter__${theme}__${width}.png`) });
        // 다음 Tab 들 — 본문 첫 조작 요소까지 몇 번
        rec.nextTabs = [];
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press('Tab');
          const a = await act(page);
          const inMain = await page.evaluate(() => !!document.activeElement.closest('main'));
          rec.nextTabs.push(`${a.tag} "${a.name}" main=${inMain}`);
          if (a.name.includes('신규 고객사')) break;
        }
        rec.skipHiddenAfter = await page.evaluate(() => { const r = document.querySelector('.c-skip').getBoundingClientRect(); return r.bottom <= 0; });
        rec.ok = true;
      } catch (e) { rec.ok = false; rec.error = String(e).slice(0, 300); }
      res.push(rec); console.log(JSON.stringify(rec).slice(0, 1400));
      await ctx.close();
    }
    // ---- P5-04 품목 빈 안내
    if (process.env.P5_EMPTY_DRAFT) {
      const { ctx, page } = await open(theme, width, 'sales-rep@example.invalid');
      const rec = { item: 'P5-04', theme, width };
      try {
        await page.goto(`${BASE}/quotes/${process.env.P5_EMPTY_DRAFT}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(600);
        rec.placeholder = await page.evaluate(() => [...document.querySelectorAll('.p-placeholder-err')].map((e) => { const cs = getComputedStyle(e); const b = getComputedStyle(e, '::before'); return { text: e.textContent.trim(), color: cs.color, before: b.content, beforeColor: b.color }; }));
        rec.narrowNote = await page.evaluate(() => document.querySelector('[data-slot="narrow-note"]')?.textContent ?? null);
        const ax = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
        rec.axe = ax.violations.map((v) => `${v.id}:${v.impact}:${v.nodes.length} [${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}]`);
        rec.placeholderInAxe = ax.violations.some((v) => v.nodes.some((n) => n.target.join(' ').includes('placeholder-err')));
        await page.locator('.p-placeholder-err').first().scrollIntoViewIfNeeded().catch(() => {});
        await page.screenshot({ path: path.join(SH, `p5-04__${theme}__${width}.png`) });
        rec.ok = true;
      } catch (e) { rec.ok = false; rec.error = String(e).slice(0, 300); }
      res.push(rec); console.log(JSON.stringify(rec).slice(0, 1400));
      await ctx.close();
    }
    // ---- 토스트 위치(고객사 등록)
    {
      const { ctx, page } = await open(theme, width, 'sales-rep@example.invalid');
      const rec = { item: 'toast', theme, width };
      try {
        await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: '＋ 신규 고객사' }).first().click();
        const d = page.getByRole('dialog');
        await d.waitFor();
        await d.getByLabel('표시명').fill(`토스트확인${tag}${theme[0]}${width}`);
        await d.getByRole('button', { name: '등록완료' }).click();
        const t = page.locator('[data-state-region="toast"]').first();
        await page.waitForFunction(() => (document.querySelector('[data-state-region="toast"]')?.textContent ?? '').includes('등록했습니다'), null, { timeout: 10000 });
        await page.waitForTimeout(200);
        const b = await t.boundingBox();
        rec.toast = b && { l: Math.round(b.x), t: Math.round(b.y), r: Math.round(b.x + b.width), b: Math.round(b.y + b.height) };
        rec.vp = { w: width, h: width === 390 ? 844 : 900 };
        rec.inView = !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= width + 1 && b.y + b.height <= rec.vp.h + 1;
        rec.docSH = await page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.clientHeight]);
        await page.screenshot({ path: path.join(SH, `toast__${theme}__${width}.png`) });
        rec.ok = true;
      } catch (e) { rec.ok = false; rec.error = String(e).slice(0, 300); }
      res.push(rec); console.log(JSON.stringify(rec).slice(0, 800));
      await ctx.close();
    }
  }
}
writeFileSync(path.join(OUT, 'axe', 'misc.json'), JSON.stringify(res, null, 2));
await browser.close();
