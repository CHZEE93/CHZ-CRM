// P7-QA-05 유휴 연장 규칙과 탭 사이의 만료. 설정 E(유휴 2분). 1·2를 마친 뒤 3·4·5·6을 한꺼번에 기다린다(약 8분).
// 유휴가 짧아도 연장 규칙의 고정값(만료 1분 전, 최근 5분 입력)은 그대로다. 4는 보통 입력 뒤 손을 떼어, 5분 동안 늘어나다가 만료되는 것을 끝까지 본다
import { D, ENGINE, go, grantsOf, role, scenario, setGrants, sleep, textOf, without } from './lib.mjs';
import { S, dialog } from './selectors.mjs';
import { clockOffset, editOpp, loginInForm, quietEdit, quietGo, saveDialog, sess, track, waitFor } from './ui.mjs';
import { refocus } from './lib.mjs';

await scenario('P7-QA-05', '유휴 연장 규칙과 탭 사이의 만료', ['E'], async (r) => {
  const A = await r.api('A-ADM1');
  const table = [];
  const quiet = () => sleep(16500); // 마지막 입력에서 10초, 조회의 신선 시간 15초(api/query.ts)를 모두 넘겨야 자동 재조회가 나간다
  await r.part('1', async () => {
    const id = D['role:Q04'].id, full = (D['full:Q04'] ??= grantsOf(await role(A, id)));
    const p = await r.page('Q04-T1');
    const auto = async (name, where, trigger, wait = 2500) => {
      await go(p, where);
      await quiet();
      const b = await sess(p), t = Date.now();
      await trigger();
      await sleep(wait);
      const a = await sess(p), q = p.sent.filter((x) => x.at >= t);
      table.push({ 경우: name, 요청: q.map((x) => `${x.m} ${x.p.split('?')[0]} ${x.bg ? '배경' : '일반'}`), 전: b.idle, 후: a.idle });
      r.ok(q.length > 0, `${name}: 자동 요청이 나감`, q.length);
      r.ok(q.length > 0 && q.every((x) => x.bg), `${name}: 모두 X-Background-Request: 1`, table.at(-1).요청);
      r.eq(a.idle, b.idle, `${name}: idle_expires_at 불변`);
    };
    try {
      await auto('창 복귀', '/opportunities', () => refocus(p));
      await auto('네트워크 재연결', '/opportunities', async () => { await p.context().setOffline(true); await sleep(1500); await p.context().setOffline(false); });
      await auto('조회 재시도', '/opportunities', async () => {
        let n = 0;
        await p.route('**/api/v1/opportunities?*', (x) => (++n <= 1 ? x.abort('connectionreset') : x.continue()));
        await refocus(p);
        await sleep(4000);
        await p.unroute('**/api/v1/opportunities?*');
        r.ok(n >= 2, '실패한 조회를 자동으로 다시 시도함', n);
      });
      await auto('403 뒤 내 정보 재조회', '/opportunities', async () => { await setGrants(A, id, without(full, 'opportunity')); await refocus(p); }, 4000);
      r.ok(table.at(-1).요청.some((x) => x.includes('/auth/me')), '403 뒤 /auth/me가 나감', table.at(-1).요청);
    } finally {
      await setGrants(A, id, full);
    }
    await auto('홈의 재조회', '/', () => refocus(p));
    await r.closePages();
  });
  await r.part('2', async () => {
    const p = await r.page('A-REP1');
    await go(p, '/leads');
    await quiet();
    let b = await sess(p), t = Date.now();
    await p.locator('nav').getByRole('link', { name: '영업기회', exact: true }).first().click();
    await sleep(2000);
    let a = await sess(p), q = p.sent.filter((x) => x.at >= t && x.m === 'GET');
    r.ok(q.length > 0 && q.some((x) => !x.bg) && a.idle > b.idle, '메뉴를 누른 뒤의 조회: 머리글 없음, 만료 시각이 늘어남', { 요청: q.map((x) => [x.p.split('?')[0], x.bg]), 늘어난초: (a.idle - b.idle) / 1000 });
    await quiet();
    b = await sess(p);
    await refocus(p);
    await sleep(2000);
    r.eq((await sess(p)).idle, b.idle, '창 복귀만으로는 늘지 않음');
    await editOpp(p, D['opp:R1'], 'QA7A-하나기회 ');
    await dialog(p).getByLabel('기회명').fill('QA7A-하나기회');
    await dialog(p).getByLabel('예상 공급가액').fill(String(1000000 + (Date.now() % 9999)));
    await quiet();
    b = await sess(p);
    t = Date.now();
    await saveDialog(p);
    await sleep(2000);
    a = await sess(p);
    const w = p.sent.filter((x) => x.at >= t && x.m === 'PATCH');
    r.ok(w.length === 1 && !w[0].bg && a.idle > b.idle, '저장(쓰기): 머리글 없음, 늘어남', { 쓰기: w.length, 늘어난초: (a.idle - b.idle) / 1000 });
    await r.closePages();
  });
  if (ENGINE === 'webkit') {
    r.notrun('3·4·6', 'WebKit은 1·2·5만(시나리오 문서)');
  }
  const only = ENGINE === 'webkit' ? ['5'] : ['3', '4', '5', '6'];
  await r.part('3·4·5·6', async () => {
    const c = await clockOffset(), MIN = 60000;
    const jobs = {
      3: async () => {
        const p = await r.page('A-REP1');
        await editOpp(p, D['opp:R1'], 'QA7A-글');
        const box = dialog(p).getByLabel('기회명'); // 영업기회 폼에 설명 칸이 없어 기회명에 쓴다(RUNBOOK §8)
        const s0 = await sess(p), t = Date.now();
        let cov = 0;
        while (Date.now() - t < 5 * MIN) { await box.press('End'); await p.keyboard.type('가'); await sleep(15000); cov += await p.locator(S.expiredForm).count(); }
        const me = p.sent.filter((x) => x.at > t && x.p === '/auth/me' && !x.bg), s1 = await sess(p);
        r.eq(cov, 0, '3: 5분(유휴의 2.5배) 동안 글을 쓰는 동안 가려지지 않음');
        // 만료 시각마다 한 번: 앞 요청이 정한 만료(요청 + 2분)의 1분 전쯤이어야 한다
        const left = me.map((x, i) => Math.round(((i ? me[i - 1].at + c.offset + 2 * MIN : s0.idle) - x.at - c.offset) / 1000));
        r.ok(me.length >= 3 && left.every((x) => x > 0 && x <= 90), '3: 만료마다 1분 전쯤 일반 /auth/me 1회', { 횟수: me.length, '만료까지 초': left });
        r.eq(s1.abs, s0.abs, '3: absolute_expires_at 그대로');
        await r.shot(p, 'typing-5min');
      },
      4: async () => {
        const p = await r.page('A-REP1');
        const v = 'QA7A-05 손을 뗌';
        await editOpp(p, D['opp:R1'], v);
        const t = Date.now(), again = await track(p); // 마지막 입력
        const shut = await waitFor(async () => (await p.locator(S.expiredForm).count()) === 1 && Date.now(), 8.5 * MIN, 250);
        const me = p.sent.filter((x) => x.at > t && x.p === '/auth/me' && !x.bg), e = again();
        r.ok(shut && shut + c.offset - e.idle <= 2000, '4: 입력도 요청도 없이 두면 만료 뒤 2초 안에 가려짐', { '마지막 입력부터 초': shut && Math.round((shut - t) / 1000), '만료부터 ms': shut && shut + c.offset - e.idle });
        r.ok(me.every((x) => x.at - t <= 5 * MIN + 1000), '4: 마지막 입력 5분 뒤에는 늘리지 않음', me.map((x) => Math.round((x.at - t) / 1000)));
        await loginInForm(p, 'A-REP1');
        await p.locator(S.expiredForm).waitFor({ state: 'detached' });
        r.eq(await dialog(p).getByLabel('기회명').inputValue(), v, '4: 다시 로그인하면 입력 그대로');
      },
      5: async () => {
        const a = await r.page('A-REP1');
        const b = await r.page('A-REP1', { ctx: a.context(), login: false });
        await quietGo(b, '/leads');
        const t = Date.now();
        let flash = 0;
        while (Date.now() - t < 4.5 * MIN) { await a.locator('nav').getByRole('link', { name: '영업기회', exact: true }).first().click(); await sleep(15000); flash += await b.locator(S.covered).count() ? 1 : 0; }
        await refocus(b);
        await sleep(6000);
        r.eq([await b.locator(S.expiredForm).count(), await b.locator(S.covered).count()], [0, 0], '5: 탭 1이 살아 있으면 탭 2가 가려진 채 남지 않음');
        r.ok((await textOf(b)).length > 50, '5: 탭 2의 내용이 보임', { '중간에 가려져 있던 관찰': flash });
      },
      6: async () => {
        const a = await r.page('A-REP1');
        const b = await r.page('A-REP1', { ctx: a.context(), login: false });
        const v = 'QA7A-05 탭2 입력';
        await quietGo(a, '/leads');
        await quietEdit(b, D['opp:R1'], v);
        await sleep(2.5 * MIN);
        r.eq([await a.locator(S.expiredForm).count(), await b.locator(S.expiredForm).count()], [1, 1], '6: 두 탭 모두 로그인 창');
        await loginInForm(a, 'A-REP1');
        r.ok(await waitFor(async () => (await b.locator(S.expiredForm).count()) === 0, 10000), '6: 탭 1에서 로그인하면 탭 2의 로그인 창이 닫힘');
        r.eq(await dialog(b).getByLabel('기회명').inputValue(), v, '6: 탭 2의 입력 그대로');
        const t = Date.now();
        await saveDialog(b);
        await sleep(2000);
        r.eq(b.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => x.s), [200], '6: 저장 200');
      },
    };
    const res = await Promise.allSettled(only.map((k) => jobs[k]()));
    res.forEach((x, i) => x.status === 'rejected' && r.ok(false, `${only[i]}: 스크립트 중단`, String(x.reason?.message).split('\n')[0]));
    const R = await r.api('A-REP1', { fresh: true }), o = (await R.get(`/opportunities/${D['opp:R1']}`)).body;
    if (o.name !== 'QA7A-하나기회') await R.patch(`/opportunities/${o.id}`, { name: 'QA7A-하나기회' }, o.version);
  });
  r.file('idle-table.json', table);
});
