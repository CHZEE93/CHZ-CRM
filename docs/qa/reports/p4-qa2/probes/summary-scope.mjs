// 범위 1 — SUMMARY 권한: 다른 담당자(rep2)·연동 운영자(op)·영업 관리자(mgr)가 rep1 소유 고객·담당자·기회·하위 레코드를 볼 때
// 노출 필드와 허용/거부 행위. 기대값 근거: api-conventions §3.2·§5(D-11), architecture §6.3(하위 레코드 규칙), FR G1·역할표.
import { readFileSync, writeFileSync } from 'node:fs';
import { client, secrets, check, summary, keys, rnd, brn, note } from './lib.mjs';

const s = secrets();
const st = JSON.parse(readFileSync(process.env.QA2_STATE, 'utf8'));
const login = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status}`); return c; };
const rep1 = await login('rep1', 'sales-rep@example.invalid', s.DEV_PW);
const rep2 = await login('rep2', 'qa2-rep2@example.invalid', s.DEV_PW);
const mgr = await login('mgr', 'sales-manager@example.invalid', s.DEV_PW);
const op = await login('op', 'integration-operator@example.invalid', s.DEV_PW);
const adminA = await login('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);

const n = rnd();
const NAME = `QA2요약${n.slice(0, 5)}`;
// ---- rep1 소유 데이터
const acc = await rep1.post('/accounts', { name: NAME, registrationNo: brn(n), registrationType: 'BRN', jurisdiction: 'KR', phone: '02-555-0101', websiteDomain: `qa2-${n}.example`, addresses: [{ type: 'BILLING', line1: '가상로 1', city: '서울', country: 'KR', isDefault: true }], duplicateOverrideReason: 'QA 시험 데이터(유사 이름)' });
check('SETUP-1', 'rep1 고객 생성 201', acc.status === 201, acc.status);
const X = acc.body.id;
const con = await rep1.post('/contacts', { accountId: X, name: '요약담당', businessEmail: `c${n}@example.invalid`, businessPhone: '010-0000-0101', jobTitle: '구매팀장' });
const C = con.body.id;
const opp = await rep1.post('/opportunities', { accountId: X, name: `QA2기회${n.slice(0, 4)}`, expectedAmount: { currency: 'KRW', amount: '5000000' }, expectedCloseDate: '2027-01-31', primaryContactId: C });
const O = opp.body.id;
const lead = await rep1.post('/leads', { companyName: `QA2리드${n.slice(0, 4)}`, contactName: '리드담당', email: `l${n}@example.invalid`, phone: '010-1111-0101' });
const L = lead.body.id;
const act = await rep1.post('/activities', { activityType: 'CALL', subject: 'QA2 통화', body: '비공개 메모', accountId: X, opportunityId: O, contactId: C });
const A1 = act.body.id;
const task = await rep1.post('/tasks', { title: 'QA2 할일', description: '비공개 설명', opportunityId: O, dueDate: '2027-01-15' });
const T = task.body.id;
const q = await rep1.post('/quotations', { opportunityId: O, contactId: C, validUntil: '2027-01-31', lines: [{ productId: st.productId, quantity: '2', unitPrice: '1000' }] });
const Q = q.body.id;
check('SETUP-2', 'rep1 담당자·기회·Lead·활동·Task·견적 생성 201', [con, opp, lead, act, task, q].every((r) => r.status === 201), [con, opp, lead, act, task, q].map((r) => [r.status, r.body?.code]));
const accFull = await rep1.get(`/accounts/${X}`);
const conFull = await rep1.get(`/contacts/${C}`);
const oppFull = await rep1.get(`/opportunities/${O}`);
note('ids', { X, C, O, L, A1, T, Q });

// ---- rep2 (같은 기업 다른 영업 담당자) — 고객·담당자 SUMMARY
const ACC_SUM = ['accessLevel', 'accountNumber', 'id', 'name', 'status'];
const CON_SUM = ['accessLevel', 'businessEmail', 'businessPhone', 'id', 'name'];
const r1 = await rep2.get(`/accounts/${X}`);
check('S1-1', 'rep2 고객 단건 = SUMMARY 5필드만, ETag 없음', r1.status === 200 && JSON.stringify(keys(r1.body)) === JSON.stringify(ACC_SUM) && r1.body.accessLevel === 'SUMMARY' && !r1.etag, { status: r1.status, keys: keys(r1.body), etag: r1.etag });
const blob1 = JSON.stringify(r1.body);
check('S1-2', 'rep2 고객 단건에 등록번호·전화·도메인·주소·소유자 값 없음', !blob1.includes(n.slice(0, 5) + '0') && !blob1.includes('02-555-0101') && !blob1.includes('example') && !blob1.includes('가상로') && !blob1.includes('ownerUser'), blob1);
const r2 = await rep2.get(`/accounts?q=${encodeURIComponent(NAME)}`);
check('S1-3', 'rep2 고객 목록·검색 항목도 SUMMARY 5필드', r2.status === 200 && r2.body.items.length === 1 && JSON.stringify(keys(r2.body.items[0])) === JSON.stringify(ACC_SUM), r2.body);
const r3 = await rep2.get(`/contacts/${C}`);
check('S1-4', 'rep2 담당자 단건 = SUMMARY 5필드(직함·소유자 없음), ETag 없음', r3.status === 200 && JSON.stringify(keys(r3.body)) === JSON.stringify(CON_SUM) && !r3.etag && !JSON.stringify(r3.body).includes('구매팀장'), { keys: keys(r3.body), etag: r3.etag });
const r4 = await rep2.get(`/contacts?accountId=${X}`);
check('S1-5', 'rep2 담당자 목록 항목 SUMMARY', r4.status === 200 && r4.body.items.length === 1 && JSON.stringify(keys(r4.body.items[0])) === JSON.stringify(CON_SUM), r4.body);
const r5 = await rep2.get(`/accounts/duplicate-candidates?registrationNo=${encodeURIComponent(brn(n))}&registrationType=BRN&jurisdiction=KR`);
check('S1-6', 'rep2 중복 확인에서 활성 타 소유 고객은 SUMMARY 형태로만', r5.status === 200 && !JSON.stringify(r5.body).includes('02-555-0101'), { status: r5.status, body: r5.body });

// 행위 — 고객·담당자
const a1 = await rep2.patch(`/accounts/${X}`, { name: 'rep2변경' }, { ifMatch: accFull.etag });
check('S2-1', 'rep2 고객 수정 → 404(존재 비노출)', a1.status === 404, [a1.status, a1.body?.code]);
const a2 = await rep2.post(`/accounts/${X}/actions/archive`, {}, { ifMatch: accFull.etag });
check('S2-2', 'rep2 고객 보관 → 404', a2.status === 404, [a2.status, a2.body?.code]);
const a3 = await rep2.post(`/accounts/${X}/actions/transfer`, { ownerUserId: st.rep2 }, { ifMatch: accFull.etag });
check('S2-3', 'rep2 고객 이관 → 403(권한 없음)', a3.status === 403, [a3.status, a3.body?.code]);
const a4 = await rep2.post(`/accounts/${X}/actions/reactivate`, { reason: 'x' }, { ifMatch: accFull.etag });
check('S2-4', 'rep2 고객 재활성화 → 403', a4.status === 403, [a4.status, a4.body?.code]);
const c1 = await rep2.patch(`/contacts/${C}`, { jobTitle: '변경' }, { ifMatch: conFull.etag });
check('S2-5', 'rep2 담당자 수정 → 404', c1.status === 404, [c1.status, c1.body?.code]);
const c2 = await rep2.post(`/contacts/${C}/actions/deactivate`, { reason: 'x' }, { ifMatch: conFull.etag });
check('S2-6', 'rep2 담당자 비활성화 → 404', c2.status === 404, [c2.status, c2.body?.code]);
const c3 = await rep2.post(`/contacts/${C}/actions/transfer`, { ownerUserId: st.rep2 }, { ifMatch: conFull.etag });
check('S2-7', 'rep2 담당자 이관 → 403', c3.status === 403, [c3.status, c3.body?.code]);
const accAfter = await rep1.get(`/accounts/${X}`);
const conAfter = await rep1.get(`/contacts/${C}`);
check('S2-8', '거부 후 rep1 고객·담당자 version·값 그대로', accAfter.body.version === accFull.body.version && accAfter.body.name === NAME && accAfter.body.status === 'ACTIVE' && conAfter.body.version === conFull.body.version && conAfter.body.jobTitle === '구매팀장', { a: [accFull.body.version, accAfter.body.version], c: [conFull.body.version, conAfter.body.version] });

// 행위 — 하위 레코드(기회·견적·활동·Task·Lead): OWN 전용, 범위 밖 404
const o1 = await rep2.get(`/opportunities/${O}`);
check('S3-1', 'rep2 타 소유 기회 단건 → 404', o1.status === 404, o1.status);
const o2 = await rep2.get(`/opportunities?accountId=${X}`);
check('S3-2', 'rep2 기회 목록(고객 필터)에 rep1 기회 없음', o2.status === 200 && !o2.body.items.some((i) => i.id === O), o2.body.total);
const o3 = await rep2.patch(`/opportunities/${O}`, { name: 'x' }, { ifMatch: oppFull.etag });
const o4 = await rep2.post(`/opportunities/${O}/actions/change-stage`, { stageId: oppFull.body.stage?.id ?? oppFull.body.stageId }, { ifMatch: oppFull.etag });
const lr = await rep2.get('/lookups/code-sets/LOSS_REASON/values');
const lossId = (lr.body.items ?? lr.body)[0]?.id;
const o5 = await rep2.post(`/opportunities/${O}/actions/lose`, { lossReasonCode: lossId, note: 'qa2' }, { ifMatch: oppFull.etag });
const o6 = await rep2.get(`/opportunities/${O}/stage-history`);
check('S3-3', 'rep2 기회 수정·단계 이동·Lost·단계 이력 → 모두 404', [o3, o4, o5, o6].every((r) => r.status === 404), [o3, o4, o5, o6].map((r) => r.status));
const q1 = await rep2.get(`/quotations/${Q}`);
const q2 = await rep2.get(`/quotations?opportunityId=${O}`);
const q3 = await rep2.get(`/quotations/${Q}/revisions/1`);
const q4 = await rep2.post(`/quotations/${Q}/revisions/1/actions/submit`, {}, { ifMatch: '"1"' });
check('S3-4', 'rep2 견적 단건·개정·제출 404, 목록 0건', q1.status === 404 && q3.status === 404 && q4.status === 404 && q2.status === 200 && q2.body.items.length === 0, [q1.status, q2.status, q2.body?.total, q3.status, q4.status]);
const t1 = await rep2.get(`/tasks/${T}`);
const t2 = await rep2.get(`/tasks?opportunityId=${O}`);
const t3 = await rep2.post(`/tasks/${T}/actions/complete`, {}, { ifMatch: task.etag });
check('S3-5', 'rep2 Task 단건·완료 404, 목록 0건', t1.status === 404 && t3.status === 404 && t2.status === 200 && !t2.body.items.some((i) => i.id === T), [t1.status, t2.status, t3.status]);
const v1 = await rep2.get(`/activities/${A1}`);
const v2 = await rep2.get(`/activities?accountId=${X}`);
check('S3-6', 'rep2 활동 단건 404, 공유 고객 경유 목록에 rep1 활동 없음(V-06)', v1.status === 404 && v2.status === 200 && !v2.body.items.some((i) => i.id === A1), [v1.status, v2.status, v2.body?.total]);
const l1 = await rep2.get(`/leads/${L}`);
check('S3-7', 'rep2 타 소유 Lead 404', l1.status === 404, l1.status);

// 연결(허용): rep2가 자기 기회·활동을 공유 고객에 연결
const lk1 = await rep2.post('/opportunities', { accountId: X, name: `rep2연결${n.slice(0, 4)}` });
check('S4-1', 'rep2 공유 고객에 자기 기회 연결 생성 201·소유자 rep2', lk1.status === 201 && (lk1.body.owner?.id ?? lk1.body.ownerUserId) === st.rep2, [lk1.status, lk1.body?.code, lk1.body?.owner]);
const lk2 = await rep2.post('/activities', { activityType: 'NOTE', subject: 'rep2 메모', body: 'rep2 메모 본문', accountId: X });
check('S4-2', 'rep2 공유 고객에 자기 활동 연결 201', lk2.status === 201, [lk2.status, lk2.body?.code]);
const lk3 = await rep2.post('/contacts', { accountId: X, name: 'rep2가만든담당', businessEmail: `r2${n}@example.invalid` });
note('S4-3-observed', { status: lk3.status, code: lk3.body?.code, owner: lk3.body?.owner });
check('S4-3', 'rep2가 타 소유 고객 아래 담당자 생성 — 관측값 기록(문서에 명시 기대 없음)', true, [lk3.status, lk3.body?.code]);
const lk4 = await rep2.post('/opportunities', { accountId: X, name: 'x', primaryContactId: C });
check('S4-4', 'rep2 기회에 공유 담당자(SUMMARY) 연결 — 관측값 기록', true, [lk4.status, lk4.body?.code]);
note('S4-4-observed', { status: lk4.status, code: lk4.body?.code });
const rv1 = await rep1.get(`/opportunities/${lk1.body.id}`);
check('S4-5', 'rep1은 rep2가 연결한 기회를 볼 수 없음 404', rv1.status === 404, rv1.status);
const acc1b = await rep1.get(`/accounts/${X}`);
check('S4-6', 'rep1 고객 relatedCounts는 rep1 범위만(openOpportunities=1)', acc1b.body.relatedCounts?.openOpportunities === 1, acc1b.body.relatedCounts);

// 보관 고객은 소유자·관리 권한자만
const acc2 = await rep1.post('/accounts', { name: `${NAME}보관`, phone: '02-1', duplicateOverrideReason: 'QA 시험 데이터' });
const ar = await rep1.post(`/accounts/${acc2.body.id}/actions/archive`, {}, { ifMatch: acc2.etag });
const av = await rep2.get(`/accounts/${acc2.body.id}`);
const avl = await rep2.get(`/accounts?q=${encodeURIComponent(NAME + '보관')}&status=ARCHIVED`);
check('S5-1', '보관 고객은 rep2에게 404·목록 미노출', ar.status === 200 && av.status === 404 && (avl.status !== 200 || avl.body.items.length === 0), [ar.status, av.status, avl.status, avl.body?.items?.length]);

// 집계: rep2 보고서에 rep1 기회 금액 미포함
const rp = await rep2.get('/reports/pipeline-summary');
check('S6-1', 'rep2 파이프라인 집계에 rep1 기회(5,000,000) 미포함', rp.status === 200 && !JSON.stringify(rp.body).includes('5000000'), rp.body);

// 연동 운영자(S): 고객·담당자 SUMMARY, 영업 레코드 403, 쓰기 403
const p1 = await op.get(`/accounts/${X}`);
const p2 = await op.get(`/contacts/${C}`);
check('S7-1', '연동 운영자 고객·담당자 단건 SUMMARY', p1.status === 200 && p1.body.accessLevel === 'SUMMARY' && JSON.stringify(keys(p1.body)) === JSON.stringify(ACC_SUM) && p2.status === 200 && JSON.stringify(keys(p2.body)) === JSON.stringify(CON_SUM), [p1.status, keys(p1.body), p2.status, keys(p2.body)]);
const p3 = await op.patch(`/accounts/${X}`, { name: 'op' }, { ifMatch: accFull.etag });
const p4 = await op.get(`/opportunities/${O}`);
const p5 = await op.get(`/quotations/${Q}`);
const p6 = await op.post('/accounts', { name: 'op 생성' });
check('S7-2', '연동 운영자 고객 수정·생성 403, 기회·견적 조회 403', [p3, p4, p5, p6].every((r) => r.status === 403), [p3, p4, p5, p6].map((r) => r.status));

// 영업 관리자(C): FULL
const m1 = await mgr.get(`/accounts/${X}`);
const m2 = await mgr.get(`/contacts/${C}`);
const m3 = await mgr.get(`/opportunities/${O}`);
check('S8-1', '영업 관리자 고객·담당자·기회 FULL(전화·직함 포함, ETag 있음)', m1.body.accessLevel === 'FULL' && m1.body.phone === '02-555-0101' && m1.etag && m2.body.jobTitle === '구매팀장' && m3.status === 200, [m1.body.accessLevel, m1.body.phone, m2.body.jobTitle, m3.status]);
// 운영 관리자(C on account, 영업 레코드 없음)
const d1 = await adminA.get(`/accounts/${X}`);
const d2 = await adminA.get(`/opportunities/${O}`);
check('S8-2', '운영 관리자 고객 FULL·relatedCounts 영업 키 null, 기회 403', d1.body.accessLevel === 'FULL' && d1.body.relatedCounts?.openOpportunities === null && d2.status === 403, [d1.body.accessLevel, d1.body.relatedCounts, d2.status]);

writeFileSync(process.env.QA2_STATE.replace('.json', '-summary.json'), JSON.stringify({ X, C, O, L, A1, T, Q, NAME, n, rep2Opp: lk1.body.id }, null, 2));
summary();
