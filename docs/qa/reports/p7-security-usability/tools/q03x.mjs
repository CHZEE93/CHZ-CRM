// P7-QA-03 보강: 만료 앞뒤로 가림이 풀렸다가 다시 가려지는가. 유휴 만료로 재며(DB 변경 없음) 창이 없는 화면 5개와 수정 창이 열린 화면 5개
import { D, scenario, sleep } from './lib.mjs';
import { clockOffset, meBursts, quietEdit, quietGo, sess, watch } from './ui.mjs';
import { S } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'x'].filter(Boolean).join('-');
await scenario('P7-QA-03', '보강: 만료 앞뒤의 가림 풀림', ['E'], async (r) => {
  const c = await clockOffset(), rows = [];
  await r.part('유휴 만료 10회', async () => {
    const list = [];
    for (let i = 0; i < 10; i++) {
      const p = await r.page('A-REP1', { init: [watch({ old: ['QA7A'], neu: [] })] });
      if (i < 5) await quietGo(p, `/opportunities/${D['opp:R1']}`); else await quietEdit(p, D['opp:R1'], `QA7A-03 풀림 ${i}`);
      list.push({ p, 창: i < 5 ? '없음' : '수정 창', e: (await sess(p)).idle });
    }
    await Promise.all(list.map(async ({ p, 창, e }) => {
      await sleep(Math.max(0, e - c.offset - Date.now()) + 5000);
      const fr = p.frames.map((f) => ({ ms: f.at + c.offset - e, on: f.cover, old: f.old.length > 0, n: f.n, who: f.who, url: f.url, 글자: f.old })).filter((f) => f.ms > -5000);
      const turn = [];
      for (const f of fr) if (!turn.length || turn.at(-1)[1] !== (f.old ? '내용' : '가림')) turn.push([f.ms, f.old ? '내용' : '가림', f]);
      const first = fr.find((f) => f.on && !f.old)?.ms, back = turn.filter((t) => t[1] === '내용' && first !== undefined && t[0] >= first), last = turn.at(-1);
      // 가린 뒤 다시 보인 구간마다: 언제, 몇 ms, 몇 프레임, 무엇이(같은 사용자의 화면인가). 끝나지 않았으면 마지막 기록까지
      const again = back.map((t) => { const z = turn[turn.indexOf(t) + 1]; return { '시작 ms': t[0], '길이 ms': z ? z[0] - t[0] : '끝까지 보임', 프레임: z ? z[2].n - t[2].n : null, '보인 글자': t[2].글자, 화면: t[2].url, 사용자: t[2].who }; });
      const pc = e - c.offset, me = p.sent.filter((x) => x.p === '/auth/me' && Math.abs(x.at - pc) < 10000).map((x) => x.at), gap = me.slice(1).map((x, i) => x - me[i]);
      rows.push({ 창, '첫 가림 ms': first, '바뀐 때(만료 기준 ms)': turn.map((t) => t.slice(0, 2)), '다시 보인 횟수': back.length, '다시 보인 구간': again, '마지막 가림 ms': last?.[1] === '가림' ? last[0] : null, '만료 뒤 내용이 보인 ms': last?.[1] === '가림' ? Math.max(0, last[0]) : null, '/auth/me(만료 앞뒤 10초)': { 횟수: me.length, '가장 짧은 간격 ms': gap.length ? Math.min(...gap) : null, 몰린묶음: meBursts(p, pc - 10000, pc + 10000) }, 로그인창: await p.locator(S.expiredForm).count() });
    }));
    r.file('flicker.json', rows);
    r.ok(rows.every((x) => x['마지막 가림 ms'] !== null && x['마지막 가림 ms'] <= 2000 && x.로그인창 === 1), '10회 모두 만료 뒤 2초 안에 끝까지 가려짐', rows.map((x) => x['마지막 가림 ms']));
    r.ok(rows.every((x) => !x['/auth/me(만료 앞뒤 10초)'].몰린묶음.length), 'QA2-P7-02: 만료 앞뒤 10초에 /auth/me를 몰아 보낸 화면 0(0.4초 안에 이어진 5번 이상)', rows.map((x) => [x.창, x['/auth/me(만료 앞뒤 10초)'].횟수, x['/auth/me(만료 앞뒤 10초)']['가장 짧은 간격 ms']]));
    for (const k of ['없음', '수정 창']) { const y = rows.filter((x) => x.창 === k); r.ok(y.every((x) => x['다시 보인 횟수'] === 0), `창 ${k}: 가린 뒤 내용이 다시 보이지 않음`, y); }
  });
});
