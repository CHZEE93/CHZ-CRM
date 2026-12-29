// P7-QA-10 이관 뒤 같은 멱등 키로 다시 요청 (API만)
import { createHash, randomUUID } from 'node:crypto';
import { CLOSE, D, FAR, act, diff, grantsOf, line, lit, mkLead, mkOpp, role, scenario, setGrants, sql, sql1 } from './lib.mjs';

await scenario('P7-QA-10', '이관 뒤 같은 멱등 키로 다시 요청', ['N'], async (r) => {
  const [M, R1, T2, A] = await Promise.all(['A-MGR', 'A-REP1', 'Q10-T2', 'A-ADM1'].map((w) => r.api(w)));
  const tag = Date.now().toString(36), acc = D['acc:R1'], NAME = `QA7A-10 기회 ${tag}`, CONV = `QA7A-10 전환기회 ${tag}`;
  const o = await mkOpp(R1, acc.id, NAME, { primaryContactId: acc.con });
  const l = await mkLead(R1, `QA7A-10 리드 ${tag}`);
  await act(R1, `/leads/${l.id}`, 'start-contact');
  await act(R1, `/leads/${l.id}`, 'qualify');
  const K = {}, table = [];
  const first = async (k, m, p, body, v) => { const key = randomUUID(), x = await R1.req(m, p, body, v, { key }); if (x.status >= 300) throw new Error(`${k} ${x.status} ${x.code} ${JSON.stringify(x.body?.errors)}`); K[k] = { key, m, p, body, v, x }; return x.body; };
  const again = async (k, c = R1) => { const { key, m, p, body, v } = K[k]; return c.req(m, p, body, v, { key }); };
  const tables = ['quotation', 'quotation_revision', 'opportunity', 'lead', 'task', 'activity', 'account', 'contact', 'audit_log'];
  const counts = () => sql(`SELECT ${tables.map((t) => `(SELECT count(*) FROM ${t})`).join(', ')}`)[0];
  const stored = () => Object.fromEntries(Object.entries(K).map(([k, v]) => [k, createHash('sha256').update(sql1(`SELECT coalesce(response_status::text,'') || coalesce(response_body::text,'') || coalesce(response_headers::text,'') FROM idempotency_record WHERE idem_key = ${lit(v.key)}`) ?? '').digest('hex').slice(0, 16)]));
  const secrets = () => [NAME, CONV, numO, numC].filter(Boolean);
  let numO, numC, conv, q;
  await r.part('1', async () => {
    q = await first('K1', 'POST', '/quotations', { opportunityId: o.id, validUntil: FAR, contactId: acc.con, lines: [line(D['p:A'])] });
    // 개정은 끝난 차수가 있어야 한다: 제출 → 철회
    for (const v of ['submit', 'withdraw']) { const now = (await R1.get(`/quotations/${q.id}/revisions/1`)).body; const x = await R1.post(`/quotations/${q.id}/revisions/1/actions/${v}`, v === 'withdraw' ? { reason: 'QA7 개정 준비' } : undefined, now.version); if (x.status >= 300) throw new Error(`${v} ${x.status} ${x.code} ${JSON.stringify(x.body?.errors)}`); }
    await first('K2', 'POST', `/quotations/${q.id}/actions/revise`, { fromRevisionNo: 1, reason: 'QA7 개정' }, (await R1.get(`/quotations/${q.id}`)).body.version);
    const t = await first('K3', 'POST', '/tasks', { title: '멱등 확인', dueDate: CLOSE, opportunityId: o.id });
    await first('K4', 'PATCH', `/tasks/${t.id}`, { title: '멱등 확인 고침' }, t.version);
    await first('K5', 'POST', '/activities', { activityType: 'NOTE', body: '멱등 활동', opportunityId: o.id });
    const c = await first('K6', 'POST', `/leads/${l.id}/actions/convert`, { account: { mode: 'NEW', name: `QA7A-10 고객 ${tag}` }, contact: { mode: 'NEW', name: '전환 담당' }, opportunity: { name: CONV } }, (await R1.get(`/leads/${l.id}`)).body.version);
    conv = c.conversion.opportunity;
    numO = (await R1.get(`/opportunities/${o.id}`)).body.opportunityNumber;
    numC = conv.opportunityNumber;
    r.note('첫 응답', Object.fromEntries(Object.entries(K).map(([k, v]) => [k, v.x.status])));
  });
  if (!conv) return;
  const h0 = stored();
  const run = async (label, keys, check) => {
    const c0 = counts();
    for (const k of keys) { const x = await again(k); const res = check(k, x); table.push({ 단계: label, 키: k, 상태: x.status, code: x.code, 찾음: secrets().filter((s) => (x.text + JSON.stringify(x.headers)).includes(s)), 판정: res }); r.ok(res === true, `${label} ${k}`, res === true ? [x.status, x.code] : res); }
    r.eq(counts(), c0, `${label}: 재요청으로 생긴 행 0(${tables.join('·')})`);
  };
  const same = (k, x) => { const d = diff(K[k].x, x); return d.length ? d : true; };
  const clean = (x) => secrets().every((s) => !(x.text + JSON.stringify(x.headers)).includes(s));
  await r.part('2', () => run('2 이관 전', Object.keys(K), same));
  const ghost = await R1.get(`/quotations/${randomUUID()}`);
  const gone = (k, x) => (x.status === 404 && x.code === 'NOT_FOUND' && clean(x) && diff(ghost, x).length === 0 ? true : { 상태: x.status, 차이: diff(ghost, x) });
  const linked = (x) => x.body?.opportunity;
  const masked = (k, x) => (x.status === K[k].x.status && clean(x) && linked(x)?.restricted === true && linked(x).name === null && linked(x).opportunityNumber === null ? true : { 상태: x.status, 연결: linked(x), 깨끗함: clean(x) });
  const move = async (id, who) => { const x = await act(M, `/opportunities/${id}`, 'transfer', { ownerUserId: D[`u:${who}`] }); if (x.status !== 200) throw new Error(`이관 ${x.status} ${x.code}`); };
  const task = K.K3.x.body.id;
  await r.part('3', async () => {
    await move(o.id, 'A-REP2');
    await move(conv.id, 'A-REP2');
    await run('3 이관 뒤', ['K1', 'K2'], gone);
    await run('3 이관 뒤', ['K3', 'K4', 'K5'], masked);
    await run('3 이관 뒤', ['K6'], (k, x) => (x.status === K.K6.x.status && clean(x) && x.body.conversion && x.body.conversion.opportunity === null ? true : { 상태: x.status, conversion: x.body?.conversion }));
  });
  await r.part('4', async () => {
    await act(M, `/tasks/${task}`, 'reassign', { ownerUserId: D['u:A-REP2'] });
    await run('4 재배정 뒤', ['K3', 'K4'], gone);
  });
  await r.part('5', async () => {
    await move(o.id, 'A-REP1');
    await move(conv.id, 'A-REP1');
    await act(M, `/tasks/${task}`, 'reassign', { ownerUserId: D['u:A-REP1'] });
    await run('5 되돌린 뒤', Object.keys(K), same);
  });
  r.eq(stored(), h0, 'idempotency_record의 저장된 응답(해시) 불변');
  await r.part('6', async () => {
    const key = randomUUID(), v = (await M.get(`/opportunities/${o.id}`)).body.version, b = { ownerUserId: D['u:A-REP2'] };
    const x = await M.post(`/opportunities/${o.id}/actions/transfer`, b, v, { key }), c0 = counts();
    const y = await M.post(`/opportunities/${o.id}/actions/transfer`, b, v, { key });
    r.eq([x.status, diff(x, y)], [200, []], 'K7: 기업 전체 범위라 첫 응답 그대로');
    r.eq(counts(), c0, 'K7: 다시 실행되지 않음');
  });
  await r.part('7', async () => {
    const id = D['role:Q10'].id, full = grantsOf(await role(A, id));
    const ac = (await T2.must('POST', '/accounts', { name: `QA7A-10 티 ${tag}` })).id, con = (await T2.must('POST', '/contacts', { accountId: ac, name: '티 담당' })).id;
    const op = await mkOpp(T2, ac, `QA7A-10 티기회 ${tag}`), key = randomUUID(), body = { opportunityId: op.id, validUntil: FAR, contactId: con };
    r.eq((await T2.post('/quotations', body, undefined, { key })).status, 201, 'K8 견적 생성');
    try {
      const g = { ...full };
      delete g['quotation.create'];
      await setGrants(A, id, g);
      await move(op.id, 'A-REP2');
      const x = await T2.post('/quotations', body, undefined, { key });
      r.eq([x.status, x.code], [403, 'FORBIDDEN'], 'K8 다시: 404가 아니라 403이 먼저');
      r.ok(!x.text.includes('QA7A-10') && !x.text.includes('Q-'), 'K8 403 본문에 거래명 없음', x.body?.detail);
    } finally { await setGrants(A, id, full); }
  });
  r.file('keys.json', { 표: table, 저장된응답해시: h0 });
});
