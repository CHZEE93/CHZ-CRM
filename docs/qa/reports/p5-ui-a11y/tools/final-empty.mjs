// 품목 0건 작성중 견적 찾기(없으면 견적 없는 OPEN 영업기회에 하나 만든다). 출력: id
import { chromium } from '@playwright/test';
const BASE = 'http://127.0.0.1:5623';
const browser = await chromium.launch();
const page = await (await browser.newContext()).newPage();
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.getByLabel('이메일').fill('sales-rep@example.invalid');
await page.getByLabel('비밀번호').fill(process.env.P5_PASS);
await page.getByRole('button', { name: '로그인' }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
const get = async (u) => (await page.request.get(`${BASE}/api/v1${u}`)).json();
const drafts = (await get('/quotations?pageSize=50&status=DRAFT')).items ?? [];
for (const q of drafts) {
  const r = await get(`/quotations/${q.id}/revisions/${q.latestRevisionNo ?? q.revisionNo ?? 1}`);
  if (Array.isArray(r.lines) && r.lines.length === 0) { console.log(`FOUND ${q.id}`); await browser.close(); process.exit(0); }
}
const opps = (await get('/opportunities?pageSize=50')).items ?? [];
for (const o of opps.filter((x) => x.status === 'OPEN')) {
  const q = (await get(`/quotations?pageSize=5&opportunityId=${o.id}`)).items ?? [];
  if (q.length) continue;
  const res = await page.evaluate(async (oid) => {
    const me = await (await fetch('/api/v1/auth/me')).json();
    const r = await fetch('/api/v1/quotations', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ opportunityId: oid, validUntil: '2099-12-31' }) });
    return { s: r.status, b: await r.json() };
  }, o.id);
  console.log(res.s < 300 ? `CREATED ${res.b.id}` : `ERR ${res.s} ${JSON.stringify(res.b).slice(0, 200)}`);
  break;
}
await browser.close();
