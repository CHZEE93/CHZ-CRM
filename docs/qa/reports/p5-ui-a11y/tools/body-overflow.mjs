// 390·719px 전 화면에서 본문 스크롤 영역(main.p-body)의 가로 넘침을 잰다(sweep 의 넘침 검사는 스크롤 컨테이너 안을 제외했기 때문).
// frontend 폴더에서: node scripts/_p5-body.mjs  (P5_OUT, P5_PASS, P5_ADMIN_PASS)
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const OUT = process.env.P5_OUT;
const BASE = 'http://127.0.0.1:5623';
const browser = await chromium.launch();
const users = { admin: ['admin@example.invalid', process.env.P5_ADMIN_PASS], mgr: ['sales-manager@example.invalid', process.env.P5_PASS], op: ['integration-operator@example.invalid', process.env.P5_PASS] };
const states = {};
for (const [k, [e, p]] of Object.entries(users)) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(e);
  await page.getByLabel('비밀번호').fill(p);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  states[k] = await ctx.storageState();
  await ctx.close();
}
// 스윕 결과에서 화면 목록(경로·역할)을 가져온다
const list = [];
for (const f of ['sweep-light.json', 'sweep-light-detail.json', 'sweep-light-pass2.json']) {
  for (const r of JSON.parse(readFileSync(path.join(OUT, 'axe', f), 'utf8')).results) if (r.width === 1440 && !list.find((x) => x.screen === r.screen && f !== 'sweep-light-pass2.json')) list.push({ screen: r.screen, path: r.path, f });
}
const who = (s, f) => (s === 'login' ? null : ['admin-integrations', 'admin-erp-mapping'].includes(s) && f.includes('pass2') ? 'op' : f.includes('pass2') || s === 'dashboard' || s === 'quote-approvals' ? 'mgr' : 'admin');
const out = [];
for (const it of list.filter((x) => !(x.f === 'sweep-light.json' && ['leads', 'opportunities', 'tasks', 'activities', 'quotes', 'admin-integrations', 'admin-erp-mapping'].includes(x.screen)))) {
  for (const w of [390, 719]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 844 }, storageState: who(it.screen, it.f) ? states[who(it.screen, it.f)] : undefined });
    const page = await ctx.newPage();
    await page.goto(`${BASE}${it.path}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => {
      const b = document.querySelector('main.p-body') ?? document.querySelector('main');
      const de = document.documentElement;
      return { mainSW: b?.scrollWidth, mainCW: b?.clientWidth, docSW: de.scrollWidth, docCW: de.clientWidth, docSH: de.scrollHeight, docCH: de.clientHeight };
    });
    const bad = (m.mainSW ?? 0) > (m.mainCW ?? 0) + 1 || m.docSW > m.docCW + 1 || m.docSH > m.docCH + 1;
    out.push({ screen: it.screen, w, ...m, bad });
    console.log(bad ? 'FAIL' : 'ok  ', it.screen, w, JSON.stringify(m));
    await ctx.close();
  }
}
writeFileSync(path.join(OUT, 'axe', 'body-overflow.json'), JSON.stringify(out, null, 2));
await browser.close();
