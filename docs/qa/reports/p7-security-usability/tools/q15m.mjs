// P7-QA-15 10단계의 되돌림 확인 4가지(PM 추가 2026-12-28): 역할 이름, Task 기한 변경, ERP 매핑 점검, 연동 품목 매핑 정정
//  A가 창을 연 사이 B가 저장 → A 저장 412 → 최신 내용 불러오기 → 저장. PASS = B의 값이 서버에 그대로
//  Task 기한은 A가 고치지 않은 상태로 저장을 눌러 옛 값이 B의 값을 덮는지 본다
//  역할 이름은 PM 기준(2026-12-28)으로 기대가 바뀌었다: 불러온 뒤 적은 값은 연 때의 이름과 같아도 저장돼야 한다. 31092e0까지의 실행은 옛 기대(B의 이름이 남음)로 판정했다
import { D, act, go, lit, mkTask, scenario, sleep, sql, today, wonQuote } from './lib.mjs';
import { TEXT, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'm'].filter(Boolean).join('-');
await scenario('P7-QA-15', '10: 412 뒤 불러와 저장할 때 남의 값이 옛 값으로 돌아가는가(4가지)', ['N'], async (r) => {
  await r.api('Q15-T1');
  const [A1, B, O, R1] = await Promise.all(['A-ADM1', 'A-MGR', 'A-OPS', 'A-REP1'].map((w) => r.api(w))), tag = Date.now().toString(36), all = [];
  const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id;
  const product = async (k) => { const code = `Q15M${k}-${tag}`, id = (await A1.must('POST', '/products', { code, name: `QA7A-15m ${k}`, type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true })).id, x = await O.put(`/integration/mappings/PRODUCT/${id}`, { erpId: `ERP-I-0${k}-${tag}`, erpUom: 'EA' }, 0); if (x.status !== 200) throw new Error(`매핑 준비 ${x.status} ${x.code}`); return { id, code }; };
  const ref = (id) => { const [x] = sql(`SELECT external_id, external_uom, version FROM external_ref WHERE entity_id = ${lit(id)}`); return { Item: x[0], 단위: x[1], version: x[2] }; };
  const press = (p) => dialog(p).locator('button[type="submit"]').first().click({ timeout: 4000 }).then(() => '누름', async () => ((await dialog(p).locator('button[type="submit"]').first().isDisabled().catch(() => false)) ? '저장 단추가 꺼져 있음' : '누를 수 없음'));
  const flow = async (name, { who, open, other, read, path, after, check, want = 'B의 값이 서버에 그대로' }) => r.part(name, async () => {
    const p = await r.page(who), w = (t) => p.seen.filter((x) => x.at >= t && x.m !== 'GET' && x.p.startsWith(path)).map((x) => [x.m, x.p, x.s, x.code]), t0 = Date.now();
    await open(p);
    const x = { 창: name, 처음: await read() };
    x['B의 저장'] = await other();
    x['B 저장 뒤'] = await read();
    x.첫저장 = await press(p); await sleep(1800);
    x['첫 저장의 요청'] = w(t0);
    x['412 안내'] = (await dialog(p).innerText().catch(() => '')).includes(TEXT.conflict);
    await r.shot(p, `${name}-412`);
    x.불러옴 = await dialog(p).locator('[data-action="reload"]').click({ timeout: 4000 }).then(() => true, () => false); await sleep(1500);
    x['불러온 뒤의 칸'] = await dialog(p).locator('input:not([type=radio])').evaluateAll((e) => e.map((i) => [i.name, i.value])).catch(() => null);
    await after?.(p);
    await r.shot(p, `${name}-불러온 뒤`);
    const t1 = Date.now();
    x.둘째저장 = await press(p); await sleep(1800);
    x['둘째 저장의 요청'] = w(t1);
    x.마지막 = await read();
    await r.shot(p, `${name}-저장 뒤`);
    all.push(x); r.file('restore.json', all);
    r.ok(x['B의 저장'] === 200 && JSON.stringify(x.처음) !== JSON.stringify(x['B 저장 뒤']), `${name}: 준비(B가 바꿈)`, [x.처음, x['B 저장 뒤']]);
    r.ok(x['첫 저장의 요청'].some((y) => y[2] === 412) && x['412 안내'] && x.불러옴, `${name}: 첫 저장 412와 안내, 최신 내용을 불러옴`, x);
    r.ok(check(x), `${name}: ${want}`, x);
    await r.closePages();
  });
  const src = D['role:R11'].id, opened = `QA7A 15m역할 ${tag}`, theirs = `QA7A 15m역할B ${tag}`, role = await A1.must('POST', '/admin/roles', { name: opened, sourceRoleId: src });
  const roleNow = async () => (await A1.get(`/admin/roles/${role.id}`)).body;
  await flow('역할 이름', { who: 'A-ADM2', path: '/admin/roles', read: async () => { const b = await roleNow(); return { 이름: b.name, version: b.version }; },
    open: async (p) => { await go(p, `/admin/roles?role=${role.id}`); await doAction(p, 'update', '이름'); await dialog(p).getByLabel('역할 이름').fill(`QA7A 15m역할A ${tag}`); },
    other: async () => (await A1.patch(`/admin/roles/${role.id}`, { name: theirs }, (await roleNow()).version)).status,
    after: (p) => dialog(p).getByLabel('역할 이름').fill(opened), want: '불러온 뒤 적은 이름이 연 때의 이름과 같아도 저장됨', check: (x) => x['둘째 저장의 요청'].at(-1)?.[2] === 200 && x.마지막.이름 === opened });
  const task = await mkTask(B, `QA7A-15m 기한 ${tag}`, { ownerUserId: D['u:Q15-T1'] }), tp = `/tasks/${task.id}`, due = '2027-02-15';
  await flow('Task 기한 변경', { who: 'Q15-T1', path: tp, read: async () => { const b = (await B.get(tp)).body; return { 기한: b.dueDate, 시각: b.dueAt, version: b.version }; },
    open: async (p) => { await go(p, `/tasks?task=${task.id}`); await doAction(p, 'change-due', '기한 변경'); await dialog(p).getByLabel(/^새 기한/).last().waitFor(); },
    other: async () => (await act(B, tp, 'change-due', { dueDate: due })).status, check: (x) => x.마지막.기한 === due && x.처음.기한 === today() });
  const p1 = await product('점검');
  await flow('ERP 매핑 점검', { who: 'A-OPS2', path: '/integration/mappings', read: async () => ref(p1.id),
    open: async (p) => { await go(p, `/admin/erp-mapping?target=PRODUCT&q=${encodeURIComponent(p1.code)}`); await p.locator('tbody tr').first().locator('button, a').first().click(); await dialog(p).getByLabel('대상 Item').fill(`ERP-I-A-${tag}`); },
    other: async () => (await O.put(`/integration/mappings/PRODUCT/${p1.id}`, { erpId: ref(p1.id).Item, erpUom: 'BOX' }, 1)).status, check: (x) => x.마지막.단위 === 'BOX' && x.마지막.Item === `ERP-I-A-${tag}` });
  // 고객 매핑이 없는 요청이라 조치 필요로 남고, 품목은 이미 매핑돼 있어 '매핑 정정'이 된다
  let p2, id;
  await r.part('연동 준비', async () => {
    p2 = await product('연동');
    const a = (await R1.must('POST', '/accounts', { name: `QA7A-15m ERP고객 ${tag}` })).id, con = (await R1.must('POST', '/contacts', { accountId: a, name: '담당' })).id, q = await wonQuote(R1, B, a, con, `QA7A-15m ERP ${tag}`, p2.id);
    for (let i = 0; i < 60 && !id; i++) { const it = (await R1.get(`/quotations/${q}`)).body.integration; if (it?.status === 'ACTION_REQUIRED') id = it.requestId; else await sleep(500); }
    if (!id) throw new Error('연동 요청이 조치 필요가 되지 않음');
  });
  const q1 = async () => (await O.get(`/integration/requests/${id}`)).body;
  if (id) await flow('연동 품목 매핑 정정', { who: 'A-OPS2', path: `/integration/requests/${id}`, read: async () => { const b = await q1(); return { ...ref(p2.id), 요청version: b.version, 상태: b.status }; },
    open: async (p) => { await go(p, `/admin/integrations?request=${id}`); await p.locator('[data-action="map-line"]').first().click(); await dialog(p).getByLabel('대상 Item').fill(`ERP-I-L-${tag}`); },
    other: async () => (await O.put(`/integration/requests/${id}/mappings`, { lines: [{ lineNo: 1, erpItemId: ref(p2.id).Item, erpUom: 'BOX' }] }, (await q1()).version)).status, check: (x) => x.마지막.단위 === 'BOX' && x.마지막.Item === `ERP-I-L-${tag}` });
});
