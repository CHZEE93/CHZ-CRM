// 고객사 수정 창의 주소 목록만 깊이 본다(1da030c의 12-목록 '(2) 둘 다 고침' FAIL 확인용). 412 뒤 불러온 화면의 줄 수, 안내 문구, 저장 단추, 이어서 누른 결과와 서버의 값
import { D, go, scenario, sleep } from './lib.mjs';
import { S, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'a'].filter(Boolean).join('-');
const J = (x) => JSON.stringify(x);
await scenario('P7-QA-15', '12-주소: 둘 다 주소를 고친 뒤 불러오기', ['N'], async (r) => {
  await r.api('Q15-T1');
  const B = await r.api('A-MGR'), u = D['u:Q15-T1'], tag = Date.now().toString(36), rows = [];
  let seq = 0;
  const addr = (line1, type = 'BILLING', isDefault = true) => ({ type, line1, city: '서울', country: 'KR', isDefault });
  const KEYS = ['type', 'line1', 'city', 'country', 'isDefault'];
  const tidy = (a) => Object.fromEntries(KEYS.map((k) => [k, a?.[k] ?? '']));
  const shown = async (p) => { const e = await dialog(p).locator('[name^="addresses."]').evaluateAll((l) => l.map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value])), out = []; for (const [n, v] of e) { const [, i, k] = n.split('.'); (out[i] ??= {})[k] = v; } return out.filter(Boolean).map(tidy); };
  const L = (p, i, k = 'line1') => dialog(p).locator(`[name="addresses.${i}.${k}"]`);
  const type = async (l, v) => { await l.click(); await l.press('Control+A'); await l.press('Delete'); await l.pressSequentially(v); };
  const add = async (p, i, v) => { await dialog(p).locator('[data-action="add-address"]').click(); await type(L(p, i), v); };
  const REPS = Number(process.env.QA_REPS ?? 3), one = (v) => (p) => type(L(p, 0), v), S2 = addr('처음 2', 'SHIPPING', false), S3 = addr('B가 더함', 'SHIPPING', false);
  const del = (i) => (p) => dialog(p).locator(`[data-address-row="${i}"] button`).click();
  const reopen = async (p, foot) => { await dialog(p).getByRole('button', { name: '취소', exact: true }).last().click(); await sleep(500); const d = p.getByRole('button', { name: /버리|나가기|닫기/ }).last(); if (await dialog(p).count() && await d.isVisible().catch(() => false)) await d.click(); await sleep(600); await doAction(p, 'update', '수정'); await L(p, 0).waitFor(); await sleep(400); };
  const ADDED = { was: 1, a: one('A가 고침'), b: [addr('처음 1'), S3] };
  const CASES = { // n: 되풀이 수. B는 한 가지씩만 바꾼다
    'B 더함': { ...ADDED, n: REPS },
    'B 고침': { was: 2, a: one('A가 고침'), b: [addr('B가 고침'), S2], n: REPS },
    'B 다른 줄 고침': { was: 2, a: one('A가 고침'), b: [addr('처음 1'), addr('B가 고침', 'SHIPPING', false)], n: REPS },
    'B 지움': { was: 2, a: one('A가 고침'), b: [addr('처음 1')], n: REPS },
    'B 모두 지움': { was: 1, a: one('A가 고침'), b: [], n: REPS },
    'B 고치고 더함': { was: 1, a: one('A가 고침'), b: [addr('B가 고침'), S3], n: REPS },
    'A 더함 B 고침': { was: 1, a: (p) => add(p, 1, 'A가 더함'), b: [addr('B가 고침')], n: 1 },
    'A 지움 B 고침': { was: 2, a: del(1), b: [addr('B가 고침'), S2], n: REPS },
    '피하기1 둘째 줄의 주소만 다시 적음': { ...ADDED, then: (p) => type(L(p, 1), 'A가 둘째 줄에 적음') },
    '피하기1 둘째 줄의 필수 칸을 모두 다시 적음': { ...ADDED, then: async (p) => { await L(p, 1, 'type').selectOption('BILLING'); await L(p, 1, 'type').selectOption('SHIPPING'); await type(L(p, 1), 'A가 둘째 줄에 적음'); await type(L(p, 1, 'country'), 'KR'); } },
    '피하기1 둘째 줄을 지움': { ...ADDED, then: del(1) },
    '피하기2 창을 닫고 다시 열어 고침': { ...ADDED, then: async (p) => { await reopen(p); await one('A가 다시 고침')(p); }, fresh: true },
  };
  // 새 HEAD용 8가지(PM 2026-12-29): B가 더함·지움·모두 지움·고침 × A가 고침·안 고침. 지움과 모두 지움은 3회씩. A 안 고침 = 표시명만 고쳐 412를 만든다
  // PASS = 보이던 줄과 저장된 줄이 같음. A가 고친 경우 B의 변경이 빠지는 것은 잔여 위험(PM 결정). A가 안 고쳤는데 B의 목록이 되돌아가거나 화면에 없던 줄이 저장되면 FAIL, 바로 알림
  const rename = async (p) => type(dialog(p).locator('[name="name"]'), `QA7A-15a 이름고침 ${tag}${++seq}`), EIGHT = {};
  for (const [k, c] of Object.entries({ 'B 더함': CASES['B 더함'], 'B 지움': CASES['B 지움'], 'B 모두 지움': CASES['B 모두 지움'], 'B 고침': CASES['B 고침'] })) {
    const n = k.includes('지움') ? 3 : 1;
    EIGHT[`${k}, A 고침`] = { ...c, n };
    EIGHT[`${k}, A 안 고침`] = { ...c, n, a: rename, idle: true };
  }
  for (const k of ['B 고치고 더함', 'A 더함 B 고침', 'A 지움 B 고침']) EIGHT[`덧붙임 ${k}`] = { ...CASES[k], n: 1 }; // 1da030c에서 FAIL이던 나머지
  for (const [part, set] of [['12-주소', CASES], ['12-주소 8가지', EIGHT]]) await r.part(part, async () => {
    const jobs = Object.entries(set).flatMap(([k, c]) => Array.from({ length: c.n ?? 1 }, (_, i) => [c.n > 1 ? `${k} ${i + 1}회` : k, c]));
    for (const [name, c] of jobs) {
      const before = [addr('처음 1'), addr('처음 2', 'SHIPPING', false)].slice(0, c.was);
      const { id } = await B.must('POST', '/accounts', { name: `QA7A-15a 주소 ${tag}${++seq}`, ownerUserId: u, addresses: before, duplicateOverrideReason: 'QA 시험 자료' }), path = `/accounts/${id}`;
      const read = async () => (await B.get(path)).body.addresses.map(tidy);
      const p = await r.page('Q15-T1'), sent = [], x = { 경우: name };
      rows.push(x);
      try {
        p.on('response', (z) => { const q = z.request(); if (q.method() === 'PATCH' && q.url().endsWith(path)) sent.push({ 응답: z.status(), 본문: q.postData() }); });
        await go(p, path); await doAction(p, 'update', '수정'); await L(p, 0).waitFor(); await sleep(300);
        await c.a(p);
        x['A가 고친 화면'] = await shown(p);
        const save = dialog(p).locator('button[type="submit"]').first(), foot = () => dialog(p).evaluate((d) => d.innerText.match(/필수 항목.*|변경한 내용이 없습니다.*/)?.[0] ?? '');
        const w = await B.patch(path, { addresses: c.b }, (await B.get(path)).body.version);
        x['B 목록'] = await read();
        x['B 저장'] = [w.status, x['B 목록'].map((a) => a.line1)];
        await save.click(); await sleep(1200);
        await p.getByRole('button', { name: '최신 내용 불러오기' }).last().click(); await sleep(1500);
        const look = async (k) => { x[k] = { 목록: await shown(p), 저장꺼짐: await save.isDisabled(), 아래글: await foot() }; await dialog(p).locator('[data-slot="addresses"]').scrollIntoViewIfNeeded(); await r.shot(p, `${name}-${k}`); await dialog(p).locator('[data-action="add-address"]').scrollIntoViewIfNeeded(); await r.shot(p, `${name}-${k}-아래`); };
        await look('불러온 뒤');
        if (c.then) { await c.then(p); await sleep(400); await look('이어서 고친 뒤'); }
        const last = await shown(p), n = sent.length;
        const off = await save.isDisabled();
        if (!off) { await save.click(); await sleep(1800); }
        x['둘째 저장'] = off ? '저장 단추가 꺼져 있음' : sent.slice(n);
        x['창이 남음'] = await save.isVisible().catch(() => false);
        await r.shot(p, `${name}-저장 뒤`);
        const end = (x['마지막 서버'] = await read());
        r.ok(sent[0]?.응답 === 412, `${name}: 준비(첫 저장 412)`, sent[0]);
        if (c.idle) r.ok(J(x['불러온 뒤'].목록) === J(x['B 목록']), `${name}: 불러온 뒤 B의 최신 목록이 보임`, { B: x['B 목록'], 화면: x['불러온 뒤'].목록 });
        else if (c.then == null) r.ok(J(x['불러온 뒤'].목록) === J(x['A가 고친 화면']), `${name}: 불러온 뒤 A가 고친 목록 그대로 보임`, { A: x['A가 고친 화면'], 화면: x['불러온 뒤'].목록 });
        r.ok(!off && sent.at(-1)?.응답 === 200, `${name}: 다시 저장됨`, { 둘째: x['둘째 저장'], 아래글: x['불러온 뒤'].아래글 });
        const ghost = end.filter((a) => !last.some((b) => J(b) === J(a)));
        if (sent.at(-1)?.응답 === 200) r.ok(!ghost.length, ghost.length ? `${name}: 바로 보고 - 화면에 없던 줄이 저장됨` : `${name}: 화면에 없던 줄이 저장되지 않음`, ghost);
        if (c.idle) { r.ok(J(end) === J(x['B 목록']), `${name}: B의 목록이 서버에 그대로(되돌아가면 바로 보고)`, { B: x['B 목록'], 마지막: end }); r.note(`${name}: 둘째 저장 본문에 주소가 있는가`, sent.at(-1)); }
        else if (c.fresh) r.ok(J(end.map((a) => a.line1)) === J(['A가 다시 고침', 'B가 더함']), `${name}: A의 값이 저장되고 B가 더한 줄이 남음`, end);
        else r.note(`${name}: B의 변경이 마지막 서버에 남았는가(보인 채로 빠지면 잔여 위험, 안 보인 채로 빠지면 FAIL 후보)`, { B: x['B 저장'][1], 마지막: end.map((a) => a.line1) });
        r.ok(J(last) === J(end), `${name}: 저장 직전에 보인 목록과 저장된 목록이 같음`, { 화면: last, 서버: end });
      } catch (e) { r.ok(false, `${name}: 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0]); await r.shot(p, `중단-${name}`).catch(() => {}); }
      r.file('address-reload.json', rows);
      await p.context().close().catch(() => {});
    }
  });
});
