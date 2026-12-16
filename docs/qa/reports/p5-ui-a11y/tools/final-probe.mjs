/* global document, getComputedStyle */
// P5-03 영향 관찰: 본문 position relative(현재) vs static(수정 전 동작 흉내 — 브라우저 안에서만 style 덮어씀, 코드 수정 아님)
// 대상: 대시보드 390(본문 가로 429/390 원인), 견적 읽기 화면 스티키 이름 줄, 모달 상자 위치
// frontend 폴더에서: node scripts/_p5f-probe.mjs <outDir> <pendingQuoteId>   (P5_PASS)
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const [OUT, QID] = process.argv.slice(2);
const browser = await chromium.launch();
const res = [];
async function open(width, email, theme = 'light') {
  const ctx = await browser.newContext({ viewport: { width, height: width === 1440 ? 900 : 844 }, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { ctx, page };
}
const dash = () => {
  const m = document.querySelector('main.p-body'); const de = document.documentElement;
  const lim = m.getBoundingClientRect().right + 1;
  const off = [];
  for (const el of m.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.right <= lim) continue;
    let clipped = false;
    for (let p = el.parentElement; p && p !== m; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') { clipped = true; break; } }
    if (!clipped && off.length < 6) off.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 2).join('.')} "${el.textContent.trim().slice(0, 20)}" r=${Math.round(r.right)} pos=${getComputedStyle(el).position}`);
  }
  return { pos: getComputedStyle(m).position, mainSW: m.scrollWidth, mainCW: m.clientWidth, mainSH: m.scrollHeight, docSW: de.scrollWidth, docSH: de.scrollHeight, docCH: de.clientHeight, off };
};
for (const w of [390, 719]) {
  const { ctx, page } = await open(w, 'sales-manager@example.invalid');
  await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  const now = await page.evaluate(dash);
  await page.evaluate(() => { document.querySelector('main.p-body').style.position = 'static'; });
  await page.waitForTimeout(100);
  const stat = await page.evaluate(dash);
  res.push({ what: 'dashboard', w, relative: now, staticSim: stat });
  console.log('dashboard', w, JSON.stringify({ now, stat }));
  await page.evaluate(() => { document.querySelector('main.p-body').style.position = ''; });
  await page.screenshot({ path: path.join(OUT, 'shots-csr', `probe-dashboard-${w}-right.png`) });
  await ctx.close();
}
const sticky = () => {
  const m = document.querySelector('main.p-body'); const t = document.querySelector('.c-rh-title');
  if (!t) return { none: true };
  const out = {};
  for (const y of [0, 150, 400]) {
    m.scrollTop = y;
    const tr = t.getBoundingClientRect(); const mr = m.getBoundingClientRect(); const pr = t.parentElement.getBoundingClientRect();
    out[y] = { scrollTop: m.scrollTop, titleTop: Math.round(tr.top), mainTop: Math.round(mr.top), parentBottom: Math.round(pr.bottom), parent: `${t.parentElement.tagName.toLowerCase()}.${String(t.parentElement.className).split(' ')[0]}` };
  }
  m.scrollTop = 0;
  return { pos: getComputedStyle(m).position, maxScroll: m.scrollHeight - m.clientHeight, ...out };
};
for (const w of [390, 1440]) {
  const { ctx, page } = await open(w, 'sales-rep@example.invalid');
  await page.goto(`${BASE}/quotes/${QID}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const now = await page.evaluate(sticky);
  await page.evaluate(() => { document.querySelector('main.p-body').style.position = 'static'; });
  const stat = await page.evaluate(sticky);
  res.push({ what: 'sticky', w, relative: now, staticSim: stat });
  console.log('sticky', w, JSON.stringify({ now, stat }));
  await page.evaluate(() => { document.querySelector('main.p-body').style.position = ''; const m = document.querySelector('main.p-body'); m.scrollTop = 150; });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, 'shots-csr', `probe-sticky-${w}-scroll150.png`) });
  await ctx.close();
}
writeFileSync(path.join(OUT, 'axe', 'csr-probe.json'), JSON.stringify(res, null, 2));
await browser.close();
