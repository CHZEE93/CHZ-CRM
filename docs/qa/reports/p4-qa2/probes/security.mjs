// 범위 3 — 보안: 역할별 접근(직접 API), 기업 간 격리(A↔B), CSRF·Origin·로그아웃, 민감 정보 가림(감사·증빙·연락처, 중첩 값).
// 로그인 잠금·IP 제한·유휴 만료는 별도 스크립트(lockout.mjs, session-idle.mjs) — 로그인 IP 창을 공유하므로 다른 실행과 겹치지 않게 돈다.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { client, secrets, check, summary, keys, rnd, brn, note } from './lib.mjs';

const s = secrets();
const st = JSON.parse(readFileSync(process.env.QA2_STATE, 'utf8'));
const sum = JSON.parse(readFileSync(process.env.QA2_STATE.replace('.json', '-summary.json'), 'utf8'));
const login = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status}`); return c; };
const rep1 = await login('rep1', 'sales-rep@example.invalid', s.DEV_PW);
const rep2 = await login('rep2', 'qa2-rep2@example.invalid', s.DEV_PW);
const mgr = await login('mgr', 'sales-manager@example.invalid', s.DEV_PW);
const op = await login('op', 'integration-operator@example.invalid', s.DEV_PW);
const adminA = await login('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);
const repB = await login('repB', 'qa2-rep-b@example.invalid', s.DEV_PW);
const mgrB = await login('mgrB', 'qa2-mgr-b@example.invalid', s.DEV_PW);
const adminB = await login('adminB', 'qa2-admin-b@example.invalid', s.ADMIN_PW);
const n = rnd();

// ================================================================ A. 역할별 접근 범위 (api §3.2 표)
const roles = { rep1, mgr, op, adminA };
const G = (path, allowed) => ({ m: 'GET', path, allowed });
const matrix = [
  G('/accounts', ['rep1', 'mgr', 'op', 'adminA']),
  G('/contacts', ['rep1', 'mgr', 'op', 'adminA']),
  G('/leads', ['rep1', 'mgr']),
  G('/opportunities', ['rep1', 'mgr']),
  G('/opportunities/stage-summary', ['rep1', 'mgr']),
  G('/activities', ['rep1', 'mgr']),
  G('/tasks', ['rep1', 'mgr']),
  G('/quotations', ['rep1', 'mgr']),
  G('/products', ['rep1', 'mgr', 'op', 'adminA']),
  G('/reports/pipeline-summary', ['rep1', 'mgr']),
  G('/reports/owner-performance', ['rep1', 'mgr']),
  G('/integration/requests', ['op']),
  G('/integration/requests/summary', ['op']),
  G('/audit-logs', ['adminA']),
  G('/admin/users', ['adminA']),
  G('/admin/company', ['adminA']),
  G('/admin/roles', ['adminA']),
  G('/admin/code-sets', ['adminA']),
];
const lookups = await rep1.get('/lookups/units-of-measure');
const uomId = (lookups.body.items ?? lookups.body)[0].id;
for (const row of matrix) {
  const got = {};
  for (const [name, c] of Object.entries(roles)) got[name] = (await c.get(row.path)).status;
  const bad = Object.entries(got).filter(([name, code]) => (row.allowed.includes(name) ? code !== 200 : code !== 403));
  check(`A-${row.path}`, `GET ${row.path} 허용=${row.allowed.join('·')} 200, 나머지 403`, bad.length === 0, got);
}
// 쓰기: 권한 없는 역할은 403, 업무 변경 0건
const writes = [
  ['POST /products', ['adminA'], (c) => c.post('/products', { code: `QA2W-${c.label}-${n.slice(0, 4)}`, name: 'w', type: 'GOODS', uomId, basePrice: '1' })],
  ['POST /accounts', ['rep1', 'mgr', 'adminA'], (c) => c.post('/accounts', { name: `QA2W ${c.label} ${n}`, duplicateOverrideReason: 'QA 시험 데이터' })],
  ['POST /leads', ['rep1', 'mgr'], (c) => c.post('/leads', { companyName: `QA2W ${c.label} ${n}` })],
  ['POST /admin/users', ['adminA'], (c) => c.post('/admin/users', { email: `qa2w-${c.label}-${n}@example.invalid`, displayName: 'w', password: s.DEV_PW, roles: ['SALES_REP'] })],
];
for (const [label, allowed, fn] of writes) {
  const got = {};
  for (const [name, c] of Object.entries(roles)) got[name] = (await fn(c)).status;
  const bad = Object.entries(got).filter(([name, code]) => (allowed.includes(name) ? code !== 201 : code !== 403));
  check(`A-${label}`, `${label} 허용=${allowed.join('·')} 201, 나머지 403`, bad.length === 0, got);
}
const ghost = randomUUID();
const retry = {};
for (const [name, c] of Object.entries(roles)) retry[name] = (await c.post(`/integration/requests/${ghost}/actions/retry`, { reason: 'qa2' }, { ifMatch: '"1"' })).status;
check('A-retry', '연동 재시도: 연동 운영자만 권한 통과(없는 요청 404), 나머지 403', retry.op === 404 && ['rep1', 'mgr', 'adminA'].every((k) => retry[k] === 403), retry);
const appr = {};
for (const [name, c] of Object.entries(roles)) appr[name] = (await c.post(`/quotations/${ghost}/revisions/1/actions/approve`, {}, { ifMatch: '"1"' })).status;
check('A-approve', '견적 승인: 영업 관리자만 권한 통과(없는 견적 404), 나머지 403', appr.mgr === 404 && ['rep1', 'op', 'adminA'].every((k) => appr[k] === 403), appr);
const usersList = await adminA.get('/admin/users?pageSize=200');
const w1 = (usersList.body.items ?? []).filter((u) => /^qa2w-(rep1|mgr|op)-/.test(u.email));
const prodList = await adminA.get(`/products?q=QA2W-`);
const p1 = (prodList.body.items ?? []).filter((p) => /QA2W-(rep1|mgr|op)-/.test(p.code));
check('A-nochange', '거부된 쓰기로 생긴 사용자·품목 0건', w1.length === 0 && p1.length === 0, { users: w1.map((u) => u.email), products: p1.map((p) => p.code) });

// ================================================================ B. 기업 간 격리 (A 데이터 ↔ B 사용자)
const accA = await rep1.get(`/accounts/${sum.X}`);
const conA = await rep1.get(`/contacts/${sum.C}`);
const oppA = await rep1.get(`/opportunities/${sum.O}`);
const reads = [
  ['account', `/accounts/${sum.X}`], ['contact', `/contacts/${sum.C}`], ['opportunity', `/opportunities/${sum.O}`],
  ['lead', `/leads/${sum.L}`], ['activity', `/activities/${sum.A1}`], ['task', `/tasks/${sum.T}`], ['quotation', `/quotations/${sum.Q}`],
  ['quotation-rev', `/quotations/${sum.Q}/revisions/1`], ['stage-history', `/opportunities/${sum.O}/stage-history`], ['product', `/products/${st.productId}`],
];
for (const [who, c] of [['repB', repB], ['mgrB', mgrB], ['adminB', adminB]]) {
  const got = {};
  for (const [k, p] of reads) got[k] = (await c.get(p)).status;
  const ok = Object.values(got).every((code) => code === 404 || code === 403);
  check(`B-read-${who}`, `${who}: A 기업 레코드 단건 모두 404(권한 없는 리소스는 403)`, ok && Object.values(got).every((x) => x !== 200), got);
}
const nf = await repB.get(`/accounts/${randomUUID()}`);
const xf = await repB.get(`/accounts/${sum.X}`);
check('B-404-same', '없는 ID와 다른 기업 ID의 404 본문 형태 동일(code·title·detail)', nf.status === 404 && xf.status === 404 && nf.body.code === xf.body.code && nf.body.detail === xf.body.detail && nf.body.title === xf.body.title, [nf.body, xf.body]);
const lists = {};
lists.accounts = (await mgrB.get(`/accounts?q=${encodeURIComponent(sum.NAME)}`)).body;
lists.contacts = (await mgrB.get(`/contacts?q=${encodeURIComponent('요약담당')}`)).body;
lists.oppsByAcc = await mgrB.get(`/opportunities?accountId=${sum.X}`);
lists.actsByAcc = await mgrB.get(`/activities?accountId=${sum.X}`);
lists.dup = (await repB.get(`/accounts/duplicate-candidates?name=${encodeURIComponent(sum.NAME)}`)).body;
check('B-list', 'B 목록·검색·고객 필터·중복 후보에 A 고객·담당자·기회·활동 0건', lists.accounts.items.length === 0 && lists.contacts.items.length === 0 && (lists.oppsByAcc.status !== 200 || lists.oppsByAcc.body.items.length === 0) && (lists.actsByAcc.status !== 200 || lists.actsByAcc.body.items.length === 0) && !JSON.stringify(lists.dup).includes(sum.X), { a: lists.accounts.items.length, c: lists.contacts.items.length, o: [lists.oppsByAcc.status, lists.oppsByAcc.body?.items?.length], v: [lists.actsByAcc.status, lists.actsByAcc.body?.items?.length], dup: lists.dup });
// 쓰기·연결 시도
const wr = {};
wr.patchAcc = await mgrB.patch(`/accounts/${sum.X}`, { name: 'B가 바꿈' }, { ifMatch: accA.etag });
wr.archiveAcc = await mgrB.post(`/accounts/${sum.X}/actions/archive`, {}, { ifMatch: accA.etag });
wr.transferAcc = await mgrB.post(`/accounts/${sum.X}/actions/transfer`, { ownerUserId: st.mgrB }, { ifMatch: accA.etag });
wr.patchCon = await mgrB.patch(`/contacts/${sum.C}`, { name: 'B' }, { ifMatch: conA.etag });
wr.patchOpp = await mgrB.patch(`/opportunities/${sum.O}`, { name: 'B' }, { ifMatch: oppA.etag });
wr.contactUnderA = await mgrB.post('/contacts', { accountId: sum.X, name: 'B담당' });
wr.oppUnderA = await mgrB.post('/opportunities', { accountId: sum.X, name: 'B기회' });
wr.actOnA = await mgrB.post('/activities', { activityType: 'NOTE', subject: 'B', body: 'B', accountId: sum.X });
wr.taskOnA = await mgrB.post('/tasks', { title: 'B', opportunityId: sum.O });
wr.quoteOnA = await mgrB.post('/quotations', { opportunityId: sum.O, validUntil: '2027-01-31' });
wr.ownerA = await mgrB.post('/accounts', { name: `B소유자A ${n}`, ownerUserId: '01a26d8b-6557-7613-83ea-e35bdd3600b5' });
wr.userA = await adminB.get(`/admin/users/${st.rep2}`);
wr.patchUserA = await adminB.patch(`/admin/users/${st.rep2}`, { displayName: 'B가 바꿈' }, { ifMatch: '"1"' });
wr.deactUserA = await adminB.post(`/admin/users/${st.rep2}/actions/deactivate`, {}, { ifMatch: '"1"' });
wr.rolesUserA = await adminB.put(`/admin/users/${st.rep2}/roles`, { roles: ['ADMIN'] }, { ifMatch: '"1"' });
wr.prodA = await adminB.patch(`/products/${st.productId}`, { name: 'B' }, { ifMatch: '"1"' });
const wrs = Object.fromEntries(Object.entries(wr).map(([k, r]) => [k, `${r.status}${r.body?.code ? ' ' + r.body.code : ''}`]));
check('B-write', 'B 사용자의 A 레코드 수정·보관·이관·하위 생성·연결·사용자 관리 모두 2xx 아님', Object.values(wr).every((r) => r.status >= 400), wrs);
note('B-write-codes', wrs);
const accA2 = await rep1.get(`/accounts/${sum.X}`);
const oppA2 = await rep1.get(`/opportunities/${sum.O}`);
const rep2u = await adminA.get(`/admin/users/${st.rep2}`);
check('B-nochange', 'A 고객·기회 version, A 사용자 표시명·역할·상태 그대로', accA2.body.version === accA.body.version && oppA2.body.version === oppA.body.version && rep2u.body.displayName === 'QA2 rep2' && JSON.stringify(rep2u.body.roles) === '["SALES_REP"]' && rep2u.body.status === 'ACTIVE', { acc: [accA.body.version, accA2.body.version], opp: [oppA.body.version, oppA2.body.version], user: [rep2u.body.displayName, rep2u.body.roles, rep2u.body.status] });
// 같은 등록번호는 기업마다 독립
const regA = accA.body.registrationNo;
const bSame = await repB.post('/accounts', { name: `B동일번호 ${n}`, registrationNo: regA, registrationType: 'BRN', jurisdiction: 'KR' });
check('B-dup-independent', 'B에서 A 고객과 같은 등록번호 등록 201(기업 간 중복 판정·노출 없음)', bSame.status === 201, [bSame.status, bSame.body?.code, regA]);
// 반대 방향: A 사용자가 B 레코드
const accB = bSame.body.id;
const rev = { rep1: (await rep1.get(`/accounts/${accB}`)).status, mgr: (await mgr.get(`/accounts/${accB}`)).status, adminA: (await adminA.get(`/accounts/${accB}`)).status, op: (await op.get(`/accounts/${accB}`)).status };
check('B-reverse', 'A의 4역할 모두 B 고객 단건 404', Object.values(rev).every((x) => x === 404), rev);
const audB = await adminB.get(`/audit-logs?entityId=${sum.X}`);
const audB2 = await adminB.get('/audit-logs?limit=200');
check('B-audit', 'B 관리자 감사 조회에 A 엔터티 0건', audB.status === 200 && audB.body.items.length === 0 && !JSON.stringify(audB2.body).includes(sum.X) && !JSON.stringify(audB2.body).includes(st.companyA), { byId: audB.body.items?.length, total: audB2.body.items?.length });
const repB2 = await mgrB.get('/reports/pipeline-summary');
check('B-report', 'B 집계에 A 기회 금액(5,000,000) 없음', repB2.status === 200 && !JSON.stringify(repB2.body).includes('5000000'), repB2.body);
const intB = await adminB.get('/integration/requests');
check('B-int', 'B 관리자(연동 권한 없음) 연동 목록 403', intB.status === 403, intB.status);

// ================================================================ C. CSRF·Origin·로그아웃
const noCsrf = await rep1.post('/accounts', { name: `csrf ${n}` }, { noCsrf: true });
check('C-csrf', '상태 변경 요청에 X-CSRF-Token 없으면 403 CSRF_FAILED', noCsrf.status === 403 && noCsrf.body.code === 'CSRF_FAILED', [noCsrf.status, noCsrf.body?.code]);
const badCsrf = client('rep1-badcsrf');
badCsrf.setCookie(rep1.getCookie());
const bc = await badCsrf.req('POST', '/accounts', { name: `csrf2 ${n}` }, {});
check('C-csrf2', '쿠키만 있고 CSRF 토큰 없는 다른 클라이언트도 403', bc.status === 403, [bc.status, bc.body?.code]);
const evil = client('evil-origin');
const ev = await evil.req('POST', '/auth/login', { email: 'sales-rep@example.invalid', password: s.DEV_PW }, { origin: 'http://evil.example' });
check('C-origin', '다른 출처(Origin) 로그인 → 거부', ev.status === 403 && !ev.body?.csrfToken, [ev.status, ev.body?.code]);
const anon = client('anon');
const an = await anon.get('/auth/me');
const an2 = await anon.get('/accounts');
check('C-anon', '세션 없이 /auth/me·/accounts → 401', an.status === 401 && an2.status === 401, [an.status, an2.status]);
const tmp = await login('rep1-tmp', 'sales-rep@example.invalid', s.DEV_PW);
const saved = tmp.getCookie();
const lo = await tmp.post('/auth/logout', {});
const reuse = client('reuse');
reuse.setCookie(saved);
const ru = await reuse.get('/auth/me');
check('C-logout', '로그아웃 후 같은 세션 쿠키 재사용 → 401', [200, 204].includes(lo.status) && ru.status === 401, [lo.status, ru.status]);
// 사용자 비활성화·역할 변경 시 세션
const tu = await adminA.post('/admin/users', { email: `qa2-sess-${n}@example.invalid`, displayName: 'QA2 세션', password: s.DEV_PW, roles: ['SALES_REP'] });
const tc = await login('sess', `qa2-sess-${n}@example.invalid`, s.DEV_PW);
const before = await tc.get('/accounts');
const ro = await adminA.put(`/admin/users/${tu.body.id}/roles`, { roles: ['SALES_MANAGER'] }, { ifMatch: tu.etag });
const afterRole = await tc.get('/auth/me');
check('C-role-change', '역할 변경 후 기존 세션 401(재로그인 필요)', before.status === 200 && ro.status === 200 && afterRole.status === 401, [before.status, ro.status, afterRole.status]);
const tc2 = await login('sess2', `qa2-sess-${n}@example.invalid`, s.DEV_PW);
const me2 = await tc2.get('/auth/me');
const de = await adminA.post(`/admin/users/${tu.body.id}/actions/deactivate`, {}, { ifMatch: ro.etag });
const afterDe = await tc2.get('/accounts');
const relog = client('sess3');
const rl = await relog.login(`qa2-sess-${n}@example.invalid`, s.DEV_PW);
check('C-deactivate', '비활성화 후 기존 세션 401·재로그인 401', me2.status === 200 && de.status === 200 && afterDe.status === 401 && rl.status === 401, [me2.status, de.status, de.body?.code, afterDe.status, rl.status, rl.body?.code]);

// ================================================================ D. 민감 정보 가림 (감사·증빙·연락처, 중첩)
const EVID = `QA2-EVID-SECRET-${n}`;
const MAIL2 = `secret${n}@example.invalid`;
const PHONE2 = `010-9${n.slice(0, 3)}-${n.slice(3, 7)}`;
const conNow = await rep1.get(`/contacts/${sum.C}`);
const cu = await rep1.patch(`/contacts/${sum.C}`, { businessEmail: MAIL2, businessPhone: PHONE2 }, { ifMatch: conNow.etag });
const accNow = await rep1.get(`/accounts/${sum.X}`);
const au = await rep1.patch(`/accounts/${sum.X}`, { phone: PHONE2, addresses: [{ type: 'SHIPPING', line1: '비밀로 9', city: '부산', country: 'KR', isDefault: true }] }, { ifMatch: accNow.etag });
const ld = await rep1.post('/leads', { companyName: `QA2마스킹 ${n}`, contactName: '리드', email: MAIL2, phone: PHONE2 });
// 견적: 작성 → 제출 → 승인 → 발송 → 수락(증빙 참조)
const qn = await rep1.post('/quotations', { opportunityId: sum.O, contactId: sum.C, validUntil: '2027-01-31', lines: [{ productId: st.productId, quantity: '1', unitPrice: '1000' }] });
const QID = qn.body.id ?? sum.Q;
let r = await rep1.get(`/quotations/${QID}/revisions/1`);
const sub = await rep1.post(`/quotations/${QID}/revisions/1/actions/submit`, {}, { ifMatch: r.etag, idem: randomUUID() });
r = await mgr.get(`/quotations/${QID}/revisions/1`);
const ap = await mgr.post(`/quotations/${QID}/revisions/1/actions/approve`, {}, { ifMatch: r.etag, idem: randomUUID() });
r = await rep1.get(`/quotations/${QID}/revisions/1`);
const se = await rep1.post(`/quotations/${QID}/revisions/1/actions/send`, { channel: 'EMAIL' }, { ifMatch: r.etag, idem: randomUUID() });
r = await rep1.get(`/quotations/${QID}/revisions/1`);
const ac = await rep1.post(`/quotations/${QID}/revisions/1/actions/accept`, { contactId: sum.C, channel: 'PURCHASE_ORDER', customerAcceptedAt: new Date(Date.now() - 60000).toISOString(), evidenceRef: EVID }, { ifMatch: r.etag, idem: randomUUID() });
check('D-setup', '연락처 수정·주소 교체·Lead·견적 제출→승인→발송→수락 성공', [cu, au, ld, qn, sub, ap, se, ac].every((x) => x.status < 300), [cu, au, ld, qn, sub, ap, se, ac].map((x) => `${x.status}${x.body?.code ? ' ' + x.body.code : ''}`));
const ownerView = await rep1.get(`/quotations/${QID}/revisions/1`);
const mgrView = await mgr.get(`/quotations/${QID}/revisions/1`);
check('D-evidence-owner', '증빙 참조: 소유자·영업 관리자(quotation.evidence.read) 조회에는 보임', JSON.stringify(ownerView.body).includes(EVID) && JSON.stringify(mgrView.body).includes(EVID), [JSON.stringify(ownerView.body).includes(EVID), JSON.stringify(mgrView.body).includes(EVID)]);
const r2q = await rep2.get(`/quotations/${QID}/revisions/1`);
check('D-evidence-rep2', '다른 영업 담당자 증빙 포함 개정 404', r2q.status === 404, r2q.status);
// 감사 조회: 증빙·연락처 값 가림(중첩 포함)
const auds = [];
for (const id of [sum.C, sum.X, ld.body.id, QID, ownerView.body.id].filter(Boolean)) {
  const a = await adminA.get(`/audit-logs?entityId=${id}&limit=200`);
  auds.push(a);
}
const aAll = await adminA.get('/audit-logs?limit=200');
const blob = JSON.stringify([auds.map((a) => a.body), aAll.body]);
const leaks = [EVID, MAIL2, PHONE2, '비밀로 9', s.DEV_PW, s.ADMIN_PW].filter((v) => blob.includes(v));
check('D-audit-mask', '감사 조회 응답에 증빙 참조·업무 이메일·전화(중첩 주소 포함 확인)·비밀번호 원문 없음', leaks.length === 0 && auds.every((a) => a.status === 200), { leaks: leaks.map((l) => (l === s.DEV_PW || l === s.ADMIN_PW ? '<password>' : l)), counts: auds.map((a) => a.body.items?.length) });
const masked = (blob.match(/\*\*\*/g) ?? []).length;
check('D-audit-masked-present', '감사 응답에 *** 가림 표식 존재(값이 빠진 것이 아니라 가려짐)', masked > 0, masked);
note('D-audit-sample', auds.map((a) => (a.body.items ?? []).slice(0, 3)));
// 주소(중첩 list)는 가림 대상인가 — 관측 기록
check('D-address-observe', '감사 응답의 주소 line1 원문 노출 여부 관측(가림 목록: email·phone·mobile·evidence·hash)', true, { addressLine1Visible: blob.includes('비밀로 9') });
// 연동 운영자: 연동 요청 상세에 증빙 참조 없음
const ilist = await op.get(`/integration/requests?limit=50`);
const mine = (ilist.body.items ?? []).find((i) => JSON.stringify(i).includes(QID)) ?? (ilist.body.items ?? [])[0];
const idet = mine ? await op.get(`/integration/requests/${mine.id}`) : { status: 0, body: null };
check('D-int-evidence', '연동 운영자 연동 요청 목록·상세에 증빙 참조·연락처 원문 없음', idet.status === 200 && ![EVID, MAIL2, PHONE2].some((v) => JSON.stringify([ilist.body, idet.body]).includes(v)), { status: idet.status, found: !!mine });
// SUMMARY 경로로 새 연락처가 보이는 것은 설계(업무 이메일·전화 공유) — 관측
const r2c = await rep2.get(`/contacts/${sum.C}`);
check('D-summary-contact', 'SUMMARY 담당자에는 업무 이메일·전화만(D-11 허용), 직함·소유자 없음', JSON.stringify(keys(r2c.body)) === JSON.stringify(['accessLevel', 'businessEmail', 'businessPhone', 'id', 'name']), keys(r2c.body));
summary();
console.log(JSON.stringify({ EVID_TAG: `QA2-EVID-SECRET-${n}`, MAIL2, PHONE2 }));
