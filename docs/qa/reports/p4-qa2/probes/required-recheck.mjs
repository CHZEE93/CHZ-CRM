// 필수 시나리오 중 수치·중복·충돌 3건을 현재 SHA에서 직접 재확인: #5 세금·반올림, #10 수락 재전송 → 같은 ERP 요청 1건, #11 동시 수정 412.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { client, secrets, check, summary } from './lib.mjs';

const s = secrets();
const st = JSON.parse(readFileSync(process.env.QA2_STATE, 'utf8'));
const sum = JSON.parse(readFileSync(process.env.QA2_STATE.replace('.json', '-summary.json'), 'utf8'));
const d3 = readFileSync(process.env.QA2_D3LOG, 'utf8').trim().split('\n').map(JSON.parse).find((l) => l.path?.endsWith('/actions/accept') && l.status === 200);
const login = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status}`); return c; };
const rep1 = await login('rep1', 'sales-rep@example.invalid', s.DEV_PW);
const mgr = await login('mgr', 'sales-manager@example.invalid', s.DEV_PW);
const op = await login('op', 'integration-operator@example.invalid', s.DEV_PW);

// #5: 1.25 × 1,001 × (1 − 10%) = 1,126.125 → 1,126원, 세액 10% 112.6 → 113원, 합계 1,239원 (DE D5, ADR-008 HALF_UP)
const calc = await rep1.post('/quotations/calculate', { lines: [{ productId: st.productId, quantity: '1.25', unitPrice: '1001', discountRate: '10' }] });
const txt = JSON.stringify(calc.body);
check('R5', '계산: 공급가 1126 · 세액 113 · 합계 1239 (KRW, 행별 HALF_UP)', calc.status === 200 && txt.includes('"1126"') && txt.includes('"113"') && txt.includes('"1239"'), calc.body);

// #10: 이미 수락된 개정에 같은 입력 재전송 → 200(새 기록 없음), 다른 입력 → 409 ALREADY_ACCEPTED, 연동 요청 1건 유지
const before = await op.get('/integration/requests?limit=200');
const cntBefore = (before.body.items ?? []).filter((i) => JSON.stringify(i).includes(sum.Q)).length;
const rev = await rep1.get(`/quotations/${sum.Q}/revisions/1`);
const same = await rep1.post(`/quotations/${sum.Q}/revisions/1/actions/accept`, d3.reqBody.evidenceRef === '<redacted>' ? {} : d3.reqBody, { ifMatch: rev.etag, idem: randomUUID() });
const diff = await rep1.post(`/quotations/${sum.Q}/revisions/1/actions/accept`, { ...d3.reqBody, evidenceRef: 'QA2-OTHER-EVIDENCE' }, { ifMatch: rev.etag, idem: randomUUID() });
const after = await op.get('/integration/requests?limit=200');
const cntAfter = (after.body.items ?? []).filter((i) => JSON.stringify(i).includes(sum.Q)).length;
check('R10-same', '같은 수락 입력 재전송 → 200(첫 결과 재사용)', same.status === 200, [same.status, same.body?.code]);
check('R10-diff', '다른 증빙으로 재전송 → 409 ALREADY_ACCEPTED', diff.status === 409 && diff.body.code === 'ALREADY_ACCEPTED', [diff.status, diff.body?.code]);
check('R10-count', '이 견적의 ERP 연동 요청 수 재전송 전후 동일(1건)', cntBefore === 1 && cntAfter === 1, { cntBefore, cntAfter });

// #11: 두 사용자가 같은 version을 읽고 먼저 저장한 쪽만 성공, 나중 저장은 412 VERSION_CONFLICT, 재조회 값은 먼저 저장한 값
const acc = await rep1.post('/accounts', { name: `QA2 동시 ${Date.now() % 100000}`, duplicateOverrideReason: 'QA 시험 데이터' });
const v1r = await rep1.get(`/accounts/${acc.body.id}`);
const v1m = await mgr.get(`/accounts/${acc.body.id}`);
const w1 = await rep1.patch(`/accounts/${acc.body.id}`, { phone: '02-111-1111' }, { ifMatch: v1r.etag });
const w2 = await mgr.patch(`/accounts/${acc.body.id}`, { phone: '02-222-2222' }, { ifMatch: v1m.etag });
const fin = await mgr.get(`/accounts/${acc.body.id}`);
const noIfMatch = await mgr.patch(`/accounts/${acc.body.id}`, { phone: '02-333-3333' });
check('R11', '같은 v1에서 rep1 저장 200, 영업 관리자 저장 412 VERSION_CONFLICT, 재조회 = rep1 값', w1.status === 200 && w2.status === 412 && w2.body.code === 'VERSION_CONFLICT' && fin.body.phone === '02-111-1111', [w1.status, w2.status, w2.body?.code, fin.body.phone]);
check('R11-428', 'If-Match 없는 수정 → 428', noIfMatch.status === 428, [noIfMatch.status, noIfMatch.body?.code]);
summary();
