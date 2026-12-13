// 사용자 추가(관리자 화면과 같은 API): A에 영업 담당자 2, B에 영업 담당자. A 관리자가 품목 1개.
import { writeFileSync } from 'node:fs';
import { client, secrets, rnd } from './lib.mjs';

const s = secrets();
const state = {};
const adminA = client('adminA');
console.log('adminA login', (await adminA.login('qa2-admin-a@example.invalid', s.ADMIN_PW)).status);
const adminB = client('adminB');
console.log('adminB login', (await adminB.login('qa2-admin-b@example.invalid', s.ADMIN_PW)).status);

for (const [who, admin, email, roles] of [
  ['rep2', adminA, 'qa2-rep2@example.invalid', ['SALES_REP']],
  ['repB', adminB, 'qa2-rep-b@example.invalid', ['SALES_REP']],
  ['mgrB', adminB, 'qa2-mgr-b@example.invalid', ['SALES_MANAGER']],
]) {
  const r = await admin.post('/admin/users', { email, displayName: `QA2 ${who}`, password: s.DEV_PW, roles });
  console.log('create', who, r.status, r.body?.id ?? r.body?.code);
  state[who] = r.body?.id;
}
const uoms = await adminA.get('/lookups/units-of-measure');
const taxes = await adminA.get('/lookups/tax-rates');
const uom = (uoms.body.items ?? uoms.body)[0];
const tax = (taxes.body.items ?? taxes.body)[0];
const p = await adminA.post('/products', { code: `QA2-${rnd().slice(0, 5)}`, name: 'QA2 품목', type: 'GOODS', uomId: uom.id, basePrice: '1000', defaultTaxRateId: tax.id });
console.log('product', p.status, p.body?.id ?? JSON.stringify(p.body).slice(0, 300));
state.productId = p.body?.id;
const me = await adminA.get('/auth/me');
state.companyA = me.body?.company?.id ?? me.body?.companyId;
const meB = await adminB.get('/auth/me');
state.companyB = meB.body?.company?.id ?? meB.body?.companyId;
writeFileSync(process.env.QA2_STATE, JSON.stringify(state, null, 2));
console.log(state);
