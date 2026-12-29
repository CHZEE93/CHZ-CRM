// P7-QA-15 보강 4(8단계의 나머지): 저장 중 창이 내려간 뒤 저장이 실패로 끝나면 "입력하던 내용은 저장되지 않았습니다."가 보이는가.
// 조건은 q15z와 같다(조회 범위 기업 전체 → 본인, Task 권한 제거, 창 복귀, 곧바로 저장). 실패는 모두 실제 서버의 응답이다:
//   404 = 남의 거래라 범위에서 벗어남, 412 = 그사이 매니저가 먼저 고침. 대조 = 성공(줄이 없어야 한다)
// 끊김 = 서버에는 닿았으나 응답을 못 받음 / 닿지도 않음: 결과를 알 수 없으므로 관찰만 한다(PM 결정 2026-12-28)
import { D, grantsOf, inputsOf, mkOpp, pathOf, refocus, role, scenario, setGrants, sleep, textOf } from './lib.mjs';
import { S, TEXT, dialog } from './selectors.mjs';
import { editOpp } from './ui.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'f'].filter(Boolean).join('-');
await scenario('P7-QA-15', '보강: 저장 실패와 안내', ['N'], async (r) => {
  const [A, M, T] = [await r.api('A-ADM1'), await r.api('A-MGR'), await r.api('Q15-T1')], id = D['role:Q15'].id, full = grantsOf(await role(A, id)), rows = [];
  const wide = Object.fromEntries(Object.entries(full).map(([k, v]) => [k, /^(opportunity|report)[.]/.test(k) ? 'COMPANY' : v]));
  const noTask = Object.fromEntries(Object.entries(full).filter(([k]) => !k.startsWith('task.')));
  const src = (await M.get(`/opportunities/${D['opp:15o']}`)).body, extra = src.primaryContact?.id ? { primaryContactId: src.primaryContact.id } : {};
  // [결과, 저장까지 ms, 저장 응답을 늦춤 ms]
  const ALL = { '보통 속도': [['404', 0, 0], ['412', 0, 0], ['404', 20, 0], ['412', 20, 0], ['404', 40, 0], ['412', 40, 0], ['성공', 0, 0]], '저장 응답 1.2초': [['404', 0, 1200], ['412', 0, 1200], ['404', 60, 1200], ['412', 60, 1200], ['성공', 0, 1200]], 끊김: [['닿은 뒤 끊김', 0, 1200], ['닿지 않음', 0, 600]] };
  for (const [name, list] of Object.entries(ALL)) await r.part(name, async () => {
    await setGrants(A, id, wide);
    try {
      const L = [];
      for (const [i, [want, gap, slow]] of list.entries()) {
        const o = await mkOpp(want === '404' ? M : T, src.account.id, `QA7A-15f ${want} ${i}`, extra), v = `QA7A-15f 고침 ${name} ${i}`, p = await r.page('Q15-T1');
        await editOpp(p, o.id, v);
        L.push({ want, gap, slow, o, v, p });
      }
      for (const x of L) if (x.want === '412') { const y = await M.patch(`/opportunities/${x.o.id}`, { name: `${x.o.name} 매니저` }, x.o.version); if (y.status !== 200) throw new Error(`먼저 고치기 ${y.status}`); }
      await sleep(16000);
      await setGrants(A, id, noTask);
      for (const { want, gap, slow, o, v, p } of L) { // 하나씩: 서로 느리게 하지 않는다
        if (slow) await p.route('**/api/v1/opportunities/**', async (q) => {
          if (q.request().method() !== 'PATCH') return q.fallback();
          if (want === '닿지 않음') { await sleep(slow); return q.abort('connectionreset').catch(() => {}); }
          const y = await q.fetch().catch(() => null);
          await sleep(slow);
          return want === '닿은 뒤 끊김' || !y ? q.abort('connectionreset').catch(() => {}) : q.fulfill({ response: y }).catch(() => {});
        });
        const t = Date.now(), line = [];
        await refocus(p);
        await sleep(gap);
        const clicked = await dialog(p).locator('button[type="submit"]').first().click({ timeout: 1000 }).then(() => Date.now() - t, () => null);
        while (Date.now() - t < 4500 + slow) { if ((await p.getByText(TEXT.lost).count()) || (await p.locator(S.inputLost).count())) line.push(Date.now() - t); await sleep(50); }
        const w = p.seen.find((y) => y.at >= t && y.m === 'PATCH'), kept = (await inputsOf(p)).includes(v), srv = (await M.get(`/opportunities/${o.id}`)).body.name, flat = (await textOf(p)).replace(/\s+/g, ' ');
        const row = { 조건: name, 바란결과: want, '저장까지 ms': gap, '저장 누른 ms': clicked, '저장 응답': w ? [w.s, w.code ?? null, w.at - t] : null, '서버에 저장됨': srv === v, 창: await p.getByRole('dialog').count(), '입력이 남음': kept, '줄 ms(처음~끝)': line.length ? [line[0], line.at(-1)] : null, '끝에 줄이 보임': (await p.getByText(TEXT.lost).count()) > 0, 문구: flat.match(/[^.]{0,60}(찾을 수 없습니다|먼저 수정|저장되지 않았습니다|연결|네트워크|수정했습니다)[^.]{0,60}/g)?.slice(0, 4) ?? null, 화면: pathOf(p) };
        rows.push(row);
        await r.shot(p, `${name}-${want}-${gap}`);
      }
    } finally { await setGrants(A, id, full); await r.closePages(); }
  });
  await r.part('판정', async () => {
    r.file('save-fail.json', rows);
    const fail = rows.filter((x) => x['저장 응답']?.[0] >= 400), ok = rows.filter((x) => x['저장 응답']?.[0] === 200);
    for (const k of ['404', '412']) for (const n of ['보통 속도', '저장 응답 1.2초']) { const y = fail.filter((x) => x.바란결과 === k && x.조건 === n && String(x['저장 응답'][0]) === k); r.ok(y.length > 0, `대조: ${n}에서 저장이 ${k}로 끝난 회차가 있음`, y.length); }
    r.ok(fail.every((x) => x['입력이 남음'] || x['끝에 줄이 보임']), '저장이 실패로 끝나고 입력이 사라졌으면 줄이 끝까지 보임', { 실패로끝남: fail.length, 입력이남음: fail.filter((x) => x['입력이 남음']).length, 줄없음: fail.filter((x) => !x['입력이 남음'] && !x['끝에 줄이 보임']) });
    r.ok(fail.every((x) => !(x['입력이 남음'] && x['끝에 줄이 보임'])), '입력이 남았으면 저장되지 않았다는 줄을 따로 띄우지 않음', fail.filter((x) => x['입력이 남음'] && x['끝에 줄이 보임']));
    r.ok(fail.every((x) => !x['서버에 저장됨']), '실패로 끝난 저장은 서버에 없음');
    r.ok(ok.length > 0 && ok.every((x) => !x['줄 ms(처음~끝)']), '저장이 성공으로 끝났으면 줄이 한 번도 보이지 않음', { 성공: ok.length, 보임: ok.filter((x) => x['줄 ms(처음~끝)']) });
    for (const x of rows.filter((y) => y.조건 === '끊김')) r.note(`관찰(PM 결정: 잔여 위험): ${x.바란결과}`, x);
    r.note('저장을 누르기 전에 창이 내려간 회차', rows.filter((x) => x['저장 누른 ms'] === null));
  });
});
