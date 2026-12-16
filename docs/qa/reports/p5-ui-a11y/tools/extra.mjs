// QA-P5 추가 상태: 영업기회 Kanban, 고객사 등록 모달, 견적 작성 모달 — 라이트·다크 × 1440·390, 넘침 측정(스크롤 컨테이너 포함) + axe.
// frontend 폴더에서: node scripts/_p5-extra.mjs  (P5_OUT, P5_PASS, P5_OPP=견적 없는 OPEN 영업기회 id 선택)
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const OUT = process.env.P5_OUT;
const BASE = process.env.P5_BASE ?? 'http://127.0.0.1:5623';
const browser = await chromium.launch();
const res = [];
async function login(ctx, email) {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await p.getByLabel('이메일').fill(email);
  await p.getByLabel('비밀번호').fill(process.env.P5_PASS);
  await p.getByRole('button', { name: '로그인' }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}
const measure = (page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const scrollers = [...document.querySelectorAll('body *')].filter((e) => { const cs = getComputedStyle(e); return /(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 1; })
    .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 2).join('.')} ${e.scrollWidth}/${e.clientWidth}`);
  const dlg = document.querySelector('[role=dialog]');
  const dr = dlg?.getBoundingClientRect();
  return { docOverflow: document.documentElement.scrollWidth > vw, scrollers: scrollers.slice(0, 6), dialog: dr ? { left: Math.round(dr.left), right: Math.round(dr.right), top: Math.round(dr.top), bottom: Math.round(dr.bottom), vw, vh: innerHeight, sw: dlg.scrollWidth, cw: dlg.clientWidth } : null };
});
for (const theme of ['light', 'dark']) for (const w of [1440, 390]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, theme);
  const page = await login(ctx, 'sales-rep@example.invalid');
  const run = async (name, fn) => {
    const rec = { name, theme, w };
    try {
      await fn();
      await page.waitForTimeout(500);
      Object.assign(rec, await measure(page));
      const shot = `extra-${name}__${theme}__${w}.png`;
      await page.screenshot({ path: path.join(OUT, 'shots', shot) });
      rec.shot = `shots/${shot}`;
      const ax = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
      rec.axe = ax.violations.map((v) => ({ id: v.id, impact: v.impact, count: v.nodes.length, ex: v.nodes.slice(0, 2).map((n) => `${n.target.join(' ')} :: ${(n.failureSummary ?? '').replace(/\n/g, ' ').slice(0, 200)}`) }));
      rec.ok = true;
    } catch (e) { rec.ok = false; rec.error = String(e).slice(0, 200); }
    res.push(rec);
    console.log(rec.ok ? 'OK ' : 'ERR', name, theme, w, JSON.stringify({ doc: rec.docOverflow, sc: rec.scrollers, dlg: rec.dialog, axe: rec.axe?.map((a) => `${a.id}:${a.count}`) }), rec.error ?? '');
  };
  await run('opportunity-kanban', async () => {
    await page.goto(`${BASE}/opportunities`, { waitUntil: 'networkidle' });
    await page.getByRole('link', { name: 'Kanban', exact: true }).click();
    await page.waitForSelector('.c-board');
    await page.waitForLoadState('networkidle');
  });
  await run('account-create-modal', async () => {
    await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '＋ 신규 고객사' }).click();
    await page.getByRole('dialog').waitFor();
  });
  await run('account-create-modal-errors', async () => {
    const d = page.getByRole('dialog');
    await d.getByRole('button', { name: '등록완료' }).click({ trial: false }).catch(() => {});
    await page.waitForTimeout(300);
  });
  await page.keyboard.press('Escape');
  if (process.env.P5_QUOTE_MODAL) await run('quote-create-modal', async () => {
    const opps = await (await page.request.get(`${BASE}/api/v1/opportunities?pageSize=50&status=OPEN`)).json();
    let opp = null;
    for (const o of opps.items ?? []) {
      const q = await (await page.request.get(`${BASE}/api/v1/quotations?pageSize=5&opportunityId=${o.id}`)).json();
      if ((q.items ?? []).length === 0) { opp = o; break; }
    }
    if (!opp) throw new Error('견적 없는 OPEN 영업기회 없음');
    await page.goto(`${BASE}/opportunities/${opp.id}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '더보기' }).click();
    await page.getByRole('menuitem', { name: '＋ 견적 작성' }).click();
    await page.getByRole('dialog').waitFor();
  });
  await ctx.close();
}
writeFileSync(path.join(OUT, 'axe', 'extra.json'), JSON.stringify(res, null, 2));
await browser.close();
