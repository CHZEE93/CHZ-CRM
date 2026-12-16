/* global document, getComputedStyle */
// P5-10 재현: 견적 작성 모달 «유효 기한»(input type=date) 안의 Tab 정지마다 초점 표시를 기록하고 날짜 칸을 잘라 찍는다.
// 원래 관찰과 같은 경로: 영업 담당자 → 영업기회 상세(주소) → Tab으로 «더보기» → Enter → 화살표로 «＋ 견적 작성» → Enter → Tab/Shift+Tab.
// frontend 폴더에서: P5_THEME=light|dark node scripts/_p5f-p10.mjs <outDir>   (P5_PASS)
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const OUT = process.argv[2];
const THEME = process.env.P5_THEME ?? 'light';
const SH = path.join(OUT, 'p5-10');
mkdirSync(SH, { recursive: true });
const browser = await chromium.launch();
const version = browser.version();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: THEME });
await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, THEME);
const page = await ctx.newPage();
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.getByLabel('이메일').fill('sales-rep@example.invalid');
await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
await page.getByRole('button', { name: '로그인' }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
const opps = await (await page.request.get(`${BASE}/api/v1/opportunities?pageSize=50`)).json();
let opp = null;
for (const o of (opps.items ?? []).filter((x) => x.status === 'OPEN')) {
  const q = await (await page.request.get(`${BASE}/api/v1/quotations?pageSize=5&opportunityId=${o.id}`)).json();
  if ((q.items ?? []).length === 0) { opp = o; break; }
}
if (!opp) throw new Error('견적 없는 OPEN 영업기회 없음');
await page.goto(`${BASE}/opportunities/${opp.id}`, { waitUntil: 'networkidle' });
const info = () => page.evaluate(() => {
  const el = document.activeElement;
  const cs = getComputedStyle(el);
  const name = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  return { tag: el.tagName.toLowerCase(), type: el.getAttribute('type'), name, focusVisible: el.matches(':focus-visible'), outline: `${cs.outlineStyle} ${cs.outlineWidth}`, boxShadow: cs.boxShadow, inDialog: !!el.closest('[role=dialog]') };
});
for (let i = 0; i < 60; i++) { await page.keyboard.press('Tab'); if ((await info()).name.includes('더보기')) break; }
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
for (let i = 0; i < 8 && !(await info()).name.includes('견적 작성'); i++) await page.keyboard.press('ArrowDown');
await page.keyboard.press('Enter');
await page.getByRole('dialog').waitFor();
await page.waitForTimeout(300);
const seq = [];
const date = page.getByRole('dialog').locator('input[type="date"]');
const clip = async (n) => {
  const b = await date.boundingBox();
  if (b) await page.screenshot({ path: path.join(SH, `${THEME}__${String(n).padStart(2, '0')}.png`), clip: { x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 } });
};
seq.push({ step: 0, key: '(모달 열림)', ...(await info()) });
// 원래 dialogTrap 과 같은 키 순서: Tab 4번 + Shift+Tab 1번 반복
for (let i = 0; i < 20; i++) {
  const key = i % 5 === 4 ? 'Shift+Tab' : 'Tab';
  await page.keyboard.press(key);
  await page.waitForTimeout(120);
  const f = await info();
  const rec = { step: i + 1, key, ...f };
  if (f.type === 'date') { await clip(i + 1); rec.shot = `p5-10/${THEME}__${String(i + 1).padStart(2, '0')}.png`; }
  seq.push(rec);
}
await page.screenshot({ path: path.join(SH, `${THEME}__dialog.png`) });
// 날짜 칸만 따로: 앞 요소(«닫기»)에서 Tab으로 한 칸씩 들어가며 정지 횟수를 센다
const seq2 = [];
await page.getByRole('dialog').getByRole('button', { name: '닫기' }).focus();
for (let i = 0; i < 6; i++) {
  await page.keyboard.press('Tab');
  await page.waitForTimeout(120);
  const f = await info();
  const rec = { step: i + 1, ...f };
  if (f.type === 'date') { await clip(100 + i + 1); rec.shot = `p5-10/${THEME}__${100 + i + 1}.png`; }
  seq2.push(rec);
  if (f.type !== 'date' && i > 0) break;
}
writeFileSync(path.join(SH, `p5-10-${THEME}.json`), JSON.stringify({ chromium: version, theme: THEME, viewport: '1440x900', opp: opp.id, seq, seq2 }, null, 2));
console.log('chromium', version);
for (const s of [...seq, { step: '--' }, ...seq2]) console.log(JSON.stringify(s));
await browser.close();
