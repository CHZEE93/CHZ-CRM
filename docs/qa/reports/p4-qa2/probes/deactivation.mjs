// MVP 추가 ① 구성원 비활성화 시 이관(P4-B) 실서버 검수. 기대값 근거: api-conventions v1.0.22 §3.3·§6.2, rules v1.0.22 §3.2·§4.
// DB 대조는 infra/dbcount.sh(부트스트랩 SELECT만)로 한다.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { client, secrets, check, summary, note, rnd } from './lib.mjs';

const s = secrets();
const DBC = '/mnt/c/Users/user/orca/workspaces/chz-crm/qa2-p4-integration/docs/qa/reports/p4-qa2/probes/infra/dbcount.sh';
const db = (uid) => JSON.parse(execFileSync('wsl.exe', ['-u', 'root', '--', 'bash', DBC, uid], { encoding: 'utf8' }).trim());
const six = (o) => ({ leads: o.leads, accounts: o.accounts, contacts: o.contacts, opportunities: o.opportunities, quotations: o.quotations, tasks: o.tasks });
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const login = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status} ${r.body?.code}`); return c; };
const n = rnd();

const admin = await login('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);
const adminB = await login('adminB', 'qa2-admin-b@example.invalid', s.ADMIN_PW);
const mgr = await login('mgr', 'sales-manager@example.invalid', s.DEV_PW);
const rep = await login('rep', 'sales-rep@example.invalid', s.DEV_PW);
const op = await login('op', 'integration-operator@example.invalid', s.DEV_PW);

const mk = async (c, key, roles) => {
  const r = await c.post('/admin/users', { email: `qa2-dx-${key}-${n}@example.invalid`, displayName: `QA2 ${key}`, password: s.DEV_PW, roles });
  if (r.status !== 201) throw new Error(`user ${key} ${r.status} ${r.body?.code}`);
  return r.body;
};
const U = {};
for (const [k, roles] of [['u0', ['SALES_REP']], ['u0b', ['SALES_REP']], ['u1', ['SALES_REP']], ['u2', ['SALES_REP']], ['u3', ['SALES_REP']], ['t1', ['SALES_REP']], ['t2', ['SALES_MANAGER']], ['ns', ['INTEGRATION_OPERATOR']], ['in', ['SALES_REP']], ['u500', ['SALES_REP']], ['u501', ['SALES_REP']]]) U[k] = await mk(admin, k, roles);
U.b = await mk(adminB, 'b', ['SALES_REP']);
note('users', Object.fromEntries(Object.entries(U).map(([k, v]) => [k, v.id])));
const getUser = (id) => admin.get(`/admin/users/${id}`);
const deact = async (c, id, body, opts = {}) => {
  const cur = opts.ifMatch ? null : await admin.get(`/admin/users/${id}`);
  return c.post(`/admin/users/${id}/actions/deactivate`, body, { ifMatch: opts.ifMatch ?? cur.etag, idem: opts.idem ?? randomUUID() });
};
// 비활성 대상 준비
const inD = await deact(admin, U.in.id, {});
check('PREP-in', '이관 대상 후보 "비활성 사용자" 준비(레코드 0 → 비활성화 200)', inD.status === 200, [inD.status, inD.body?.code]);

// ---- U1 레코드: 종류별 열린 것 + 닫힌 것
const u1 = await login('u1', U.u1.email, s.DEV_PW);
const lk = async (set) => { const r = await u1.get(`/lookups/code-sets/${set}/values`); return (r.body.items ?? r.body)[0]; };
const disq = await lk('DISQUALIFY_REASON');
const loss = await lk('LOSS_REASON');
const prodList = await admin.get('/products?pageSize=1');
let productId = prodList.body.items?.[0]?.id;
if (!productId) {
  const uom = (await admin.get('/lookups/units-of-measure')).body;
  const p = await admin.post('/products', { code: `QA2-D-${n.slice(0, 5)}`, name: 'QA2 이관 품목', type: 'GOODS', uomId: (uom.items ?? uom)[0].id, basePrice: '1000' });
  productId = p.body.id;
}
const R = {};
const ok = (r, what) => { if (r.status >= 300) throw new Error(`${what} ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
R.leadOpen1 = ok(await u1.post('/leads', { companyName: `QA2D 리드1 ${n}` }), 'lead1');
R.leadOpen2 = ok(await u1.post('/leads', { companyName: `QA2D 리드2 ${n}` }), 'lead2');
let lr = await u1.get(`/leads/${R.leadOpen2.id}`);
ok(await u1.post(`/leads/${R.leadOpen2.id}/actions/start-contact`, {}, { ifMatch: lr.etag, idem: randomUUID() }), 'start-contact');
R.leadClosed = ok(await u1.post('/leads', { companyName: `QA2D 리드3 ${n}` }), 'lead3');
lr = await u1.get(`/leads/${R.leadClosed.id}`);
ok(await u1.post(`/leads/${R.leadClosed.id}/actions/disqualify`, { reasonCode: disq.id, note: 'qa2' }, { ifMatch: lr.etag, idem: randomUUID() }), 'disqualify');
const acc = async (name) => ok(await u1.post('/accounts', { name, duplicateOverrideReason: 'QA 시험 데이터' }), 'account');
R.acc1 = await acc(`QA2D 고객1 ${n}`);
R.acc2 = await acc(`QA2D 고객2 ${n}`);
R.accArch = await acc(`QA2D 보관 ${n}`);
R.con1 = ok(await u1.post('/contacts', { accountId: R.acc1.id, name: 'QA2D 담당1', businessEmail: `dx1-${n}@example.invalid`, businessPhone: '010-7000-0001' }), 'con1');
R.conInactive = ok(await u1.post('/contacts', { accountId: R.acc1.id, name: 'QA2D 담당2' }), 'con2');
let cr = await u1.get(`/contacts/${R.conInactive.id}`);
ok(await u1.post(`/contacts/${R.conInactive.id}/actions/deactivate`, { reason: 'qa2' }, { ifMatch: cr.etag, idem: randomUUID() }), 'con deactivate');
R.conUnderArch = ok(await u1.post('/contacts', { accountId: R.accArch.id, name: 'QA2D 담당3' }), 'con3');
let ar = await u1.get(`/accounts/${R.accArch.id}`);
ok(await u1.post(`/accounts/${R.accArch.id}/actions/archive`, {}, { ifMatch: ar.etag, idem: randomUUID() }), 'archive');
// 다른 담당자(rep) 고객 아래 U1 소유 담당자 → 소유 담당자로 센다
const repAcc = ok(await rep.post('/accounts', { name: `QA2D rep 고객 ${n}`, duplicateOverrideReason: 'QA 시험 데이터' }), 'repAcc');
R.conOnOther = ok(await u1.post('/contacts', { accountId: repAcc.id, name: 'QA2D 담당4' }), 'con4');
R.opp1 = ok(await u1.post('/opportunities', { accountId: R.acc1.id, name: `QA2D 기회1 ${n}` }), 'opp1');
R.opp2 = ok(await u1.post('/opportunities', { accountId: R.acc2.id, name: `QA2D 기회2 ${n}` }), 'opp2');
R.oppLost = ok(await u1.post('/opportunities', { accountId: R.acc2.id, name: `QA2D 실패 ${n}` }), 'opp3');
let or = await u1.get(`/opportunities/${R.oppLost.id}`);
ok(await u1.post(`/opportunities/${R.oppLost.id}/actions/lose`, { lossReasonCode: loss.id, note: 'qa2' }, { ifMatch: or.etag, idem: randomUUID() }), 'lose');
R.q1 = ok(await u1.post('/quotations', { opportunityId: R.opp1.id, validUntil: '2027-02-28', lines: [{ productId, quantity: '1', unitPrice: '1000' }] }), 'q1');
R.task1 = ok(await u1.post('/tasks', { title: 'QA2D 할일1', opportunityId: R.opp1.id, dueDate: '2027-01-20' }), 'task1');
R.taskDone = ok(await u1.post('/tasks', { title: 'QA2D 할일2', opportunityId: R.opp2.id, dueDate: '2027-01-20' }), 'task2');
let tr = await u1.get(`/tasks/${R.taskDone.id}`);
ok(await u1.post(`/tasks/${R.taskDone.id}/actions/complete`, {}, { ifMatch: tr.etag, idem: randomUUID() }), 'complete');
note('u1-records', Object.fromEntries(Object.entries(R).map(([k, v]) => [k, v.id])));
const dbU1 = db(U.u1.id);
note('db-u1-before', dbU1);
const expectedOpen = { leads: 2, accounts: 2, contacts: 2, opportunities: 2, quotations: 1, tasks: 1 };
check('PREP-u1', 'U1 열린 레코드 DB = 기대(Lead 2·고객 2·담당자 2(타 고객 소속 1 포함)·기회 2·견적 1·Task 1), 닫힌 것 별도', eq(six(dbU1), expectedOpen), dbU1);

// ---- 1. 열린 레코드 0건
const d0 = await deact(admin, U.u0.id, undefined);
const u0 = await getUser(U.u0.id);
check('D1-zero', '열린 레코드 0건 구성원 비활성화(본문 없음) → 200·INACTIVE', d0.status === 200 && u0.body.status === 'INACTIVE', [d0.status, d0.body?.code, u0.body.status]);
const d0b = await deact(admin, U.u0b.id, { transferToUserId: randomUUID() });
check('D1-ignore', '레코드 0건이면 transferToUserId(없는 ID)도 무시하고 200', d0b.status === 200, [d0b.status, d0b.body?.code]);

// ---- 2. 409 + 6키 = DB
const vBefore = (await getUser(U.u1.id)).body.version;
const d2 = await deact(admin, U.u1.id, {});
const keys6 = d2.body?.openRecords ? Object.keys(d2.body.openRecords).sort() : null;
check('D2-409', '열린 레코드 보유 + 이관 대상 없음 → 409 OPEN_RECORDS_OWNED, nextAction CHOOSE_ASSIGNEE', d2.status === 409 && d2.body.code === 'OPEN_RECORDS_OWNED' && d2.body.nextAction === 'CHOOSE_ASSIGNEE', [d2.status, d2.body?.code, d2.body?.nextAction]);
check('D2-6keys', 'openRecords 6키(0 포함)·transferLimit 없음', eq(keys6, ['accounts', 'contacts', 'leads', 'opportunities', 'quotations', 'tasks']) && d2.body.transferLimit === undefined, { keys6, transferLimit: d2.body?.transferLimit });
check('D2-db', 'openRecords 건수 = DB 열린 건수(닫힌·보관·비활성 담당자 제외)', d2.body.openRecords && eq(six(d2.body.openRecords), six(dbU1)), { api: d2.body.openRecords, db: six(dbU1) });
const vAfter = (await getUser(U.u1.id)).body;
check('D2-nochange', '거부 후 사용자 ACTIVE·version 불변(같은 If-Match 재사용 가능)', vAfter.status === 'ACTIVE' && vAfter.version === vBefore, [vAfter.status, vBefore, vAfter.version]);

// ---- 4. 거부(대상 검증)
const ifm = (await getUser(U.u1.id)).etag;
const tryT = async (label, target) => { const r = await deact(admin, U.u1.id, { transferToUserId: target }, { ifMatch: ifm }); return { label, status: r.status, code: r.body?.code, errors: r.body?.errors }; };
const rej = [];
rej.push(await tryT('self', U.u1.id));
rej.push(await tryT('nonSales(INTEGRATION_OPERATOR)', U.ns.id));
rej.push(await tryT('adminOnly', admin.label && (await admin.get('/auth/me')).body.user.id));
rej.push(await tryT('inactive', U.in.id));
rej.push(await tryT('otherCompany', U.b.id));
rej.push(await tryT('nonexistent', randomUUID()));
note('D4-rejections', rej);
const r422 = (x) => x.status === 422 && (x.errors ?? []).some((e) => e.field === 'transferToUserId' && e.code === 'INVALID_VALUE');
const r409 = (x) => x.status === 409 && x.code === 'INACTIVE_ASSIGNEE';
check('D4-self', '자기 자신 → 422 transferToUserId INVALID_VALUE', r422(rej[0]), rej[0]);
check('D4-nonsales', '영업 역할 없는 사용자(연동 운영자·관리자 전용) → 422 INVALID_VALUE', r422(rej[1]) && r422(rej[2]), [rej[1], rej[2]]);
check('D4-inactive', '비활성 사용자 → 409 INACTIVE_ASSIGNEE', r409(rej[3]), rej[3]);
check('D4-othercompany', '다른 기업 사용자 → 409 INACTIVE_ASSIGNEE(존재 비노출)', r409(rej[4]), rej[4]);
check('D4-nonexistent', '없는 ID → 409 INACTIVE_ASSIGNEE(다른 기업과 같은 응답)', r409(rej[5]) && rej[5].code === rej[4].code, rej[5]);
const dbU1r = db(U.u1.id);
const u1r = await getUser(U.u1.id);
check('D4-nochange', '거부 6건 후 U1 DB 소유 건수(열린·전체) 불변, ACTIVE·version 불변', eq(dbU1r, dbU1) && u1r.body.status === 'ACTIVE' && u1r.body.version === vBefore, { before: dbU1, after: dbU1r, status: u1r.body.status });

// ---- 6. 권한·기업
const perm = {};
for (const [k, c] of [['rep', rep], ['mgr', mgr], ['op', op]]) { const r = await c.post(`/admin/users/${U.u1.id}/actions/deactivate`, { transferToUserId: U.t1.id }, { ifMatch: ifm, idem: randomUUID() }); perm[k] = `${r.status} ${r.body?.code ?? ''}`; }
const pb = await adminB.post(`/admin/users/${U.u1.id}/actions/deactivate`, { transferToUserId: U.b.id }, { ifMatch: ifm, idem: randomUUID() });
perm.adminB_on_A = `${pb.status} ${pb.body?.code ?? ''}`;
check('D6-perm', '영업 담당자·영업 관리자·연동 운영자 → 403, 다른 기업 관리자 → 404', perm.rep.startsWith('403') && perm.mgr.startsWith('403') && perm.op.startsWith('403') && perm.adminB_on_A.startsWith('404'), perm);
check('D6-nochange', '권한 거부 후 U1 DB 불변', eq(db(U.u1.id), dbU1), null);

// ---- 8 준비: U1 세션 유지
const u1me = await u1.get('/auth/me');
// ---- 3. 정상 이관
const dbT1before = db(U.t1.id);
const idem3 = randomUUID();
const t0 = Date.now();
const d3 = await deact(admin, U.u1.id, { transferToUserId: U.t1.id }, { ifMatch: ifm, idem: idem3 });
const dur = Date.now() - t0;
const u1after = await getUser(U.u1.id);
const dbU1a = db(U.u1.id);
const dbT1a = db(U.t1.id);
check('D3-200', `이관 + 비활성화 200·U1 INACTIVE (${dur}ms)`, d3.status === 200 && u1after.body.status === 'INACTIVE', [d3.status, d3.body?.code, u1after.body.status]);
check('D3-src-zero', 'U1 열린 소유 레코드 DB 0건', Object.values(six(dbU1a)).every((x) => x === 0), six(dbU1a));
const closedLeft = { leads: dbU1.all.leads - dbU1.leads, accounts: dbU1.all.accounts - dbU1.accounts, contacts: dbU1.all.contacts - dbU1.contacts, opportunities: dbU1.all.opportunities - dbU1.opportunities, quotations: dbU1.all.quotations - dbU1.quotations, tasks: dbU1.all.tasks - dbU1.tasks };
check('D3-closed-stay', '닫힌 레코드(부적격 Lead·보관 고객과 그 담당자·비활성 담당자·실패 기회·완료 Task)는 U1에 남음', eq(dbU1a.all, closedLeft), { all: dbU1a.all, expected: closedLeft });
const gained = Object.fromEntries(Object.keys(expectedOpen).map((k) => [k, dbT1a[k] - dbT1before[k]]));
check('D3-target', 'T1 열린 레코드 증가분 = U1의 이관 전 열린 건수(견적 포함)', eq(gained, six(dbU1)), { gained, src: six(dbU1) });
const o1 = await mgr.get(`/opportunities/${R.opp1.id}`);
const q1 = await mgr.get(`/quotations/${R.q1.id}`);
const lost = await mgr.get(`/opportunities/${R.oppLost.id}`);
check('D3-quote', '기회1 소유자 T1, 딸린 견적 소유자 T1(동기화), 실패 기회는 U1 유지', o1.body.owner?.id === U.t1.id && q1.body.owner?.id === U.t1.id && lost.body.owner?.id === U.u1.id, { opp: o1.body.owner, quote: q1.body.owner, lost: lost.body.owner });
const c4 = await mgr.get(`/contacts/${R.conOnOther.id}`);
const ra = await mgr.get(`/accounts/${repAcc.id}`);
check('D3-contact-other', '타 고객(rep 소유) 아래 U1 담당자는 T1로, 그 고객 소유자는 rep 유지', c4.body.owner?.id === U.t1.id && ra.body.owner?.id !== U.t1.id, { contact: c4.body.owner, account: ra.body.owner });
// 감사
await sleep(300);
const aud = await admin.get(`/audit-logs?limit=200&actorUserId=${(await admin.get('/auth/me')).body.user.id}`);
const items = aud.body.items ?? [];
const deactItem = items.find((i) => i.action === 'membership.deactivate' && JSON.stringify(i).includes(U.t1.id));
const actions = {};
for (const i of items) if (/transfer|owner_sync|reassign/.test(i.action)) actions[i.action] = (actions[i.action] ?? 0) + 1;
note('D3-audit-deactivate', deactItem ?? null);
note('D3-audit-actions', actions);
const ext = JSON.stringify(deactItem ?? {});
check('D3-audit-main', 'membership.deactivate 감사: 행위자 관리자, transferToUserId = T1, 종류별 transferred 건수', !!deactItem && ext.includes('transferred') && ext.includes(U.t1.id), deactItem);
check('D3-audit-each', '레코드별 이관 감사(lead.transfer·account.transfer·contact.transfer·opportunity.transfer·quotation.owner_sync·task.reassign) 존재', ['lead.transfer', 'account.transfer', 'contact.transfer', 'opportunity.transfer', 'quotation.owner_sync', 'task.reassign'].every((a) => actions[a] > 0), actions);
const blob = JSON.stringify(items);
check('D3-mask', '감사 응답에 U1 담당자 업무 이메일·전화 원문 없음', !blob.includes(`dx1-${n}@example.invalid`) && !blob.includes('010-7000-0001'), null);
// ---- 7. 재전송
const rep7a = await admin.post(`/admin/users/${U.u1.id}/actions/deactivate`, { transferToUserId: U.t1.id }, { ifMatch: ifm, idem: idem3 });
const rep7b = await deact(admin, U.u1.id, { transferToUserId: U.t1.id });
const dbT1c = db(U.t1.id);
check('D7-replay', '같은 Idempotency-Key 재전송 → 첫 결과 재생(200), 새 키 재요청 → 409 INVALID_STATE_TRANSITION, T1 건수 변화 없음', rep7a.status === 200 && rep7b.status === 409 && rep7b.body.code === 'INVALID_STATE_TRANSITION' && eq(dbT1c, dbT1a), [rep7a.status, rep7b.status, rep7b.body?.code]);
// ---- 8. 세션·로그인
const s8 = await u1.get('/auth/me');
const l8 = await client('u1-relogin').login(U.u1.email, s.DEV_PW);
check('D8-session', '비활성화 전 유효 세션 → 비활성화 후 401, 재로그인 401', u1me.status === 200 && s8.status === 401 && l8.status === 401, [u1me.status, s8.status, l8.status, l8.body?.code]);

// ---- 7b. 동시 요청 2건(같은 If-Match, 다른 키): U2 → T1
const u2 = await login('u2', U.u2.email, s.DEV_PW);
for (let i = 0; i < 3; i++) ok(await u2.post('/leads', { companyName: `QA2D U2 ${i} ${n}` }), 'u2 lead');
const u2acc = ok(await u2.post('/accounts', { name: `QA2D U2 고객 ${n}`, duplicateOverrideReason: 'QA 시험 데이터' }), 'u2acc');
ok(await u2.post('/opportunities', { accountId: u2acc.id, name: `QA2D U2 기회 ${n}` }), 'u2opp');
const dbU2 = db(U.u2.id);
const dbT1d = db(U.t1.id);
const e2 = (await getUser(U.u2.id)).etag;
const [c1, c2] = await Promise.all([
  admin.post(`/admin/users/${U.u2.id}/actions/deactivate`, { transferToUserId: U.t1.id }, { ifMatch: e2, idem: randomUUID() }),
  admin.post(`/admin/users/${U.u2.id}/actions/deactivate`, { transferToUserId: U.t1.id }, { ifMatch: e2, idem: randomUUID() }),
]);
const dbT1e = db(U.t1.id);
const g2 = Object.fromEntries(Object.keys(expectedOpen).map((k) => [k, dbT1e[k] - dbT1d[k]]));
const codes = [c1, c2].map((r) => `${r.status} ${r.body?.code ?? ''}`.trim()).sort();
check('D7-concurrent', '동시 2건: 하나만 200, 다른 하나 412/409, T1 증가분 = U2 열린 건수(이중 이관 없음)', codes.filter((x) => x === '200').length === 1 && codes.some((x) => /^(412|409)/.test(x)) && eq(g2, six(dbU2)) && Object.values(six(db(U.u2.id))).every((x) => x === 0), { codes, gained: g2, src: six(dbU2) });

// ---- 5(실서버 근사). 이관 대상의 동시 비활성화: U3 → T2(영업 관리자) 와 T2 비활성화를 동시에
const u3 = await login('u3', U.u3.email, s.DEV_PW);
for (let i = 0; i < 5; i++) ok(await u3.post('/leads', { companyName: `QA2D U3 ${i} ${n}` }), 'u3 lead');
const u3acc = ok(await u3.post('/accounts', { name: `QA2D U3 고객 ${n}`, duplicateOverrideReason: 'QA 시험 데이터' }), 'u3acc');
ok(await u3.post('/opportunities', { accountId: u3acc.id, name: `QA2D U3 기회 ${n}` }), 'u3opp');
const dbU3 = db(U.u3.id);
const [x1, x2] = await Promise.all([deact(admin, U.u3.id, { transferToUserId: U.t2.id }), deact(admin, U.t2.id, {})]);
const dbU3b = db(U.u3.id);
const dbT2b = db(U.t2.id);
const st3 = (await getUser(U.u3.id)).body.status;
const stT2 = (await getUser(U.t2.id)).body.status;
note('D5-race', { u3: `${x1.status} ${x1.body?.code ?? ''}`, t2: `${x2.status} ${x2.body?.code ?? ''}`, dbU3, dbU3b, dbT2b, st3, stT2 });
const allMoved = Object.values(six(dbU3b)).every((v) => v === 0) && eq(six(dbT2b), six(dbU3));
const noneMoved = eq(six(dbU3b), six(dbU3)) && Object.values(six(dbT2b)).every((v) => v === 0);
const consistent = (allMoved && st3 === 'INACTIVE' && (stT2 === 'ACTIVE' || x2.status !== 200)) || (noneMoved && st3 === 'ACTIVE');
check('D5-race', '이관 대상 동시 비활성화: 전부 이관(U3 비활성·T2는 레코드 보유로 409) 또는 전무(U3 409·변경 0) — 부분 이관·비활성 소유자에게 남은 레코드 없음', consistent && !(stT2 === 'INACTIVE' && Object.values(six(dbT2b)).some((v) => v > 0)), { u3: x1.status, u3code: x1.body?.code, t2: x2.status, t2code: x2.body?.code, st3, stT2, after: six(dbU3b), t2has: six(dbT2b) });

// ---- 4b. 상한 경계 500 / 501 (견적 제외 합계)
const bulk = async (uid, count) => { for (let i = 0; i < count; i++) { const r = await mgr.post('/leads', { companyName: `QA2D 대량 ${i} ${n}`, ownerUserId: uid }); if (r.status !== 201) throw new Error(`bulk ${r.status} ${r.body?.code}`); } };
await bulk(U.u500.id, 500);
await bulk(U.u501.id, 501);
const dbA = db(U.u500.id), dbB = db(U.u501.id);
check('PREP-bulk', '대량 Lead DB 500 / 501', dbA.leads === 500 && dbB.leads === 501, [dbA.leads, dbB.leads]);
const dbT1f = db(U.t1.id);
const b501 = await deact(admin, U.u501.id, { transferToUserId: U.t1.id });
check('D4-501', '501건 → 409 OPEN_RECORDS_OWNED + transferLimit 500, openRecords.leads 501, 이동 0', b501.status === 409 && b501.body.code === 'OPEN_RECORDS_OWNED' && b501.body.transferLimit === 500 && b501.body.openRecords?.leads === 501 && db(U.u501.id).leads === 501 && eq(db(U.t1.id), dbT1f), [b501.status, b501.body?.code, b501.body?.transferLimit, b501.body?.openRecords]);
const b501n = await deact(admin, U.u501.id, {});
check('D4-501-nobody', '501건 본문 없음 → 409 + transferLimit 500', b501n.status === 409 && b501n.body.transferLimit === 500, [b501n.status, b501n.body?.transferLimit]);
const tb = Date.now();
const b500 = await deact(admin, U.u500.id, { transferToUserId: U.t1.id });
const d500 = Date.now() - tb;
const dbT1g = db(U.t1.id);
check('D4-500', `정확히 500건 → 200, 500건 모두 T1로(${d500}ms)`, b500.status === 200 && db(U.u500.id).leads === 0 && dbT1g.leads - dbT1f.leads === 500 && (await getUser(U.u500.id)).body.status === 'INACTIVE', [b500.status, b500.body?.code, dbT1g.leads - dbT1f.leads]);
summary();
