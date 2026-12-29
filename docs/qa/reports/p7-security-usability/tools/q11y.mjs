// 사용자 역할 변경: 창 열기부터 확인 누르기까지 20회(PM 추가 2026-12-28). 누른 시각, PUT을 보낸 시각, 응답 시각을 따로 적는다
//  막히면(3초 안에 눌리지 않거나 PUT이 없으면) 그 순간을 뜨고, 사람처럼 다시 누른다: 곧바로 한 번, 움직임이 멈춘 뒤 한 번
//  판정(PM): 다시 눌러도 PUT이 없으면 결함(QA2-P7-12), 다시 눌러 나가면 관찰
import { D, go, scenario, setRoles, sleep } from './lib.mjs';
import { dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'y', process.env.QA_PATH].filter(Boolean).join('-');
const N = Number(process.env.QA_N ?? 20), at = (t) => (t ? new Date(t).toISOString().slice(11, 23) : null);
await scenario('P7-QA-11', `보강: 역할 변경 창 열기부터 확인까지 ${N}회`, ['N'], async (r) => {
  const A = await r.api('A-ADM1'), u = D['u:Q11-T1'], own = D['role:R11'].code, other = 'INTEGRATION_OPERATOR', rows = [];
  await setRoles(A, u, [own]);
  await r.part('역할 변경 반복', async () => {
    const p = await r.page('A-ADM1', { init: [[() => { window.__clicks = []; for (const e of ['pointerdown', 'click']) document.addEventListener(e, (x) => window.__clicks.push({ e, t: Date.now(), on: x.target.closest?.('button')?.innerText ?? x.target.tagName }), true); }, null]] });
    const list = process.env.QA_PATH === 'list'; // Frontend가 막힌 때의 조건: 목록에서 검색해 행을 누르고 기다리지 않는다. 다른 창 둘이 떠 있다
    if (list) for (const w of ['A-REP1', 'A-MGR']) await go(await r.page(w), '/opportunities');
    for (let i = 1; i <= N; i++) {
      const [from, to] = i % 2 ? [own, other] : [other, own], row = { 회차: i };
      if (list) { await go(p, '/admin/users'); await p.getByLabel('사용자 검색').fill('QA7A 11하나'); await p.getByText('QA7A 11하나').first().click(); }
      else await go(p, `/admin/users?user=${u}`);
      await p.locator('[data-action="assign-roles"], [data-focus-key="act-more"]').first().waitFor();
      row['창 열기'] = at(Date.now());
      await doAction(p, 'assign-roles', '역할 변경');
      const d = dialog(p), box = (c) => d.locator(`[data-role="${c}"] input`), btn = d.locator('button[type="submit"]').first();
      await box(to).check();
      await box(from).uncheck();
      const t = Date.now(), isPut = (x) => x.at >= t && x.m === 'PUT' && x.p.endsWith('/roles'), sent = async (ms) => { for (const w = Date.now(); Date.now() - w < ms;) { if (p.sent.some(isPut)) return true; await sleep(20); } return p.sent.some(isPut); };
      row['누르기 시작'] = at(t);
      const err = await btn.click({ timeout: 3000 }).then(() => null, (e) => e.message.slice(0, 3000));
      if (err || !(await sent(3000))) {
        row.막힘 = { 누르기오류: err, ...(await p.evaluate(() => {
          const b = [...document.querySelectorAll('[role=dialog] button[type=submit]')].at(-1), k = b?.getBoundingClientRect(), e = k && document.elementFromPoint(k.x + k.width / 2, k.y + k.height / 2);
          return { disabled: b?.disabled ?? null, 'aria-disabled': b?.getAttribute('aria-disabled') ?? null, 위치: k && [k.x, k.y, k.width, k.height], '중심에 놓인 요소': e?.outerHTML.slice(0, 300) ?? null, '단추 자신인가': !!(e && b.contains(e)), 애니메이션: document.getAnimations().map((x) => [x.animationName ?? x.transitionProperty ?? '', x.playState, x.effect?.target?.className ?? '']), 스크롤: [scrollX, scrollY, innerHeight], 누름기록: window.__clicks.slice(-6) };
        })), '진행 중인 요청': p.sent.filter((x) => !p.seen.some((y) => y.m === x.m && y.p === x.p && y.at >= x.at)).slice(-10).map((x) => [at(x.at), x.m, x.p]) };
        await r.shot(p, `막힘-${i}`);
        const again = async () => { const k = await btn.boundingBox().catch(() => null); if (k) await p.mouse.click(k.x + k.width / 2, k.y + k.height / 2); return sent(3000); };
        row['곧바로 다시 눌러 나감'] = (await sent(0)) || (await again());
        if (!row['곧바로 다시 눌러 나감']) { await p.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((x) => x.finished.catch(() => {}))), new Promise((ok) => setTimeout(ok, 3000))])); row['멈춘 뒤 다시 눌러 나감'] = await again(); await r.shot(p, `막힘-${i}-다시 누름`); }
      }
      for (const w = Date.now(); !p.seen.some(isPut) && p.sent.some(isPut) && Date.now() - w < 20000;) await sleep(20);
      const s = p.sent.find(isPut), g = p.seen.find(isPut), c = (await p.evaluate(() => window.__clicks)).filter((x) => x.e === 'click' && x.t >= t);
      Object.assign(row, { '눌린 시각': at(c[0]?.t), 'PUT 보낸 시각': at(s?.at), '응답 시각': at(g?.at), 응답: g?.s ?? null, code: g?.code, '누르기 시작→눌림 ms': c[0] ? c[0].t - t : null, '눌림→PUT ms': c[0] && s ? s.at - c[0].t : null, 'PUT→응답 ms': g?.ms ?? null });
      rows.push(row);
      r.file('role-click.json', rows);
      await sleep(400);
    }
    r.eq(rows.length, N, '반복 횟수');
    for (const x of rows.filter((y) => y.막힘)) r.note(`${x.회차}회: 막힘(관찰. 다시 눌러 나갔는지는 아래에서 판정)`, x);
    r.ok(rows.every((x) => x['PUT 보낸 시각']), '모든 회차에서 PUT이 나감(다시 누른 것 포함)', rows.filter((x) => !x['PUT 보낸 시각']));
    r.ok(rows.every((x) => x.응답 === 200), '모든 회차의 응답 200', rows.map((x) => x.응답));
    const m = (k) => { const v = rows.map((x) => x[k]).filter((x) => x !== null).sort((a, b) => a - b); return [v[0], v[v.length >> 1], v.at(-1)]; };
    r.note('막힌 회차', rows.filter((x) => x.막힘).map((x) => x.회차));
    r.note('ms 최소·가운데·최대', Object.fromEntries(['누르기 시작→눌림 ms', '눌림→PUT ms', 'PUT→응답 ms'].map((k) => [k, m(k)])));
  });
  await setRoles(A, u, [own]);
});
