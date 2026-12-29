// P7-QA-15의 11단계(PM 결정 2026-12-28): 견적 품목을 저장하는 동안 입력·행 추가·삭제·저장 버튼이 잠기는가. 실제 서버의 응답을 3초 늦춘다
//  실패(412: B가 먼저 저장)와 성공을 한 번씩. PASS = 저장 중 각 조작이 막히고 저장 요청은 1건, 실패 뒤 잠금이 풀리고 입력이 남음. 저장 중에 고친 값이 말없이 사라지면 FAIL
//  f67265a에서 돌려 보지 못했다(qa2를 내린 뒤에 씀)
import { D, go, line, mkOpp, mkQuote, rev, scenario, sleep, textOf } from './lib.mjs';
import { S, TEXT } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'l'].filter(Boolean).join('-');
const DELAY = 3000;
await scenario('P7-QA-15', '11: 견적 품목 저장 중 잠금', ['N'], async (r) => {
  await r.api('Q15-T1');
  const B = await r.api('A-MGR'), acc = D['acc:15'], rows = [], tag = Date.now().toString(36);
  for (const kind of ['실패(412)', '성공']) await r.part(`11-${kind}`, async () => {
    const o = await mkOpp(B, acc.id, `QA7A-15l ${kind} ${tag}`, { primaryContactId: acc.con, ownerUserId: D['u:Q15-T1'] }), q = await mkQuote(B, o.id, D['p:A'], acc.con), path = `/quotations/${q.id}/revisions/1/lines`;
    await B.must('PUT', path, { lines: [line(D['p:A'], '2'), line(D['p:A'], '3')] }, (await rev(B, q.id)).version); // 삭제를 시도할 수 있게 두 행
    const p = await r.page('Q15-T1'), qty = (n) => p.getByLabel(`${n}행 수량`), rowsN = () => p.locator('[data-action="delete-line"]').count(), puts = [];
    await go(p, `/quotes/${q.id}`);
    await qty(1).fill('55');
    if (kind !== '성공') await B.must('PUT', path, { lines: [line(D['p:A'], '77'), line(D['p:A'], '78')] }, (await rev(B, q.id)).version);
    await p.route(`**/api/v1${path}`, async (x) => { if (x.request().method() !== 'PUT') return x.fallback(); const n = { 시작: Date.now(), 본문: x.request().postData() }; puts.push(n); const y = await x.fetch(); await sleep(DELAY); n.끝 = Date.now(); n.응답 = y.status(); return x.fulfill({ response: y }); });
    const t = Date.now(), tries = [];
    await p.locator(S.saveLines).first().click();
    for (const w = Date.now(); !puts.length && Date.now() - w < 3000;) await sleep(20);
    const inFlight = () => puts.length > 0 && !puts[0].끝;
    /** 저장 중 조작 하나: 사용자가 하듯 눌러 보고 바뀐 것이 있는지 본다. 저장이 이미 끝났으면 근거로 쓰지 않는다 */
    const attempt = async (name, act, state) => { const a = JSON.stringify(await state()), at = Date.now() - t; await act().catch(() => {}); await sleep(80); const b = JSON.stringify(await state()); tries.push({ 조작: name, ms: at, '저장 중이었나': inFlight(), 막힘: a === b, 앞: a, 뒤: b }); };
    const quick = { timeout: 250 };
    await attempt('다른 칸 입력(2행 수량)', async () => { await qty(2).click(quick); await p.keyboard.type('9'); }, () => qty(2).inputValue(quick).catch(() => null));
    await attempt('저장한 칸 입력(1행 수량)', async () => { await qty(1).click(quick); await p.keyboard.type('9'); }, () => qty(1).inputValue(quick).catch(() => null));
    await attempt('행 삭제', () => p.locator('[data-action="delete-line"]').last().click(quick), rowsN);
    await attempt('행 추가(카탈로그 열기)', () => p.locator('[data-action="open-catalog"]').click(quick), () => p.locator('[data-action="close-catalog"]').count());
    if (await p.locator('[data-action="close-catalog"]').count()) await p.locator('[data-action="close-catalog"]').click(quick).catch(() => {});
    await attempt('행 추가(품목 검색)', async () => { await p.getByLabel('품목 검색', { exact: true }).click(quick); await p.keyboard.type('QA7'); }, () => p.getByLabel('품목 검색', { exact: true }).inputValue(quick).catch(() => null));
    await attempt('다시 저장', () => p.locator(S.saveLines).first().click(quick), async () => puts.length);
    const during = [await qty(1).inputValue(quick).catch(() => null), await qty(2).inputValue(quick).catch(() => null), await rowsN()];
    await r.shot(p, `${kind}-저장 중`);
    for (const w = Date.now(); !puts[0]?.끝 && Date.now() - w < 8000;) await sleep(50);
    await sleep(1500);
    const values = [await qty(1).inputValue(quick).catch(() => null), await qty(2).inputValue(quick).catch(() => null), await rowsN()], server = (await rev(B, q.id)).lines.map((l) => l.quantity), text = await textOf(p);
    const editable = await qty(1).isEditable({ timeout: 1000 }).catch(() => false);
    await r.shot(p, `${kind}-저장 뒤`);
    const x = { 경우: kind, 요청: puts, 시도: tries, '저장 중 값(1행, 2행, 행 수)': during, '저장 뒤 값': values, '저장 뒤 고칠 수 있음': editable, 서버수량: server, '412 안내': text.includes(TEXT.conflict) };
    rows.push(x);
    r.file('save-lock.json', rows);
    r.ok(puts[0]?.응답 === (kind === '성공' ? 200 : 412), `${kind}: 준비(저장 응답)`, puts.map((y) => y.응답));
    const used = tries.filter((y) => y['저장 중이었나']);
    r.ok(used.length === tries.length, `${kind}: 조작 6가지를 모두 저장 중에 시도함`, tries.map((y) => [y.조작, y.ms, y['저장 중이었나']]));
    for (const y of used) r.ok(y.막힘, `${kind}: 저장 중 막힘 - ${y.조작}`, [y.앞, y.뒤]);
    r.eq(puts.length, 1, `${kind}: 저장 요청은 1건`);
    r.ok(JSON.stringify(values) === JSON.stringify(during), `${kind}: 저장 중 보이던 값이 말없이 사라지거나 바뀌지 않음`, [during, values]);
    if (kind === '성공') r.ok(Number(server[0]) === Number(String(values[0]).replaceAll(',', '')) && Number(server[1]) === Number(String(values[1]).replaceAll(',', '')), `${kind}: 화면과 서버의 값이 같음`, [values, server]);
    else {
      r.ok(editable && Number(String(values[0]).replaceAll(',', '')) === 55, `${kind}: 잠금이 풀리고 입력이 남음`, [editable, values]);
      r.ok(x['412 안내'] && server.map(Number).join() === '77,78', `${kind}: 412 안내, 서버는 B의 값`, server);
    }
    await r.closePages();
  });
});
