// P7-QA-09 읽을 수 없는 거래의 이름 가림. API로 판정, 화면은 Chromium·WebKit(WebKit은 화면 단계만)
import { D, act, go, grantsOf, lit, mkTask, role, scenario, setGrants, sleep, sql1, textOf } from './lib.mjs';
import { TEXT, dialog, doAction } from './selectors.mjs';

await scenario('P7-QA-09', '읽을 수 없는 거래의 이름 가림', ['N'], async (r) => {
  const [M, R1, R2, T1, A, B] = await Promise.all(['A-MGR', 'A-REP1', 'A-REP2', 'Q09-T1', 'A-ADM1', 'B-REP'].map((w) => r.api(w)));
  const num = (await R1.get(`/opportunities/${D['opp:09']}`)).body.opportunityNumber;
  const SECRET = ['QA7A-비공개기회', 'QA7A-비공개리드', num];
  const tasks = [D['task:09o'], D['task:09l']], hits = [];
  /** 응답 본문에서 이름·번호 찾기 */
  const scan = (who, what, x) => { const f = SECRET.filter((s) => x.text.includes(s)); hits.push({ 누구: who, 응답: what, 상태: x.status, 찾음: f }); return f; };
  const reads = async (c, who) => {
    const out = [];
    for (const p of ['/tasks?pageSize=100', '/home/summary', '/activities?limit=100', ...tasks.map((t) => `/tasks/${t}`)]) { const x = await c.get(p); out.push([p, x.status, scan(who, p, x)]); }
    return out;
  };
  const none = (rows) => rows.every((x) => x[2].length === 0);
  const linkOf = (t) => t.opportunity ?? t.lead;
  const reassign = async (t, who) => { if ((await M.get(`/tasks/${t}`)).body.owner.id !== D[`u:${who}`]) return act(M, `/tasks/${t}`, 'reassign', { ownerUserId: D[`u:${who}`] }); return { status: 200 }; };

  await r.part('1', async () => {
    for (const t of tasks) r.eq((await reassign(t, 'A-REP2')).status, 200, 'A-MGR이 Task를 A-REP2에게 재배정');
  });
  await r.part('2', async () => {
    const rows = await reads(R2, 'A-REP2');
    r.ok(none(rows) && rows.filter((x) => x[0].startsWith('/tasks/')).every((x) => x[1] === 200), 'A-REP2의 모든 응답에 이름·번호 0건, Task는 보임', rows);
    const o = (await R2.get(`/tasks/${tasks[0]}`)).body.opportunity, l = (await R2.get(`/tasks/${tasks[1]}`)).body.lead;
    r.eq([o, l], [{ id: D['opp:09'], name: null, opportunityNumber: null, restricted: true }, { id: D['lead:09'], companyName: null, restricted: true }].map((e, i) => Object.fromEntries(Object.keys([o, l][i] ?? {}).map((k) => [k, e[k]]))), '연결은 id와 restricted: true만');
    const own = (await R2.get(`/tasks/${D['task:09own']}`)).body;
    r.ok(own.opportunity?.restricted === false && own.opportunity.name === 'QA7A-둘의기회', '자기 거래는 restricted: false와 이름', own.opportunity);
    r.ok(own.account?.name && !('restricted' in own.account), '고객사 이름은 그대로, restricted 없음', own.account);
    const list = (await R2.get('/tasks?pageSize=100')).body.items;
    const mix = list.filter((x) => [...tasks, D['task:09own']].includes(x.id)).map((x) => [x.title, linkOf(x)?.restricted]);
    r.eq(mix.sort(), [['내 거래 점검', false], ['연락 정리', true], ['자료 준비', true]], '섞인 목록: 행마다 가림이 맞음');
  });
  await r.part('화면', async () => {
    const p = await r.page('A-REP2');
    for (const [n, u] of [['home', '/'], ['tasks', '/tasks'], ['activities', '/activities'], ['drawer-o', `/tasks?task=${tasks[0]}`], ['drawer-l', `/tasks?task=${tasks[1]}`]]) {
      await go(p, u);
      await sleep(500);
      const t = await textOf(p);
      r.eq(SECRET.filter((s) => t.includes(s)), [], `화면 ${u.split('?')[0]}: 이름·번호 없음`);
      if (n.startsWith('drawer')) {
        r.ok(t.includes(TEXT.restricted), `${n}: \`${TEXT.restricted}\``);
        r.eq(await p.locator(`a[href*="${D['opp:09']}"], a[href*="${D['lead:09']}"]`).count(), 0, `${n}: 거래로 가는 링크 없음`);
        await doAction(p, 'update', '수정');
        const f = await dialog(p).innerText(), v = await dialog(p).locator('input,textarea,select').evaluateAll((l) => l.map((e) => e.value).join('|'));
        r.ok(!SECRET.some((s) => f.includes(s) || v.includes(s)), `${n}: 수정 폼에도 이름 없음`);
        await r.shot(p, `${n}-form`);
        await p.keyboard.press('Escape');
      }
      await r.shot(p, n);
    }
  });
  if (process.env.QA_BROWSER === 'webkit') return;
  await r.part('3', async () => {
    // 완료하면 다음 단계에서 쓸 수 없으므로 같은 연결의 Task를 새로 만들어 고친다
    for (const [k, link] of [['영업기회', { opportunityId: D['opp:09'] }], ['Lead', { leadId: D['lead:09'] }]]) {
      const t = await mkTask(R1, `연락 ${k === 'Lead' ? '둘' : '하나'}`, link);
      await reassign(t.id, 'A-REP2');
      const v = async () => (await R2.get(`/tasks/${t.id}`)).body.version;
      const w = [['PATCH 제목', await R2.patch(`/tasks/${t.id}`, { title: '제목을 고침' }, await v())], ['기한 변경', await R2.post(`/tasks/${t.id}/actions/change-due`, { dueDate: '2099-01-01' }, await v())], ['완료', await R2.post(`/tasks/${t.id}/actions/complete`, {}, await v())]];
      for (const [n, x] of w) r.ok(x.status === 200 && scan('A-REP2', `${k} Task ${n}`, x).length === 0 && linkOf(x.body)?.restricted === true, `${k} Task ${n}: 200, 이름·번호 없음, restricted`, [x.status, x.code, linkOf(x.body ?? {})]);
      const m = (await M.get(`/tasks/${t.id}`)).body;
      r.ok(linkOf(m)?.id === Object.values(link)[0] && linkOf(m).restricted === false && (m.opportunity?.name ?? m.lead?.companyName), `${k} Task: A-MGR 화면에서 연결이 그대로`, linkOf(m));
    }
  });
  await r.part('4', async () => {
    const id = D['role:Q09'].id, full = grantsOf(await role(A, id));
    try {
      r.ok(!none(await reads(T1, 'Q09-T1(기업 전체)')), '좁히기 전에는 이름이 보인다(검사가 찾을 수 있음)');
      // 본인 범위만 되는 권한으로: 기업 전체에서만 되는 행위는 뺀다
      const rows = (await role(A, id)).permissions;
      const own = Object.fromEntries(Object.keys(full).filter((p) => rows.find((x) => x.permission === p).allowedScopes.includes('OWN')).map((p) => [p, 'OWN']));
      const all = Object.fromEntries(Object.entries(full).filter(([p]) => /^(account|contact|catalog)\.read$/.test(p)));
      await setGrants(A, id, { ...own, ...all });
      // 자기 Task라야 보이므로 하나를 A-T1에게 재배정한다
      const t = await mkTask(R1, '범위 확인', { opportunityId: D['opp:09'] });
      await reassign(t.id, 'Q09-T1');
      const x = await T1.get(`/tasks/${t.id}`), rr = await reads(T1, 'Q09-T1(본인)');
      r.ok(x.status === 200 && scan('Q09-T1', '재배정된 Task', x).length === 0 && x.body.opportunity.restricted, '본인 범위로 좁힌 A-T1: 가려짐', x.body?.opportunity);
      r.ok(none(rr), '본인 범위로 좁힌 A-T1: 목록·홈·활동에 0건', rr);
      for (const [n, c] of [['A-MGR', M], ['A-REP1', R1]]) { const y = await c.get(`/tasks/${n === 'A-MGR' ? t.id : D['task:R1']}`); r.ok(y.body.opportunity?.restricted === false && y.body.opportunity.name, `${n}: 이름이 보임`, y.body.opportunity); }
      const ra = await R1.get('/activities?limit=100');
      r.ok(ra.text.includes('QA7A-비공개기회'), 'A-REP1: 자기 거래의 활동에 이름이 보임');
    } finally { await setGrants(A, id, full); }
  });
  await r.part('5', async () => {
    const opp = `/opportunities/${D['opp:09']}`, name = async () => (await R2.get(`/tasks/${tasks[0]}`)).body.opportunity;
    r.eq((await act(M, opp, 'transfer', { ownerUserId: D['u:A-REP2'] })).status, 200, 'A-REP2에게 이관');
    r.eq((await name())?.name, 'QA7A-비공개기회', '이관 뒤 첫 조회부터 보임');
    r.eq((await act(M, opp, 'transfer', { ownerUserId: D['u:A-REP1'] })).status, 200, '되돌려 이관');
    r.eq([(await name())?.name, (await name())?.restricted], [null, true], '되돌린 뒤 첫 조회부터 가려짐');
    r.ok(none(await reads(R2, 'A-REP2(되돌린 뒤)')), '되돌린 뒤 모든 응답 0건');
  });
  await r.part('6', async () => {
    const id = D['role:Q09'].id;
    const b = Number(sql1(`SELECT count(*) FROM role_permission WHERE role_id = ${lit(id)} AND permission IN ('lead.read','opportunity.read')`));
    r.ok(b > 0, '시험 자료: 지울 행이 있음', b);
    const saved = sql1(`SELECT coalesce(json_agg(to_jsonb(x))::text, '[]') FROM (SELECT * FROM role_permission WHERE role_id = ${lit(id)} AND permission IN ('lead.read','opportunity.read')) x`);
    r.file('role-permission-saved.json', saved);
    try {
      r.sqlw(`DELETE FROM role_permission WHERE role_id = ${lit(id)} AND permission IN ('lead.read','opportunity.read')`);
      const rows = await reads(T1, 'Q09-T1(조회 행 없음)');
      r.ok(none(rows), '조회 권한 행만 없는 상태: 이름·번호 0건', rows);
    } finally {
      r.sqlw(`INSERT INTO role_permission SELECT * FROM jsonb_populate_recordset(NULL::role_permission, ${lit(saved)}::jsonb)`);
      r.eq(Number(sql1(`SELECT count(*) FROM role_permission WHERE role_id = ${lit(id)} AND permission IN ('lead.read','opportunity.read')`)), b, '정리: 지운 행을 되돌림');
    }
  });
  await r.part('7', async () => {
    const x = await B.get(`/tasks/${tasks[0]}`);
    r.eq([x.status, x.code], [404, 'NOT_FOUND'], 'B-REP이 A의 Task id 조회');
  });
  r.file('scan.json', hits);
});
