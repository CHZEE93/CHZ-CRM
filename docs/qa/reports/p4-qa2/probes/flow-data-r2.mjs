// r2 재실행용 데이터: live-admin-flow는 본인 검색어 'ci-admin'을 고정으로 쓰고(CI 관리자 이메일), live-dashboard-flow는
// rep2에게 견적과 이번 달(12월) 예상 수주일 기회가 있다고 가정한다. 제품 상태와 무관한 시험 전제를 맞춘다.
import { readFileSync } from 'node:fs';
import { client, secrets } from './lib.mjs';
const s = secrets();
const st = JSON.parse(readFileSync(process.env.QA2_STATE, 'utf8'));
const a = client('adminA');
await a.login('qa2-admin-a@example.invalid', s.ADMIN_PW);
const u = await a.post('/admin/users', { email: 'qa2-ci-admin@example.invalid', displayName: 'QA2 ci-admin', password: s.DEV_PW, roles: ['ADMIN'] });
console.log('ci-admin', u.status, u.body?.code ?? '');
const r2 = client('rep2');
await r2.login('qa2-rep2@example.invalid', s.DEV_PW);
const acc = await r2.post('/accounts', { name: `QA2 rep2 고객 ${Date.now() % 100000}`, duplicateOverrideReason: 'QA 시험 데이터' });
const opp = await r2.post('/opportunities', { accountId: acc.body.id, name: 'QA2 rep2 12월 기회', expectedAmount: { currency: 'KRW', amount: '3000000' }, expectedCloseDate: '2026-12-20' });
const q = await r2.post('/quotations', { opportunityId: opp.body.id, validUntil: '2027-01-31', lines: [{ productId: st.productId, quantity: '1', unitPrice: '1000' }] });
console.log('rep2 data', acc.status, opp.status, q.status, q.body?.code ?? '');
