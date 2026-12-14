// P5-01 재확인 데이터 준비: 견적 상태 9종 + 경계 데이터(품목 많음·긴 이름·큰 금액)를 API로 만든다.
// frontend 폴더에서: node scripts/_p5r-prep.mjs <out.json>   (P5_ADMIN_PASS, P5_PASS, vite 127.0.0.1:5623 → qa2 API)
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const BASE = 'http://127.0.0.1:5623';
const OUTF = process.argv[2];
const tag = Date.now().toString(36);
const browser = await chromium.launch();

async function session(email, pass) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(pass);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}
const call = (page, method, p, body, ifMatchFrom) =>
  page.evaluate(
    async ([method, p, body, ifMatchFrom]) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken };
      if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
      if (ifMatchFrom) headers['If-Match'] = (await fetch(`/api/v1${ifMatchFrom}`)).headers.get('ETag');
      const res = await fetch(`/api/v1${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    [method, p, body, ifMatchFrom],
  );
const must = (r, what) => {
  if (r.status >= 300) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body;
};

const admin = await session('admin@example.invalid', process.env.P5_ADMIN_PASS);
const rep = await session('sales-rep@example.invalid', process.env.P5_PASS);
const mgr = await session('sales-manager@example.invalid', process.env.P5_PASS);

const uom = must(await call(admin, 'GET', '/lookups/units-of-measure'), 'uom').items[0].id;
const LONG_PRODUCT = `초장문품목명검증용 고압 원심 펌프 모터 어셈블리 스테인리스 316L 방폭형 IP68 3상 380V 60Hz 고효율 IE4 등급 인버터 일체형 원격 감시 모듈 포함 ${tag}`.slice(0, 200);
const p1 = must(await call(admin, 'POST', '/products', { code: `P5R${tag}A`, name: `재확인 모터 ${tag}`, type: 'GOODS', uomId: uom, basePrice: '1000', isSellable: true }), 'product1');
const p2 = must(await call(admin, 'POST', '/products', { code: `P5R${tag}LONGCODE-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123`.slice(0, 50), name: LONG_PRODUCT, type: 'GOODS', uomId: uom, basePrice: '999999999.9999', isSellable: true }), 'product2');

const stages = must(await call(rep, 'GET', '/pipeline-stages'), 'stages').items;
const proposal = stages.find((s) => s.allowsQuoteSend) ?? stages[stages.length - 2];
const LONG_ACC = `초장문고객명검증 주식회사 글로벌 해양 플랜트 엔지니어링 앤드 컨스트럭션 홀딩스 아시아 퍼시픽 지역 본부 부산 신항 물류 센터 ${tag}`.slice(0, 200);
const acc = must(await call(rep, 'POST', '/accounts', { name: `재확인 고객 ${tag}` }), 'account');
const accLong = must(await call(rep, 'POST', '/accounts', { name: LONG_ACC }), 'accountLong');
const contacts = {};
for (const a of [acc, accLong]) contacts[a.id] = must(await call(rep, 'POST', '/contacts', { accountId: a.id, name: `담당 ${tag}` }), 'contact');

async function opp(name, a = acc) {
  const o = must(await call(rep, 'POST', '/opportunities', { name: `${name} ${tag}`.slice(0, 200), accountId: a.id, primaryContactId: contacts[a.id].id }), `opp ${name}`);
  must(await call(rep, 'POST', `/opportunities/${o.id}/actions/change-stage`, { stageId: proposal.id }, `/opportunities/${o.id}`), `stage ${name}`);
  return o;
}
const rev = (q) => `/quotations/${q.id}/revisions/1`;
async function quote(name, { a = acc, lines } = {}) {
  const o = await opp(name, a);
  const q = must(await call(rep, 'POST', '/quotations', { opportunityId: o.id, validUntil: '2099-12-31' }), `quote ${name}`);
  const ls = lines ?? [
    { productId: p1.id, quantity: '2', unitPrice: '1000', discountRate: '0' },
    { productId: p1.id, quantity: '3', unitPrice: '2500', discountRate: '10' },
  ];
  must(await call(rep, 'PUT', `${rev(q)}/lines`, { lines: ls }, rev(q)), `lines ${name}`);
  return { q, o };
}
const act = async (page, q, action, body) => must(await call(page, 'POST', `${rev(q)}/actions/${action}`, body, rev(q)), `${action}`);

const out = { tag, statuses: {}, edge: {} };
const mk = async (status, steps, opts) => {
  try {
    const { q, o } = await quote(`상태 ${status}`, opts);
    for (const s of steps) await s(q, o);
    const d = must(await call(rep, 'GET', `/quotations/${q.id}`), 'get');
    out.statuses[status] = { id: q.id, oppId: o.id, apiStatus: d.status ?? d.latestStatus ?? d.revision?.status ?? null };
    console.log('OK', status, q.id, JSON.stringify(out.statuses[status].apiStatus));
  } catch (e) {
    out.statuses[status] = { error: String(e).slice(0, 400) };
    console.log('ERR', status, String(e).slice(0, 400));
  }
};
const submit = (q) => act(rep, q, 'submit');
const approve = (q) => act(mgr, q, 'approve');
const send = (q) => act(rep, q, 'send', { channel: 'EMAIL' });

if (!process.env.P5R_EDGE_ONLY) await mk('DRAFT', []);
if (!process.env.P5R_EDGE_ONLY) await mk('PENDING_APPROVAL', [submit]);
if (!process.env.P5R_EDGE_ONLY) await mk('APPROVED', [submit, approve]);
if (!process.env.P5R_EDGE_ONLY) await mk('REJECTED', [submit, (q) => act(mgr, q, 'reject', { reason: '재확인용 반려' })]);
if (!process.env.P5R_EDGE_ONLY) await mk('SENT', [submit, approve, send]);
if (!process.env.P5R_EDGE_ONLY) await mk('ACCEPTED', [submit, approve, send, (q, o) => act(rep, q, 'accept', { contactId: contacts[acc.id].id, channel: 'EMAIL', customerAcceptedAt: new Date().toISOString(), evidenceRef: `P5R-EVID-${tag}` })]);
if (!process.env.P5R_EDGE_ONLY) await mk('DECLINED', [submit, approve, send, (q) => act(rep, q, 'decline', { reason: '재확인용 거절' })]);
if (!process.env.P5R_EDGE_ONLY) await mk('WITHDRAWN', [submit, (q) => act(rep, q, 'withdraw', { reason: '재확인용 철회' })]);
// EXPIRED: 승인 후 DB에서 만료 시각을 과거로 돌린다(별도 단계, 이 스크립트는 APPROVED까지만 만든다)
if (!process.env.P5R_EDGE_ONLY) await mk('EXPIRED', [submit, approve]);

// 경계: 품목 30줄 + 긴 고객명·품목명 + 큰 금액. 작성중(편집 표)과 발송(읽기 표) 두 상태
const many = [{ productId: p2.id, quantity: '900', unitPrice: '999999999', discountRate: '0', description: `긴 설명 ${'가나다라마바사아자차카타파하'.repeat(10)}` }];
for (let i = 0; i < 29; i++) many.push({ productId: i % 2 ? p1.id : p2.id, quantity: String(1 + i), unitPrice: '12345.6789', discountRate: String(i % 5) });
for (const [k, steps] of [['edge-draft', []], ['edge-sent', [submit, approve, send]]]) {
  try {
    const { q, o } = await quote(`경계 ${LONG_ACC}`, { a: accLong, lines: many });
    for (const s of steps) await s(q, o);
    const d = must(await call(rep, 'GET', `/quotations/${q.id}`), 'get');
    out.edge[k] = { id: q.id, total: d.totalAmount ?? d.revision?.totalAmount ?? d.latestRevision?.totalAmount ?? null };
    console.log('OK', k, q.id, out.edge[k].total);
  } catch (e) {
    out.edge[k] = { error: String(e).slice(0, 400) };
    console.log('ERR', k, String(e).slice(0, 400));
  }
}
writeFileSync(OUTF, JSON.stringify(out, null, 2));
await browser.close();
