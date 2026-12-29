// P7-QA-15 10단계 보강(관찰): 412 뒤 최신 내용을 불러오면 고치지 않은 칸에 무엇이 보이고, 연 때의 값을 일부러 다시 적어 저장하면 무엇이 저장되는가. 매핑 점검(동등 단위), 상품(기준가)
import { D, go, lit, scenario, sleep, sql } from './lib.mjs';
import { dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'u'].filter(Boolean).join('-');
void D;
await scenario('P7-QA-15', '10 보강: 불러온 뒤 화면의 칸과 저장되는 값', ['N'], async (r) => {
  const [A1, O] = await Promise.all(['A-ADM1', 'A-OPS'].map((w) => r.api(w))), tag = Date.now().toString(36), rows = [];
  const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id, submit = (p) => dialog(p).locator('button[type="submit"]').first();
  const mk = async (k) => { const code = `Q15U${k}-${tag}`; return { code, id: (await A1.must('POST', '/products', { code, name: `QA7A-15u ${k}`, type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true })).id }; };
  const flow = (name, { who, open, other, field, old, now, retype }) => r.part(name, async () => {
    const p = await r.page(who); await open(p); await other();
    await submit(p).click(); await sleep(1500);
    await dialog(p).locator('[data-action="reload"]').click(); await sleep(1500);
    const f = dialog(p).getByLabel(field).first(), x = { 창: name, 칸: field, '연 때 값': old, 'B가 저장한 값': await now(), '불러온 뒤 칸에 보이는 값': await f.inputValue(), '일부러 다시 적음': retype };
    if (retype) { await f.fill(''); await f.pressSequentially(old); }
    x['저장 직전 칸'] = await f.inputValue(); await r.shot(p, `${name}-저장 직전`);
    const t = Date.now(); x['저장 단추 꺼짐'] = await submit(p).isDisabled();
    const sent = []; p.on('request', (q) => { if (q.method() !== 'GET' && q.url().includes('/api/v1/')) sent.push(q.postData()); });
    if (!x['저장 단추 꺼짐']) await submit(p).click(); await sleep(1500);
    Object.assign(x, { 보낸본문: sent, 응답: p.seen.filter((y) => y.at >= t && y.m !== 'GET').map((y) => y.s), '서버에 저장된 값': await now() });
    await r.shot(p, `${name}-저장 뒤`); rows.push(x); r.file('shown-vs-saved.json', rows); r.note(name, x);
    r.ok(x.응답.includes(200), `${name}: 저장됨`, x.응답); await r.closePages();
  });
  for (const retype of [false, true]) {
    const s = retype ? '다시 적음' : '그대로', m = await mk(`매핑${s}`), g = await mk(`상품${s}`);
    await O.put(`/integration/mappings/PRODUCT/${m.id}`, { erpId: `ERP-I-U0-${m.code}`, erpUom: 'EA' }, 0);
    await flow(`매핑 점검 단위 ${s}`, { who: 'A-OPS2', retype, field: '동등 단위', old: 'EA', now: async () => sql(`SELECT external_uom FROM external_ref WHERE entity_id = ${lit(m.id)}`)[0][0],
      open: async (p) => { await go(p, `/admin/erp-mapping?target=PRODUCT&q=${encodeURIComponent(m.code)}`); await p.locator('tbody tr').first().locator('button, a').first().click(); await dialog(p).getByLabel('대상 Item').fill(`ERP-I-U1-${m.code}`); },
      other: () => O.put(`/integration/mappings/PRODUCT/${m.id}`, { erpId: `ERP-I-U0-${m.code}`, erpUom: 'BOX' }, 1) });
    await flow(`상품 기준가 ${s}`, { who: 'A-ADM2', retype, field: '기준가', old: '1000', now: async () => (await A1.get(`/products/${g.id}`)).body.basePrice,
      open: async (p) => { await go(p, `/products/${g.id}`); await doAction(p, 'update', '수정'); await dialog(p).getByLabel('명칭').first().fill(`QA7A-15u A ${s}`); },
      other: () => A1.patch(`/products/${g.id}`, { basePrice: '2345.0000' }, 1) });
  }
});
