// P7-QA-14 ERP 매핑 동시 첫 등록. 화면 1회는 Chromium 두 창
import { D, go, lit, races, scenario, sleep, sql, wonQuote } from './lib.mjs';
import { TEXT, dialog } from './selectors.mjs';

await scenario('P7-QA-14', 'ERP 매핑 동시 첫 등록', ['N'], async (r) => {
  const [A, B, R1, M, O, O2, BO] = await Promise.all(['A-ADM1', 'B-ADM', 'A-REP1', 'A-MGR', 'A-OPS', 'A-OPS2', 'B-OPS'].map((w) => r.api(w)));
  const tag = Date.now().toString(36);
  let seq = 0;
  const uom = async (c) => (await c.get('/lookups/units-of-measure')).body.items.find((u) => u.code === 'EA').id;
  const [ua, ub] = [await uom(A), await uom(B)];
  const product = async (c, name) => (await c.must('POST', '/products', { code: `Q14-${tag}-${++seq}`, name, type: 'GOODS', uomId: c === A ? ua : ub, basePrice: '1000.0000', isSellable: true })).id;
  const erp = (k) => `ERP-I-EA-${k}${tag}${++seq}`;
  const mapRow = (id) => sql(`SELECT external_id, version, updated_by FROM external_ref WHERE entity_id = ${lit(id)}`);
  const auditN = (id) => Number(sql(`SELECT count(*) FROM audit_log WHERE action = 'integration.mapping.update' AND (entity_id = ${lit(id)} OR entity_id IN (SELECT id FROM external_ref WHERE entity_id = ${lit(id)}))`)[0][0]);
  /** 겹친 회차 공통: 200 하나, 412 하나, 행 1개, version 1, 값·수정자는 이긴 쪽, 감사 1건 */
  const one = (id, vals, users, master) => (x) => {
    const w = x.findIndex((y) => y.status === 200), l = x[1 - w], row = mapRow(id), n = auditN(id);
    const good = x.filter((y) => y.status === 200).length === 1 && l.status === 412 && l.code === 'VERSION_CONFLICT' && (!master.includes(1 - w) || l.body.currentVersion === 1) && row.length === 1 && row[0][0] === vals[w] && row[0][1] === '1' && row[0][2] === users[w] && n === 1;
    return good || { 응답: x.map((y) => [y.status, y.code, y.body?.currentVersion]), 행: row, 감사: n };
  };
  const users = [O.me.user.id, O2.me.user.id];
  const put = (c, t, id, v) => () => c.put(`/integration/mappings/${t}/${id}`, { erpId: v }, 0);

  await r.part('1', async () => {
    await races(r, 20, '같은 품목 매핑 첫 등록', async () => { const id = await product(A, 'QA7A-14 품목'), v = [erp('a'), erp('b')]; return { run: [put(O, 'PRODUCT', id, v[0]), put(O2, 'PRODUCT', id, v[1])], check: one(id, v, users, [0, 1]) }; });
  });
  await r.part('1화면·5', async () => {
    const id = await product(A, 'QA7A-14 화면품목'), code = `Q14-${tag}-${seq}`, v = [erp('c'), erp('d')], ps = [];
    for (const [i, w] of ['A-OPS', 'A-OPS2'].entries()) {
      const p = await r.page(w);
      await go(p, `/admin/erp-mapping?target=PRODUCT&q=${code}`);
      await p.locator('tbody tr').first().locator('button, a').first().click();
      await dialog(p).getByLabel('대상 Item').fill(v[i]);
      ps.push(p);
    }
    const t = Date.now();
    await Promise.all(ps.map((p) => dialog(p).locator('button[type="submit"]').click()));
    await sleep(1500);
    const s = ps.map((p) => p.seen.find((x) => x.at >= t && x.m === 'PUT')?.s);
    r.eq([...s].sort(), [200, 412], '두 창 동시 저장: 하나만 200');
    const L = s.indexOf(412), p = ps[L];
    if (L < 0) return;
    const txt = await dialog(p).innerText();
    r.ok(txt.includes(TEXT.conflict) && txt.includes('최신 내용 불러오기'), '진 쪽의 안내', txt.slice(0, 300));
    r.eq(await dialog(p).getByLabel('대상 Item').inputValue(), v[L], '입력한 값은 지워지지 않음');
    await r.shot(p, 'mapping-conflict');
    await dialog(p).locator('[data-action="reload"]').click();
    await sleep(1000);
    r.note('최신 내용을 불러온 뒤의 칸', await dialog(p).getByLabel('대상 Item').inputValue());
    await dialog(p).getByLabel('대상 Item').fill(v[L]);
    const z = Date.now();
    await dialog(p).locator('button[type="submit"]').click();
    await sleep(1200);
    r.eq(p.seen.filter((x) => x.at >= z && x.m === 'PUT').map((x) => x.s), [200], '5: 자기 값으로 다시 저장 200');
    r.eq(mapRow(id).map((x) => x.slice(0, 2)), [[v[L], '2']], '5: version 2');
    const full = () => sql(`SELECT version, updated_at, updated_by FROM external_ref WHERE entity_id = ${lit(id)}`), b = full(), n = auditN(id);
    const y = await [O2, O][L].put(`/integration/mappings/PRODUCT/${id}`, { erpId: v[L] }, 2);
    r.eq([y.status, full(), auditN(id)], [200, b, n], '5: 같은 값 저장은 version·수정 시각·수정자·감사 그대로');
  });
  /** 같은 미매핑 고객을 쓰는 조치 필요 연동 요청 n건 */
  const requests = async (cust, n) => {
    const acc = (await R1.must('POST', '/accounts', { name: `QA7A-14 고객 ${cust}` })).id, con = (await R1.must('POST', '/contacts', { accountId: acc, name: '담당' })).id, qs = [];
    for (let i = 0; i < n; i++) qs.push(await wonQuote(R1, M, acc, con, `QA7A-14 ${cust}-${i}`, D['p:A']));
    return { acc, qs };
  };
  const reqOf = async (quote) => { for (let i = 0; i < 40; i++) { const it = (await R1.get(`/quotations/${quote}`)).body.integration; if (it?.status === 'ACTION_REQUIRED') return (await O.get(`/integration/requests/${it.requestId}`)).body; if (it?.status === 'SUCCEEDED') throw new Error('매핑이 없는데 성공했다'); await sleep(500); } throw new Error('연동 요청이 조치 필요가 되지 않음(Worker 확인)'); };
  const fix = (c, q, v) => () => c.put(`/integration/requests/${q.id}/mappings`, { customer: { erpCustomerId: v } }, q.version);
  const six = async (n, f) => { const out = []; for (let i = 0; i < n; i += 5) out.push(...(await Promise.all([...Array(Math.min(5, n - i)).keys()].map((j) => f(i + j))))); return out; };
  await r.part('2', async () => {
    const pool = await six(26, (i) => requests(`이${i}`, 1)); // 겹치지 않은 회차를 위해 여유분을 둔다
    await races(r, 20, '매핑 화면 API와 연동 요청 정정', async (i) => { const x = pool[i - 1]; if (!x) throw new Error('준비한 고객이 모자람'); const q = await reqOf(x.qs[0]), v = [`ERP-C-m${tag}${i}`, `ERP-C-r${tag}${i}`]; return { run: [put(O, 'CUSTOMER', x.acc, v[0]), fix(O2, q, v[1])], check: one(x.acc, v, users, [0]) }; });
  });
  await r.part('3', async () => {
    const pool = await six(14, (i) => requests(`삼${i}`, 2));
    await races(r, 10, '서로 다른 연동 요청 두 건', async (i) => { const x = pool[i - 1]; if (!x) throw new Error('준비한 고객이 모자람'); const [a, b] = [await reqOf(x.qs[0]), await reqOf(x.qs[1])], v = [`ERP-C-x${tag}${i}`, `ERP-C-y${tag}${i}`]; return { run: [fix(O, a, v[0]), fix(O2, b, v[1])], check: one(x.acc, v, users, []) }; });
  });
  await r.part('4', async () => {
    await races(r, 3, '두 기업이 같은 ERP ID', async () => { const a = await product(A, 'QA7 공통품목'), b = await product(B, 'QA7 공통품목'), v = erp('same'); return { run: [put(O, 'PRODUCT', a, v), put(BO, 'PRODUCT', b, v)], check: (x) => x.every((y) => y.status === 200) || x.map((y) => [y.status, y.code]) }; });
  });
});
