// P7-QA-11 역할 변경으로 조회를 잃은 담당자 경고. WebKit은 화면 문구만
import { D, ENGINE, act, go, grantsOf, role, roleByCode, scenario, setGrants, setRoles, sleep, sql, lit, textOf, without } from './lib.mjs';
import { S, dialog } from './selectors.mjs';

await scenario('P7-QA-11', '역할 변경으로 조회를 잃은 담당자 경고', ['N'], async (r) => {
  const [A, M] = [await r.api('A-ADM1'), await r.api('A-MGR')];
  const id = D['role:R11'].id, T1 = D['u:Q11-T1'], full = D['full:R11'] ?? (D['full:R11'] = grantsOf(await role(A, id)));
  const put = async (g, rid = id) => A.put(`/admin/roles/${rid}/permissions`, { permissions: Object.entries(g).map(([permission, scope]) => ({ permission, scope })) }, (await role(A, rid)).version);
  const dbCount = (u) => sql(`SELECT (SELECT count(*) FROM lead WHERE owner_user_id = ${lit(u)} AND status IN ('NEW','CONTACTING','QUALIFIED')), (SELECT count(*) FROM opportunity WHERE owner_user_id = ${lit(u)} AND status = 'OPEN')`)[0].map(Number);
  /** 조회 범위를 기업 전체로(report.read는 opportunity.read와 같은 범위만 받는다) */
  const widen = (g) => ({ ...g, 'lead.read': 'COMPANY', 'opportunity.read': 'COMPANY', 'report.read': 'COMPANY' });
  const cases = {};
  /** 성공 응답의 공통 계약 */
  const contract = (n, x) => {
    cases[n] = { 상태: x.status, 경고: x.body?.ownershipWarnings, 전체: x.body?.ownershipWarningsTotal };
    const w = x.body?.ownershipWarnings, t = x.body?.ownershipWarningsTotal;
    r.ok(x.status === 200 && Array.isArray(w) && Number.isInteger(t) && w.length === Math.min(t, 50) && w.every((i) => Number.isInteger(i.openLeads) && Number.isInteger(i.openOpportunities) && i.openLeads + i.openOpportunities > 0), `${n}: 200, 배열과 정수 전체 수, 길이 = min(전체, 50), 둘 다 0인 사람 없음`, { 상태: x.status, code: x.code, 길이: w?.length, 전체: t });
    r.ok(!/QA7A-11|QA7B/.test(JSON.stringify(w)), `${n}: 거래명·다른 기업 사람 없음`);
    return w ?? [];
  };
  const only = (n, x, l, o) => { const w = contract(n, x); r.eq(w.map((i) => [i.userId, i.openLeads, i.openOpportunities]), [[T1, l, o]], `${n}: A-T1만 Lead ${l}, 영업기회 ${o}(A-T2·A-ADM2·A-T3 없음)`); r.eq(x.body?.ownershipWarningsTotal, 1, `${n}: 전체 1`); };
  const empty = (n, x) => { contract(n, x); r.eq([x.body?.ownershipWarnings, x.body?.ownershipWarningsTotal], [[], 0], `${n}: 빈 배열과 0`); };
  const reset = async () => { await setGrants(A, id, full); if ((await A.get(`/admin/users/${T1}`)).body.roles.map((x) => x.code ?? x).join() !== D['role:R11'].code) await setRoles(A, T1, [D['role:R11'].code]); };
  await reset();
  r.eq(dbCount(T1), [3, 5], '준비: A-T1의 열린 건(DB)');

  await r.part('화면', async () => {
    const p = await r.page('A-ADM1');
    await go(p, `/admin/roles?role=${id}`);
    for (const k of ['lead.read', 'opportunity.read']) { const s = p.locator(S.permSelect(k)); if (await s.inputValue()) await s.selectOption(''); await sleep(200); }
    await r.shot(p, 'both-removed');
    await p.locator(S.savePerms).click();
    await p.locator(S.warnings).waitFor();
    const t = (await p.locator(S.warnings).innerText()).replace(/\s+/g, ' ');
    r.ok(t.includes('저장했습니다.') && t.includes('QA7A 11하나 님이 담당한 Lead 3건, 영업기회 5건을 본인이 볼 수 없습니다. 영업 관리자에게 알려 Lead·영업기회 화면에서 다른 담당자에게 넘기게 해 주세요.'), '2의 화면 문구', t);
    r.ok(!t.includes('담당자 정리') && (await p.locator(`${S.warnings} a`).count()) === 0, '없는 화면으로 가는 링크 없음');
    r.ok(!/QA7A-11|QA7B/.test(t), '화면 경고에 거래명·다른 기업 없음');
    await r.shot(p, 'warning');
    await p.reload();
    await p.waitForLoadState('networkidle');
    r.note('새로 고침 뒤 경고(저장 직후 한 번만 보이는 것이 설계의 한계)', await p.locator(S.warnings).count());
    await reset();
    void textOf; void dialog;
  });
  if (ENGINE === 'webkit') return;
  await r.part('1', async () => {
    only('1 Lead만', await put(without(full, 'lead')), 3, 0);
    await reset();
    only('1 영업기회만', await put(without(full, 'opportunity')), 0, 5);
    await reset();
  });
  await r.part('2', async () => { only('2 둘 다', await put(without(full, 'lead', 'opportunity')), 3, 5); await reset(); });
  await r.part('3', async () => { only('3 역할을 연동 운영자로', await setRoles(A, T1, ['INTEGRATION_OPERATOR']), 3, 5); await reset(); });
  await r.part('4', async () => {
    const rep = await roleByCode(A, 'SALES_REP'), g = grantsOf(await role(A, rep.id));
    const wide = await put(widen(g), rep.id);
    r.eq(wide.status, 200, '4 준비: 원본 영업 담당자의 조회를 기업 전체로 넓힘');
    empty('4 기본값 복원', await A.post(`/admin/roles/${rep.id}/actions/restore-defaults`, undefined, (await role(A, rep.id)).version));
    const e = D['role:R11e'].id, ge = grantsOf(await role(A, e));
    empty('4 열린 건 없는 사용자만', await put(without(ge, 'lead', 'opportunity'), e));
    await setGrants(A, e, ge);
  });
  await r.part('5', async () => {
    r.eq((await put(widen(full))).status, 200, '5 준비: 기업 전체로 넓힘');
    empty('5 본인으로 좁힘', await put(full));
  });
  await r.part('6·9', async () => {
    await put(without(full, 'lead', 'opportunity'));
    const moved = [];
    for (const k of ['leads', 'opportunities']) for (const x of (await M.get(`/${k}?ownerUserId=${T1}&pageSize=100${k === 'opportunities' ? '&status=OPEN' : ''}`)).body.items) { const y = await act(M, `/${k}/${x.id}`, 'transfer', { ownerUserId: D['u:A-REP2'] }); moved.push([k, x.id, y.status]); }
    r.ok(moved.length === 8 && moved.every((x) => x[2] === 200), '6: 담당자로 걸러 한 건씩 이관 200(8건)', moved.map((x) => x[2]));
    await reset();
    for (const [k, x] of moved) await act(M, `/${k}/${x}`, 'transfer', { ownerUserId: T1 });
    r.eq(dbCount(T1), [3, 5], '9 준비: 되돌린 열린 건');
    only('9 첫 저장(Lead)', await put(without(full, 'lead')), 3, 0);
    only('9 두 번째 저장(영업기회)', await put(without(full, 'lead', 'opportunity')), 3, 5);
    await reset();
  });
  await r.part('7', async () => {
    const x = await A.put(`/admin/roles/${id}/permissions`, { permissions: [] }, (await role(A, id)).version - 1);
    r.eq([x.status, x.code, 'ownershipWarnings' in (x.body ?? {})], [412, 'VERSION_CONFLICT', false], '옛 If-Match는 412, 경고 없음');
  });
  await r.part('8', async () => {
    const rid = D['role:R11-51'].id, g = grantsOf(await role(A, rid));
    const x = await put(without(g, 'lead'), rid), w = contract('8 51명', x);
    const all = (await Promise.all([1, 2, 3].map((n) => A.get(`/admin/users?role=${D['role:R11-51'].code}&pageSize=20&page=${n}`)))).flatMap((y) => y.body.items).map((u) => [u.displayName, u.id]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
    r.eq(all.length, 51, '대조: 역할을 가진 사용자 51명');
    r.eq(x.body?.ownershipWarningsTotal, 51, '전체 수 51(상한을 적용하지 않은 값)');
    r.eq(w.map((i) => i.userId), all.slice(0, 50).map((u) => u[1]), '50명, displayName 오름차순·같으면 userId 오름차순');
    r.ok(w.every((i) => i.openLeads === 1 && i.openOpportunities === 0), '각자 Lead 1, 영업기회 0');
    await setGrants(A, rid, g);
  });
  await r.part('10', async () => {
    const bad = Object.entries(cases).filter(([, c]) => c.경고?.some((w) => w.userId === D['u:Q11-T3']));
    r.eq(bad.map(([n]) => n), [], '영향받지 않는 A-T3이 어느 응답에도 없음');
  });
  r.file('cases.json', cases);
});
