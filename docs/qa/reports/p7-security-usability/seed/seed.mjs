// P7 시나리오 17개의 준비 자료를 한 번에 넣는다. 빈 qa2에서 up.sh up 뒤 한 번. 중간에 멈추면 다시 실행해 이어 간다(만든 id는 .env.qa-state.json).
// 이름 규칙: 시나리오 전용 자료는 `Q<번호>`로 시작하는 계정·역할과 `QA7A-<번호>` 레코드 → 다른 시나리오와 섞이지 않는다.
// 여기서는 판정하지 않는다. 시나리오 실행이 상태를 바꾸는 자료(04·10·13·14의 회차용)는 각 스크립트가 회차마다 새로 만든다.
import { Api, D, closeLead, closeOpp, env, grantsOf, mkLead, mkNote, mkOpp, mkQuote, mkTask, role, roleByCode, save, setActive, setGrants, without } from '../tools/lib.mjs';

const t0 = Date.now();
const once = async (key, fn) => {
  if (D[key] !== undefined) return D[key];
  const v = await fn();
  D[key] = v ?? true;
  save();
  return D[key];
};
/** 서로 기다릴 필요가 없는 것은 6개씩 함께 넣는다 */
const six = async (list, fn) => { for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(fn)); };
const P51 = Array.from({ length: 51 }, (_, i) => i + 1);
const open = (who) => new Api(null, who).open();
const [A, B, M, R1, O] = await Promise.all(['A-ADM1', 'B-ADM', 'A-MGR', 'A-REP1', 'A-OPS'].map(open));
for (const [w, c] of [['A-ADM1', A], ['B-ADM', B], ['A-MGR', M], ['A-REP1', R1], ['A-OPS', O]]) D[`u:${w}`] = c.me.user.id;

// 1. 화면에서 누구인지 가리는 표시 이름
for (const [adm, who, name] of [[A, 'A-ADM1', 'QA7A 관리자하나'], [A, 'A-MGR', 'QA7A 매니저'], [A, 'A-REP1', 'QA7A 담당하나'], [A, 'A-OPS', 'QA7A 연동하나'], [B, 'B-ADM', 'QA7B 관리자']])
  await once(`name:${who}`, async () => {
    const u = await adm.must('GET', `/admin/users/${D[`u:${who}`]}`);
    await adm.must('PATCH', `/admin/users/${u.id}`, { displayName: name }, u.version);
  });

// 2. 역할 복사본(시나리오마다 따로)
const copy = (adm, key, name, code, edit) => once(`role:${key}`, async () => {
  const src = await roleByCode(adm, code);
  const r = await adm.must('POST', '/admin/roles', { name, sourceRoleId: src.id });
  if (edit) await setGrants(adm, r.id, edit(grantsOf(await role(adm, r.id))));
  return { id: r.id, code: r.code, name };
});
await copy(A, 'Q04', 'QA7A 04역할', 'SALES_REP');
await copy(A, 'Q09', 'QA7A 09역할', 'SALES_MANAGER');
await copy(A, 'Q10', 'QA7A 10역할', 'SALES_REP');
await copy(A, 'R11', 'QA7A 11역할', 'SALES_REP');
await copy(A, 'R11b', 'QA7A 11비역할', 'SALES_REP');
await copy(A, 'R11e', 'QA7A 11빈역할', 'SALES_REP'); // 열린 건이 없는 사람만 가진 역할(11-4)
await copy(A, 'R11-51', 'QA7A 11오십일', 'SALES_REP');
await copy(A, 'Q12L', 'QA7A 12리드만', 'SALES_REP', (g) => without(g, 'opportunity'));
await copy(A, 'Q12O', 'QA7A 12기회만', 'SALES_REP', (g) => without(g, 'lead'));
await copy(A, 'Q13', 'QA7A 13재개만', 'SALES_MANAGER', (g) => without(g, 'lead.transfer', 'opportunity.transfer'));
await copy(A, 'Q15', 'QA7A 15역할', 'SALES_REP');
await copy(A, 'Q17', 'QA7A 17역할', 'SALES_REP');
await copy(B, 'B11', 'QA7B 11역할', 'SALES_REP');

// 3. 사용자
const user = (adm, who, name, roles) => once(`u:${who}`, async () => (await adm.must('POST', '/admin/users', { email: `${who.toLowerCase()}@example.invalid`, displayName: name, password: env.QA_FIRST_PASSWORD, roles })).id);
const rc = (k) => D[`role:${k}`].code;
await user(A, 'A-ADM2', 'QA7A 관리자둘', ['ADMIN', 'SALES_REP']);
await user(A, 'A-REP2', 'QA7A 담당둘', ['SALES_REP']);
await user(A, 'A-OPS2', 'QA7A 연동둘', ['INTEGRATION_OPERATOR']);
await user(A, 'A-LOCK', 'QA7A 잠금', ['SALES_REP']);
await user(A, 'A-OFF', 'QA7A 비활성', ['SALES_REP']);
await user(B, 'B-REP', 'QA7B 담당자', ['SALES_REP']);
await user(B, 'B-OPS', 'QA7B 연동', ['INTEGRATION_OPERATOR']);
await user(B, 'B-LOCK', 'QA7B 잠금', ['SALES_REP']);
await user(B, 'B-MGR', 'QA7B 매니저', ['SALES_MANAGER']);
await user(A, 'Q04-T1', 'QA7A 04담당', [rc('Q04')]);
await user(A, 'Q09-T1', 'QA7A 09범위', [rc('Q09')]);
await user(A, 'Q10-T2', 'QA7A 10담당', [rc('Q10')]);
await user(A, 'Q11-T1', 'QA7A 11하나', [rc('R11')]);
await user(A, 'Q11-T2', 'QA7A 11둘', [rc('R11')]);
await user(A, 'Q11-ADM2', 'QA7A 11겸직', [rc('R11'), 'SALES_REP']);
await user(A, 'Q11-T3', 'QA7A 11셋', [rc('R11b')]);
await user(A, 'Q11-E', 'QA7A 11빈손', [rc('R11e')]);
await user(B, 'Q11-B1', 'QA7B 11하나', [rc('B11')]);
await user(A, 'Q12-T1', 'QA7A 12리드', [rc('Q12L')]);
await user(A, 'Q12-T2', 'QA7A 12기회', [rc('Q12O')]);
await user(A, 'Q12-X', 'QA7A 12받는이', ['SALES_REP']); // 12-5에서 비활성·활성을 되풀이
await user(A, 'Q13-REP3', 'QA7A 13퇴사', ['SALES_REP']);
await user(A, 'Q13-T1', 'QA7A 13재개', [rc('Q13')]);
await user(A, 'Q13-X', 'QA7A 13경합', ['SALES_REP']); // 13-5·6에서 비활성·활성을 되풀이
await user(A, 'Q15-T1', 'QA7A 15담당', [rc('Q15')]);
await user(A, 'Q17-T1', 'QA7A 17담당', [rc('Q17')]);
// 51명: 07번과 08번은 표시 이름이 같다
await six(P51, (i) => user(A, `Q11-P${String(i).padStart(2, '0')}`, `QA7A 담당 ${String(i === 8 ? 7 : i).padStart(2, '0')}`, [rc('R11-51')]));

const R2 = await open('A-REP2'), BR = await open('B-REP');
await open('B-OPS').then((c) => (D['u:B-OPS'] = c.me.user.id));

// 4. 두 기업 공통 이름의 고객·품목, 기본 거래
const product = (adm, key, code, name) => once(`p:${key}`, async () => (await adm.must('POST', '/products', { code, name, type: 'GOODS', uomId: (await adm.get('/lookups/units-of-measure')).body.items.find((u) => u.code === 'EA').id, basePrice: '1000.0000', isSellable: true })).id);
await product(A, 'A', 'QA7-SAME', 'QA7A 품목');
await product(B, 'B', 'QA7-SAME', 'QA7B 품목');
await once('map:A', async () => { await O.must('PUT', `/integration/mappings/PRODUCT/${D['p:A']}`, { erpId: 'ERP-I-EA-0001' }, 0); });
const acct = (c, key, name) => once(`acc:${key}`, async () => {
  const id = (await c.must('POST', '/accounts', { name })).id;
  return { id, con: (await c.must('POST', '/contacts', { accountId: id, name: `${name} 연락처` })).id };
});
await acct(R1, 'A', 'QA7 공통고객');
await acct(BR, 'B', 'QA7 공통고객');
await acct(R1, 'R1', 'QA7A 하나고객');
await acct(M, 'M', 'QA7A 엠고객');
await acct(R2, 'R2', 'QA7A 둘고객');
await acct(BR, 'BR', 'QA7B 고객');
const opp = (c, key, acc, name, extra) => once(`opp:${key}`, async () => (await mkOpp(c, D[`acc:${acc}`].id, name, { primaryContactId: D[`acc:${acc}`].con, ...extra })).id);
const lead = (c, key, name, extra) => once(`lead:${key}`, async () => (await mkLead(c, name, extra)).id);
await opp(R1, 'R1', 'R1', 'QA7A-하나기회');
await opp(M, 'M', 'M', 'QA7A-엠기회');
await opp(BR, 'BR', 'BR', 'QA7B-비기회');
await lead(R1, 'R1', 'QA7A-하나리드');
await lead(M, 'M', 'QA7A-엠리드');
await lead(BR, 'BR', 'QA7B-비리드');
await once('quote:M', async () => (await mkQuote(M, D['opp:M'], D['p:A'], D['acc:M'].con)).id);
await once('quote:R1', async () => (await mkQuote(R1, D['opp:R1'], D['p:A'], D['acc:R1'].con)).id);
await once('task:R1', async () => (await mkTask(R1, 'QA7A 하나할일', { opportunityId: D['opp:R1'] })).id);

// 5. 09: 비공개 거래와 연결된 Task·활동(제목·내용에 거래명 없음), 읽는 사람 자신의 거래가 연결된 Task
await opp(R1, '09', 'R1', 'QA7A-비공개기회');
await lead(R1, '09', 'QA7A-비공개리드');
await opp(R2, '09r2', 'R2', 'QA7A-둘의기회');
for (const [k, title, x] of [['o', '연락 정리', { opportunityId: D['opp:09'] }], ['l', '자료 준비', { leadId: D['lead:09'] }]]) {
  await once(`task:09${k}`, async () => (await mkTask(R1, title, x)).id);
  await once(`act:09${k}`, async () => (await mkNote(R1, '통화 내용 정리', x)).id);
}
await once('task:09own', async () => (await mkTask(R2, '내 거래 점검', { opportunityId: D['opp:09r2'] })).id);

// 6. 11: 담당자 경고
const owned = (who, leads, opps, acc) => once(`own:${who}`, async () => {
  for (let i = 1; i <= leads; i++) await mkLead(M, `QA7A-11-${who} 리드${i}`, { ownerUserId: D[`u:${who}`] });
  for (let i = 1; i <= opps; i++) await mkOpp(M, D[`acc:${acc}`].id, `QA7A-11-${who} 기회${i}`, { ownerUserId: D[`u:${who}`] });
});
await owned('Q11-T1', 3, 5, 'M');
await owned('Q11-ADM2', 2, 2, 'M');
await owned('Q11-T3', 2, 0, 'M');
await once('r11b-lost', async () => { const id = D['role:R11b'].id; await setGrants(A, id, without(grantsOf(await role(A, id)), 'lead')); });
await once('own:B', async () => {
  const BM = await open('B-MGR');
  for (let i = 1; i <= 3; i++) await mkLead(BM, `QA7B-11 리드${i}`, { ownerUserId: D['u:Q11-B1'] });
  for (let i = 1; i <= 5; i++) await mkOpp(BM, D['acc:BR'].id, `QA7B-11 기회${i}`, { ownerUserId: D['u:Q11-B1'] });
});
await six(P51, (i) => {
  const w = `Q11-P${String(i).padStart(2, '0')}`;
  return lead(M, w, `QA7A-11-51 리드 ${i}`, { ownerUserId: D[`u:${w}`] });
});

// 7. 12: 이관 대상 검사, 13: 비활성 담당자의 종료 거래
for (let i = 1; i <= 3; i++) {
  await lead(R1, `12-${i}`, `QA7A-12 리드${i}`);
  await opp(R1, `12-${i}`, 'R1', `QA7A-12 기회${i}`);
}
await once('quote:12', async () => (await mkQuote(R1, D['opp:12-1'], D['p:A'], D['acc:R1'].con)).id);
for (let i = 1; i <= 3; i++) {
  await once(`lead:13-${i}`, async () => { const x = await mkLead(M, `QA7A-13 리드${i}`, { ownerUserId: D['u:Q13-REP3'] }); await closeLead(M, x.id); return x.id; });
  await once(`opp:13-${i}`, async () => {
    const x = await mkOpp(M, D['acc:M'].id, `QA7A-13 기회${i}`, { ownerUserId: D['u:Q13-REP3'], primaryContactId: D['acc:M'].con });
    await once(`quote:13-${i}`, async () => (await mkQuote(M, x.id, D['p:A'], D['acc:M'].con)).id);
    await closeOpp(M, x.id);
    return x.id;
  });
}
await once('u13-off', async () => { const x = await setActive(A, D['u:Q13-REP3'], false); if (x.status !== 200) throw new Error(`Q13-REP3 비활성화 ${x.status} ${x.code} ${JSON.stringify(x.body)?.slice(0, 200)}`); });
await once('uoff', async () => { const x = await setActive(A, D['u:A-OFF'], false); if (x.status !== 200) throw new Error(`A-OFF 비활성화 ${x.status} ${x.code}`); });

// 8. 15: 저장하지 않은 입력
await acct(M, '15', 'QA7A 15고객');
for (const k of ['o', 'q', 't']) {
  await opp(M, `15${k}`, '15', `QA7A-15 기회${k}`, { ownerUserId: D['u:Q15-T1'] });
}
await once('quote:15', async () => (await mkQuote(M, D['opp:15q'], D['p:A'], D['acc:15'].con)).id);
await once('task:15', async () => (await mkTask(M, 'QA7A 15할일', { opportunityId: D['opp:15t'], ownerUserId: D['u:Q15-T1'] })).id);

D.seeded = true;
D.seededAt ??= new Date().toISOString();
save();
const n = (p) => Object.keys(D).filter((k) => k.startsWith(p)).length;
console.log(`시드 끝: ${Math.round((Date.now() - t0) / 1000)}초 · 사용자 ${n('u:')} · 역할 복사본 ${n('role:')} · 고객 ${n('acc:')} · 영업기회 ${n('opp:')}(+소유자별) · Lead ${n('lead:')} · 견적 ${n('quote:')}`);
