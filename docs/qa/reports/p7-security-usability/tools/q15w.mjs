// P7-QA-15 보강 6: 저장하지 않은 품목이 남은 견적에서 다른 저장(견적 조건 수정)이 성공한 뒤 접근을 잃으면, 품목 입력이 사라졌다고 알리는가.
// 바뀐 forms/unsaved.ts가 "붙든 뒤 저장이 하나라도 성공하면 잃은 것이 아니다"로 셈해서 넣은 확인. 대조 = 조건 수정을 하지 않은 같은 흐름.
// PM 결정(2026-12-28): 한 입력 묶음의 저장 성공은 다른 묶음의 미저장 안내를 지우지 않는다. 그래서 양쪽 순서를 본다: 조건 저장 뒤 품목 미저장(견적), 품목 저장 뒤 조건 미저장(견적 역순)
import { D, act, go, inputsOf, mkOpp, mkQuote, pathOf, refocus, rev, scenario, sleep, textOf } from './lib.mjs';
import { S, TEXT, dialog } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'w'].filter(Boolean).join('-');
await scenario('P7-QA-15', '보강: 다른 저장이 성공한 뒤의 미저장 품목', ['N'], async (r) => {
  const M = await r.api('A-MGR'), rows = [], u = D['u:Q15-T1'];
  await r.part('견적', async () => {
    const list = [];
    for (const [i, [other, how]] of [[true, '창 복귀'], [true, '창 복귀'], [true, '바로 저장'], [true, '바로 저장'], [false, '창 복귀'], [false, '바로 저장']].entries()) {
      const o = await mkOpp(M, D['acc:15'].id, `QA7A-15w ${i} ${Date.now().toString(36)}`, { primaryContactId: D['acc:15'].con, ownerUserId: u }), q = await mkQuote(M, o.id, D['p:A'], D['acc:15'].con), p = await r.page('Q15-T1');
      await go(p, `/quotes/${q.id}`);
      await p.getByLabel('1행 수량').fill('55');
      let 조건수정 = null;
      if (other) {
        const t = Date.now();
        await p.locator('[data-slot="quotation-document"] [data-action="update"]').click();
        await dialog(p).getByLabel('조건 문구').fill(`QA7A 조건 ${i}`);
        await dialog(p).locator('button[type="submit"]').click();
        await sleep(1500);
        조건수정 = p.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => [x.s, x.code]);
      }
      list.push({ p, o, q, other, how, 조건수정, before: (await inputsOf(p)).includes('55') });
    }
    await sleep(16000);
    for (const { p, o, q, other, how, 조건수정, before } of list) {
      const a = await act(M, `/opportunities/${o.id}`, 'transfer', { ownerUserId: D['u:A-REP2'] });
      if (a.status !== 200) throw new Error(`이관 ${a.status}`);
      const t = Date.now(), line = [];
      if (how === '창 복귀') await refocus(p); else await p.locator(S.saveLines).first().click({ timeout: 4000 });
      while (Date.now() - t < 6000) { if (await p.getByText(TEXT.lost).count()) line.push(Date.now() - t); await sleep(50); }
      rows.push({ '먼저 조건을 저장함': other, 조건수정, '품목 입력이 있었음': before, 방법: how, 응답: p.seen.filter((x) => x.at >= t && x.s >= 400).map((x) => [x.m, x.p.split('?')[0].split('/')[1], x.s]), '입력이 남음': (await inputsOf(p)).includes('55'), '없음 안내': (await textOf(p)).includes('찾을 수 없습니다'), '줄 ms': line.length ? [line[0], line.at(-1)] : null, '서버 수량': (await rev(M, q.id)).lines[0].quantity, 주소: pathOf(p) });
      await r.shot(p, `${other ? '조건저장' : '대조'}-${how}`);
    }
    r.file('other-write.json', rows);
    r.ok(rows.filter((x) => x['먼저 조건을 저장함']).every((x) => x.조건수정?.[0]?.[0] === 200 && x['품목 입력이 있었음']), '준비: 조건 저장 200, 품목 입력은 남아 있음', rows.map((x) => [x.조건수정, x['품목 입력이 있었음']]));
    for (const x of rows) r.ok(x['입력이 남음'] || x['줄 ms']?.[1] > 5500, `${x['먼저 조건을 저장함'] ? '조건을 저장한 뒤' : '대조'}, ${x.방법}: 품목 입력이 사라졌으면 저장되지 않았다고 알림`, x);
  });
  await r.part('견적 역순', async () => {
    const list = [], out = [], V = 'QA7A 미저장 조건';
    for (const [i, [first, how]] of [[true, '창 복귀'], [true, '창 복귀'], [true, '바로 저장'], [true, '바로 저장'], [false, '창 복귀'], [false, '바로 저장']].entries()) {
      const o = await mkOpp(M, D['acc:15'].id, `QA7A-15wr ${i} ${Date.now().toString(36)}`, { primaryContactId: D['acc:15'].con, ownerUserId: u }), q = await mkQuote(M, o.id, D['p:A'], D['acc:15'].con), p = await r.page('Q15-T1');
      await go(p, `/quotes/${q.id}`);
      let 품목저장 = null;
      if (first) { const t = Date.now(); await p.getByLabel('1행 수량').fill('7'); await p.locator(S.saveLines).first().click(); await sleep(1500); 품목저장 = p.seen.filter((x) => x.at >= t && x.m === 'PUT').map((x) => [x.s, x.code]); }
      await p.locator('[data-slot="quotation-document"] [data-action="update"]').click();
      await dialog(p).getByLabel('조건 문구').fill(V);
      list.push({ p, o, q, first, how, 품목저장, before: (await inputsOf(p)).includes(V) });
    }
    await sleep(16000);
    for (const { p, o, q, first, how, 품목저장, before } of list) {
      const a = await act(M, `/opportunities/${o.id}`, 'transfer', { ownerUserId: D['u:A-REP2'] });
      if (a.status !== 200) throw new Error(`이관 ${a.status}`);
      const t = Date.now(), line = [];
      if (how === '창 복귀') await refocus(p); else await dialog(p).locator('button[type="submit"]').first().click();
      while (Date.now() - t < 6000) { if (await p.getByText(TEXT.lost).count()) line.push(Date.now() - t); await sleep(50); }
      const sv = await rev(M, q.id);
      out.push({ '먼저 품목을 저장함': first, 품목저장, '조건 입력이 있었음': before, 방법: how, 응답: p.seen.filter((x) => x.at >= t && x.s >= 400).map((x) => [x.m, x.p.split('?')[0].split('/')[1], x.s]), '입력이 남음': (await inputsOf(p)).includes(V), '없음 안내': (await textOf(p)).includes('찾을 수 없습니다'), '줄 ms': line.length ? [line[0], line.at(-1)] : null, '서버 수량·조건': [sv.lines[0].quantity, sv.terms ?? null], 주소: pathOf(p) });
      await r.shot(p, `역순-${first ? '품목저장' : '대조'}-${how}`);
    }
    r.file('other-write-reverse.json', out);
    r.ok(out.filter((x) => x['먼저 품목을 저장함']).every((x) => x.품목저장?.[0]?.[0] === 200 && x['조건 입력이 있었음']), '준비: 품목 저장 200, 조건 입력은 남아 있음', out.map((x) => [x.품목저장, x['조건 입력이 있었음']]));
    for (const x of out) r.ok(x['입력이 남음'] || x['줄 ms']?.[1] > 5500, `${x['먼저 품목을 저장함'] ? '품목을 저장한 뒤' : '대조'}, ${x.방법}: 조건 입력이 사라졌으면 저장되지 않았다고 알림`, x);
  });
});
