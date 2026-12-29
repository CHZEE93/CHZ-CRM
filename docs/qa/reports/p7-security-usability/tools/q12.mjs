// P7-QA-12 이관받는 사람의 조회 권한
import { D, act, go, grantsOf, mkLead, mkOpp, races, role, scenario, setActive, setGrants, sleep, sql, lit, without } from './lib.mjs';
import { dialog, doAction } from './selectors.mjs';

await scenario('P7-QA-12', '이관받는 사람의 조회 권한', ['N'], async (r) => {
  const [M, A, R1] = await Promise.all(['A-MGR', 'A-ADM1', 'A-REP1'].map((w) => r.api(w)));
  const T1 = D['u:Q12-T1'], T2 = D['u:Q12-T2'], since = new Date().toISOString();
  const owner = async (p) => (await M.get(p)).body.owner.id;
  const tr = (p, to, v) => act(M, p, 'transfer', { ownerUserId: to }, v);
  const verdict = {};
  await r.part('1', async () => {
    for (const [who, u, kind, want] of [['T1', T1, 'lead', 200], ['T1', T1, 'opp', 422], ['T2', T2, 'lead', 422], ['T2', T2, 'opp', 200]]) {
      const p = kind === 'lead' ? `/leads/${D['lead:12-1']}` : `/opportunities/${D['opp:12-1']}`, before = await owner(p);
      const x = await tr(p, u), e = x.body?.errors?.[0];
      verdict[`${who}-${kind}`] = x.status === 200;
      if (want === 200) r.ok(x.status === 200 && (await owner(p)) === u, `${who} ← ${kind}: 200, 담당자 바뀜`, [x.status, x.code]);
      else r.ok(x.status === 422 && e?.field === 'ownerUserId' && e.code === 'INVALID_CHOICE' && (await owner(p)) === before, `${who} ← ${kind}: 422 ownerUserId INVALID_CHOICE, 담당자 그대로`, [x.status, x.code, e]);
      if (kind === 'opp' && x.status === 200) r.eq((await M.get(`/quotations/${D['quote:12']}`)).body.owner.id, u, '견적의 담당자도 바뀜');
      if (x.status === 200) await tr(p, D['u:A-REP1']);
    }
  });
  await r.part('2', async () => {
    const all = (await M.get('/lookups/assignable-members')).body.items ?? (await M.get('/lookups/assignable-members')).body;
    const g = (u) => { const m = all.find((x) => x.userId === u); return m && [m.leadTransferEligible, m.opportunityTransferEligible]; };
    r.eq([g(T1), g(T2)], [[true, false], [false, true]], '조회의 종류별 가능 여부가 1의 결과와 같음');
    const p = await r.page('A-MGR');
    for (const [kind, path] of [['lead', `/leads/${D['lead:12-1']}`], ['opp', `/opportunities/${D['opp:12-1']}`]]) {
      await go(p, path);
      await doAction(p, 'transfer', /이관/);
      await dialog(p).locator(`select[name="ownerUserId"] option[value="${D['u:A-REP2']}"]`).waitFor({ state: 'attached', timeout: 10000 }); // 후보가 온 뒤에 읽는다
      const op = await dialog(p).locator('select[name="ownerUserId"] option').evaluateAll((l) => l.filter((o) => !o.disabled).map((o) => o.value));
      r.eq([op.includes(T1), op.includes(T2)], kind === 'lead' ? [true, false] : [false, true], `${kind} 이관 창: 조회 권한이 없는 사람은 고를 수 없음`);
      r.ok(!op.includes(D['u:A-OFF']) && !op.includes(D['u:B-REP']), `${kind} 이관 창: 비활성·다른 기업 없음`);
      await r.shot(p, `transfer-${kind}`);
    }
    const u = (await A.get(`/admin/users/${D['u:A-REP1']}`)).body;
    const x = await A.post(`/admin/users/${u.id}/actions/deactivate`, { transferToUserId: T1 }, u.version), e = x.body?.errors?.[0];
    r.eq([x.status, e?.field, e?.code], [422, 'transferToUserId', 'INVALID_VALUE'], '기존 일괄 이관(비활성화와 함께)은 지금 계약 그대로 422');
    r.eq((await A.get(`/admin/users/${u.id}`)).body.status, 'ACTIVE', 'A-REP1은 활성 그대로');
  });
  await r.part('3', async () => {
    const id = D['role:Q12L'].id, full = grantsOf(await role(A, id)), path = `/leads/${D['lead:12-2']}`;
    const p = await r.page('A-MGR');
    await go(p, path);
    await doAction(p, 'transfer', /이관/);
    const s = dialog(p).locator('select[name="ownerUserId"]');
    await s.selectOption(T1);
    try {
      await setGrants(A, id, without(full, 'lead'));
      const t = Date.now();
      await dialog(p).locator('button[type="submit"]').click();
      await sleep(1500);
      r.eq(p.seen.filter((x) => x.at >= t && x.m === 'POST').map((x) => x.s), [422], '확정: 422');
      r.eq(await owner(path), D['u:A-REP1'], '담당자 그대로');
      r.ok(await s.isVisible(), '창이 남아 다시 고를 수 있음', { 선택: (await s.inputValue()) === T1, 문구: (await dialog(p).innerText()).slice(0, 300) });
      await r.shot(p, 'lost-while-open');
      await s.selectOption(D['u:A-REP2']);
      r.ok(await dialog(p).locator('button[type="submit"]').isEnabled(), '다른 사람을 고르면 확정할 수 있음');
    } finally { await setGrants(A, id, full); }
  });
  await r.part('4', async () => {
    const lead = `/leads/${D['lead:12-3']}`, opp = `/opportunities/${D['opp:12-3']}`;
    for (const p of [lead, opp]) {
      const [x, y] = [await tr(p, D['u:A-OFF']), await tr(p, D['u:B-REP'])];
      r.eq([x.status, x.code, x.body?.nextAction], [409, 'INACTIVE_ASSIGNEE', 'CHOOSE_ASSIGNEE'], `${p.split('/')[1]}: 비활성 사용자에게 409`);
      const { diff } = await import('./lib.mjs');
      r.eq(diff(x, y), [], `${p.split('/')[1]}: 다른 기업 사용자와 구분 없음`);
    }
    const z = await M.post(`/leads/${D['lead:BR']}/actions/transfer`, { ownerUserId: D['u:A-REP2'] }, 1);
    r.eq([z.status, z.code], [404, 'NOT_FOUND'], 'B의 Lead id는 404');
  });
  await r.part('5', async () => {
    const X = D['u:Q12-X'], openOf = (u) => sql(`SELECT (SELECT count(*) FROM lead WHERE owner_user_id = ${lit(u)} AND status IN ('NEW','CONTACTING','QUALIFIED')) + (SELECT count(*) FROM opportunity WHERE owner_user_id = ${lit(u)} AND status = 'OPEN')`)[0][0];
    await races(r, 10, '이관과 받는 사람 비활성화', async (i) => {
      // 앞 회차가 넘긴 거래를 되돌리고 다시 활성으로
      await setActive(A, X, true);
      for (const x of (await M.get(`/leads?ownerUserId=${X}&pageSize=50`)).body.items) await tr(`/leads/${x.id}`, D['u:A-REP1']);
      const l = await mkLead(R1, `QA7A-12 경합 ${i}`), u = (await A.get(`/admin/users/${X}`)).body;
      return { run: [() => M.post(`/leads/${l.id}/actions/transfer`, { ownerUserId: X }, l.version), () => A.post(`/admin/users/${X}/actions/deactivate`, {}, u.version)],
        check: async ([t, d]) => { const st = (await A.get(`/admin/users/${X}`)).body.status, n = Number(openOf(X)); const ok = (st === 'ACTIVE' || n === 0) && ((t.status === 200 && d.status === 409 && d.code === 'OPEN_RECORDS_OWNED') || (d.status === 200 && t.status === 409 && t.code === 'INACTIVE_ASSIGNEE')); return ok || { 상태: st, 열린건: n, 이관: [t.status, t.code], 비활성: [d.status, d.code] }; } };
    });
    await setActive(A, X, true);
    await races(r, 10, '같은 거래의 이관 두 건', async (i) => {
      const o = await mkOpp(R1, D['acc:R1'].id, `QA7A-12 두이관 ${i}`);
      return { run: ['u:A-REP2', 'u:Q12-T2'].map((u) => () => M.post(`/opportunities/${o.id}/actions/transfer`, { ownerUserId: D[u] }, o.version)),
        check: async (x) => { const win = x.findIndex((y) => y.status === 200), lose = x.find((y) => y.status !== 200); return (x.filter((y) => y.status === 200).length === 1 && lose.status === 412 && lose.code === 'VERSION_CONFLICT' && (await owner(`/opportunities/${o.id}`)) === D[['u:A-REP2', 'u:Q12-T2'][win]]) || x.map((y) => [y.status, y.code]); } };
    });
    for (const x of (await M.get(`/leads?ownerUserId=${X}&pageSize=50`)).body.items) await tr(`/leads/${x.id}`, D['u:A-REP1']);
  });
  await r.part('감사', async () => {
    const n = sql(`SELECT action, count(*) FROM audit_log WHERE occurred_at >= ${lit(since)} AND action IN ('lead.transfer','opportunity.transfer','quotation.owner_sync') GROUP BY 1 ORDER BY 1`);
    r.ok(n.length === 3, '감사: lead.transfer·opportunity.transfer·quotation.owner_sync', n);
    const bad = sql(`SELECT count(*) FROM lead l WHERE l.owner_user_id = ${lit(T2)} AND l.status IN ('NEW','CONTACTING','QUALIFIED')`)[0][0], bad2 = sql(`SELECT count(*) FROM opportunity o WHERE o.owner_user_id = ${lit(T1)} AND o.status = 'OPEN'`)[0][0];
    r.eq([bad, bad2], ['0', '0'], '조회할 수 없는 사람이 담당자가 된 건 0');
  });
});
