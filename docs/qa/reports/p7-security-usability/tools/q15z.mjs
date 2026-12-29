// P7-QA-15 보강 3: 저장이 성공했는데 "입력하던 내용은 저장되지 않았습니다."가 보이는가. q15x의 '거짓 안내'는 조회 신선 시간 15초를
// 기다리지 않아 권한 재조회가 한 번도 나가지 않았다(근거가 되지 않음). 여기서는 실제로 나간 회차만 센다
import { D, go, grantsOf, mkOpp, refocus, role, scenario, setGrants, sleep } from './lib.mjs';
import { S, TEXT, dialog } from './selectors.mjs';
import { editOpp } from './ui.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'z'].filter(Boolean).join('-');
void go;
await scenario('P7-QA-15', '보강: 저장 성공과 거짓 안내', ['N'], async (r) => {
  const [A, M] = [await r.api('A-ADM1'), await r.api('A-MGR')], id = D['role:Q15'].id, full = grantsOf(await role(A, id)), rows = [];
  const wide = Object.fromEntries(Object.entries(full).map(([k, v]) => [k, /^(opportunity|report)\./.test(k) ? 'COMPANY' : v]));
  const noTask = Object.fromEntries(Object.entries(full).filter(([k]) => !k.startsWith('task.'))); // without(full, 'task')는 아무것도 빼지 않는다
  const T = await r.api('Q15-T1'), acc = D['acc:15'] ?? D['acc:R1'];
  const src = (await M.get(`/opportunities/${D['opp:15o']}`)).body;
  const COND = [...[0, 30, 60, 90, 120, 150, 200, 260, 330, 420].map((x) => ['지연 없음', x, 0]), ...[0, 40, 80, 120, 200].map((x) => ['저장 응답 1.2초', x, 1200]), ...[40, 100, 200, 400, 700].map((x) => ['조회 응답 0.7초', x, -700])];
  const SEQ = process.env.QA_SEQ === '1'; // 하나씩 차례로: 겹친 부하 없이 보통 속도에서 나는가
  const BATCH = SEQ ? [[0, 0, 10, 20, 30, 40, 50, 60, 80, 100].map((x) => ['지연 없음, 하나씩', x, 0])] : [0, 1, 2, 3].map((k) => COND.filter((_, i) => i % 4 === k));
  for (const [n, batch] of BATCH.entries()) await r.part(`묶음 ${n + 1}`, async () => {
    await setGrants(A, id, wide);
    try {
      const list = await Promise.all(batch.map(async ([cond, gap, slow], i) => {
        const o = await mkOpp(T, src.account?.id ?? acc.id, `QA7A-15z ${n}-${i}`, src.primaryContact?.id ? { primaryContactId: src.primaryContact.id } : {});
        return { cond, gap, slow, o, name: `QA7A-15z 고침 ${n}-${i}` };
      }));
      for (const x of list) { x.p = await r.page('Q15-T1'); await editOpp(x.p, x.o.id, x.name); }
      await sleep(16000);
      await setGrants(A, id, noTask);
      const one = async (x) => {
        const { p, slow } = x;
        if (slow) await p.route('**/api/v1/opportunities/**', async (q) => { const w = q.request().method() === 'PATCH'; if (slow > 0 ? w : !w) { const y = await q.fetch().catch(() => null); await sleep(Math.abs(slow)); return y ? q.fulfill({ response: y }).catch(() => {}) : undefined; } return q.fallback(); });
        const t = Date.now(), seen = [];
        await refocus(p);
        await sleep(x.gap);
        const clicked = await dialog(p).locator('button[type="submit"]').first().click({ timeout: 1000 }).then(() => Date.now() - t, () => null);
        while (Date.now() - t < (SEQ ? 3500 : 6000)) { if ((await p.getByText(TEXT.lost).count()) || (await p.locator(S.inputLost).count())) seen.push(Date.now() - t); await sleep(50); }
        const saved = (await M.get(`/opportunities/${x.o.id}`)).body.name === x.name, me = p.sent.find((y) => y.at >= t && y.p === '/auth/me'), w = p.seen.find((y) => y.at >= t && y.m === 'PATCH');
        const row = { 조건: x.cond, '저장 누른 ms': clicked, '저장 응답': w ? [w.s, w.at - t] : null, '권한 재조회 ms': me ? me.at - t : null, '서버에 저장됨': saved, 창: await p.getByRole('dialog').count(), '안내 ms': seen.length ? [seen[0], seen.at(-1)] : null };
        row.거짓 = saved && seen.length > 0;
        rows.push(row);
        if (row.거짓) await r.shot(p, `false-${rows.length}`);
      };
      if (SEQ) for (const x of list) await one(x); else await Promise.all(list.map(one));
    } finally { await setGrants(A, id, full); await r.closePages(); }
  });
  r.file('false-notice.json', rows);
  const hit = rows.filter((x) => x['권한 재조회 ms'] !== null), ok = hit.filter((x) => x['서버에 저장됨']);
  const NEED = SEQ ? 3 : 5; // 보통 속도에서는 창이 0.1초쯤 만에 내려가 누를 수 있는 회차가 적다
  r.ok(ok.length >= NEED, `권한 재조회가 나가고 저장도 성공한 회차가 ${NEED}회 이상(대조, 모자라면 근거가 되지 않는다)`, { 시도: rows.length, 재조회: hit.length, 저장성공: ok.length });
  const down = hit.filter((x) => !x['서버에 저장됨'] && x.창 === 0);
  r.ok(down.every((x) => x['안내 ms']), '저장하지 못하고 창이 내려갔으면 저장되지 않았다고 알림', { 회차: down.length, 알리지않음: down.filter((x) => !x['안내 ms']) });
  r.ok(ok.every((x) => !x.거짓), '저장이 성공했으면 저장되지 않았다고 알리지 않음', { '거짓/저장 성공': `${ok.filter((x) => x.거짓).length}/${ok.length}`, 거짓: ok.filter((x) => x.거짓) });
});
