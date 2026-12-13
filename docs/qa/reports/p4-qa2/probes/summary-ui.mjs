// 범위 1 화면 — 다른 영업 담당자(rep2)가 rep1 소유 고객·담당자·기회를 화면으로 열 때 노출 값·행위 버튼. 대조: 영업 관리자.
// 실행: HEAD frontend 사본의 scripts/ 에 복사해 node로 실행(vite·Playwright를 그 사본의 node_modules에서 쓴다).
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EV = process.env.QA2_EV;
mkdirSync(EV, { recursive: true });
process.env.CRM_DEV_API = process.env.QA2_API ?? 'http://127.0.0.1:18727';
const sec = Object.fromEntries(readFileSync(process.env.QA2_SECRETS, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split('=')));
const sum = JSON.parse(readFileSync(process.env.QA2_SUM, 'utf8'));
const PORT = 17728;
const out = [];
const rec = (id, desc, ok, detail) => { out.push({ id, desc, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${ok ? '' : '  → ' + JSON.stringify(detail).slice(0, 300)}`); };

const server = await createServer({ root: FRONTEND_DIR, server: { port: PORT, strictPort: true }, logLevel: 'error' });
await server.listen();
const base = `http://localhost:${PORT}`;
const browser = await chromium.launch();
async function session(email) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const net = [];
  page.on('response', (r) => { if (r.url().includes('/api/v1/')) net.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(sec.DEV_PW);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  return { ctx, page, net };
}
const buttons = (page) => page.locator('main button:visible, main a[role=button]:visible').allInnerTexts();
try {
  const r2 = await session('qa2-rep2@example.invalid');
  const p = r2.page;
  // 고객 상세
  await p.goto(`${base}/accounts/${sum.X}`, { waitUntil: 'networkidle' });
  await p.locator('[data-access-level="SUMMARY"]').first().waitFor({ timeout: 10000 });
  await p.screenshot({ path: path.join(EV, 'ui-rep2-account-summary.png'), fullPage: true });
  const text = await p.locator('main').innerText();
  const btn = await buttons(p);
  const hidden = ['02-555-0101', '가상로', sum.n.slice(0, 3) + '-', '영업 담당자(개발용', 'qa2-'];
  const leaked = hidden.filter((h) => text.includes(h));
  rec('U1', 'rep2 고객 상세: SUMMARY 표시, 전화·주소·등록번호·소유자·도메인 문자열 없음', leaked.length === 0 && text.includes(sum.NAME), { leaked, buttons: btn });
  const editLike = btn.filter((b) => /수정|보관|이관|재활성|담당자 추가|\+ 담당자|⋯/.test(b));
  rec('U2', 'rep2 고객 상세: 수정·보관·이관·담당자 추가 버튼 없음', editLike.length === 0, { buttons: btn });
  writeFileSync(path.join(EV, 'ui-rep2-account-summary.txt'), `${text}\n\n[buttons] ${JSON.stringify(btn)}\n[net] ${r2.net.join('\n')}`);
  // 담당자 상세
  r2.net.length = 0;
  await p.goto(`${base}/contacts/${sum.C}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(EV, 'ui-rep2-contact-summary.png'), fullPage: true });
  const ctext = await p.locator('main').innerText();
  const cbtn = await buttons(p);
  rec('U3', 'rep2 담당자 상세: 직함·소유자 없음, 수정·비활성화 버튼 없음', !ctext.includes('구매팀장') && !ctext.includes('영업 담당자(개발용') && cbtn.filter((b) => /수정|비활성|이관|⋯/.test(b)).length === 0, { buttons: cbtn });
  writeFileSync(path.join(EV, 'ui-rep2-contact-summary.txt'), `${ctext}\n\n[buttons] ${JSON.stringify(cbtn)}\n[net] ${r2.net.join('\n')}`);
  // 타 소유 기회 URL 직접
  r2.net.length = 0;
  await p.goto(`${base}/opportunities/${sum.O}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(EV, 'ui-rep2-opportunity-404.png'), fullPage: true });
  const otext = await p.locator('main').innerText();
  rec('U4', 'rep2 타 소유 기회 URL 직접: 내용 없음(이름·금액 미표시), API 404', !otext.includes('QA2기회') && !otext.includes('5,000,000') && r2.net.some((l) => l.includes(`/opportunities/${sum.O} 404`)), { text: otext.slice(0, 200), net: r2.net });
  // 목록 검색
  await p.goto(`${base}/accounts?q=${encodeURIComponent(sum.NAME)}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(EV, 'ui-rep2-account-list.png') });
  const ltext = await p.locator('main').innerText();
  rec('U5', 'rep2 고객 목록 검색: 행은 보이고 전화 값 없음', ltext.includes(sum.NAME) && !ltext.includes('02-555-0101'), ltext.slice(0, 300));
  await r2.ctx.close();
  // 대조: 영업 관리자
  const m = await session('sales-manager@example.invalid');
  await m.page.goto(`${base}/accounts/${sum.X}`, { waitUntil: 'networkidle' });
  await m.page.waitForTimeout(1500);
  await m.page.screenshot({ path: path.join(EV, 'ui-mgr-account-full.png'), fullPage: true });
  const mtext = await m.page.locator('main').innerText();
  rec('U6', '대조: 영업 관리자 같은 고객 FULL(전화 표시)', /02-?555/.test(mtext) || mtext.includes('010-9'), mtext.slice(0, 300));
  await m.ctx.close();
} catch (e) {
  rec('U-ERR', '실행 오류', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close();
  await server.close();
  writeFileSync(path.join(EV, 'ui-summary-result.json'), JSON.stringify(out, null, 2));
  console.log(`[ui] 확인 ${out.length} · 실패 ${out.filter((x) => !x.ok).length}`);
}
