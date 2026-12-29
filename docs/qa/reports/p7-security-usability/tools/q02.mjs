// P7-QA-02 두 탭의 같은 사용자 재로그인, 붙잡힌 응답, 경합
import { ENGINE, BASE, D, fillLogin, go, hold, loginSlot, pathOf, refocus, scenario, sleep, textOf, uiLogin } from './lib.mjs';
import { leaked, learnedAt, mixed } from './probe.mjs';
import { S, dialog } from './selectors.mjs';
import { WORDS, editOpp, endSession, mePerDoc, muteStorage, saveDialog, serverUser, shownUser, waitFor, watch, writes } from './ui.mjs';

const N = ENGINE === 'chromium' ? 10 : 5;
await scenario('P7-QA-02', '두 탭의 같은 사용자 재로그인, 붙잡힌 응답, 경합', ['N'], async (r) => {
  const A = await r.api('A-REP1');
  await r.part('1', async () => {
    const t1 = await r.page('A-REP1');
    const t2 = await r.page('A-REP1', { ctx: t1.context(), login: false, init: [watch(WORDS.company)] });
    const name = `QA7A-하나기회 ${Date.now().toString(36)}`;
    await editOpp(t2, D['opp:R1'], name);
    const docs = t2.docs.length, t = Date.now();
    r.note('서버에서 끝낸 세션', endSession(r, 'A-REP1'));
    await uiLogin(t1, 'A-REP1'); // 로그아웃하지 않고 로그인 화면에서 다시
    await sleep(1500);
    r.eq(t2.docs.length, docs, '탭 2를 다시 열지 않음(문서 새로 읽기 0)');
    r.eq(await dialog(t2).getByLabel('기회명').inputValue(), name, '탭 2의 입력이 그대로');
    await saveDialog(t2);
    await dialog(t2).waitFor({ state: 'detached' }).catch(() => {});
    const w = t2.seen.filter((x) => x.at >= t && x.m === 'PATCH');
    r.eq(w.map((x) => x.s), [200], '저장 1회 200(새 CSRF 토큰)');
    r.eq((await A.get(`/opportunities/${D['opp:R1']}`)).status, 401, '끝낸 옛 세션은 401'); // A는 앞에서 연 세션
    await A.open({ fresh: true });
    r.eq((await A.get(`/opportunities/${D['opp:R1']}`)).body.name, name, '서버의 값이 바뀜');
    await A.must('PATCH', `/opportunities/${D['opp:R1']}`, { name: 'QA7A-하나기회' }, (await A.get(`/opportunities/${D['opp:R1']}`)).body.version);
    await r.shot(t2, 'same-user-saved');
    await r.closePages();
  });
  /** 로그인 화면을 띄워 둔 탭(표시 변화를 모름)과 A로 연 탭. 로그아웃 없이 쿠키가 A에서 B로 바로 바뀐다 */
  const pair = async () => {
    const lg = await r.page('B-REP', { login: false, init: [muteStorage] });
    await lg.goto(`${BASE}/login`);
    const t2 = await r.page('A-REP1', { ctx: lg.context(), tab: 2, init: [watch(WORDS.company)] });
    await go(t2, '/opportunities');
    return [lg, t2];
  };
  await r.part('2', async () => {
    // (가) 옛 응답을 붙잡았다가 전환 뒤에 푼다
    const t1 = await r.page('A-REP1', { tab: 1 });
    const t2 = await r.page('A-REP1', { ctx: t1.context(), login: false, tab: 2, init: [watch(WORDS.company)] });
    await go(t2, '/opportunities');
    const h = await hold({ tab: 2, m: 'GET', p: '/opportunities\\?', when: 'res' });
    await t2.getByLabel('영업기회 검색').fill('QA7A');
    await t2.getByLabel('영업기회 검색').press('Enter');
    r.ok(await h.held(), '탭 2의 목록 응답을 프록시에서 붙잡음');
    const t = Date.now();
    await t1.locator(S.navLogout).click();
    await uiLogin(t1, 'B-REP', { goto: false });
    await h.release();
    await sleep(2500);
    r.eq(mixed(t2, t).length, 0, '(가) 섞인 프레임 0');
    r.ok(leaked(t2, learnedAt(t2, t)).length === 0, '(가) 전환을 안 뒤 옛 응답의 내용이 보인 프레임 0');
    await go(t2, '/opportunities');
    r.ok(!(await textOf(t2)).includes('QA7A'), '(가) 조회 캐시에도 없음: 같은 목록을 다시 열어도 QA7A 없음');
    await r.closePages();
    // (나) 전환 직후 탭 2에서 나간 조회에 B의 응답이 온다: 실제 로그인 화면으로, 로그인 앞뒤로 탭 2가 조회를 쏟아 낸다
    const hits = [];
    for (let i = 1; i <= N; i++) {
      const [lg, tab] = await pair();
      if (!(await lg.getByLabel('이메일').isVisible())) { r.note(`(나) ${i}회차: 로그인 탭이 먼저 옮겨 갔다`, pathOf(lg)); await r.closePages(); continue; }
      await fillLogin(lg, 'B-REP');
      await loginSlot();
      const at = Date.now();
      let on = true;
      const storm = (async () => { while (on) { await refocus(tab).catch(() => {}); await sleep(15); } })();
      await lg.getByRole('button', { name: '로그인', exact: true }).click();
      await sleep(2500);
      on = false;
      await storm;
      // 이전 = 로그인 탭이 안 때부터(다른 탭이라 조금 이르다). 탭 자신은 storage 이벤트로 안다 — 그 뒤의 프레임이 판정 대상
      const own = tab.frames.find((f) => f.at >= at && f.ev === 'storage')?.at ?? Infinity, L = learnedAt(lg, at);
      hits.push({ 회차: i, 섞임: mixed(tab, at).length, '탭이 안 뒤 이전': leaked(tab, own).length, '이전 프레임(로그인 탭 기준 ms)': leaked(tab, L).map((f) => f.at - L), '탭의 storage(ms)': own - L, 이전: leaked(tab, L).length, 조회: tab.sent.filter((x) => x.at >= at).length, 끝: await shownUser(tab) });
      await r.closePages();
    }
    r.file('gap-attempts.json', hits);
    r.ok(hits.length > 0 && hits.every((x) => x.섞임 === 0), `(나) "남는 틈": 실제 로그인 ${hits.length}회에서 섞인 프레임 0 (1이라도 있으면 FAIL + Architect에 응답 비교안 필요 통지)`, hits);
    r.eq(hits.map((x) => x['탭이 안 뒤 이전']).filter(Boolean), [], '(나) 탭이 전환을 안 뒤 이전 내용이 보인 프레임 0');
    // (다) 참고: 앱을 거치지 않은 로그인으로 틈을 끝없이 벌린다(표시가 영영 바뀌지 않음) — 실제 사용에서 나오는 순서가 아니라 판정하지 않는다
    const [lg, tab] = await pair();
    const { cred } = await import('./lib.mjs');
    await loginSlot();
    await lg.evaluate(async (b) => { await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); }, (({ email, pw }) => ({ email, password: pw }))(cred('B-REP')));
    const g = Date.now();
    await refocus(tab);
    await sleep(2500);
    r.note('(다) 틈을 인위로 벌린 참고 측정(판정 제외)', { 섞임: mixed(tab, g).length, 사용자: await shownUser(tab) });
    await r.shot(tab, 'gap-widened');
    await r.closePages();
  });
  /** 모든 탭이 멈추고 서버의 사용자와 같은가 */
  const settle = async (tabs, since) => {
    const stop = await waitFor(async () => {
      const us = await Promise.all(tabs.map((p) => shownUser(p).catch(() => '?')));
      const quiet = tabs.every((p) => Date.now() - Math.max(since, p.docs.at(-1) ?? 0) > 1500);
      return quiet && us.every((u) => u !== '?' && u !== '(없음)') && us;
    }, 20000, 300);
    const stuck = await Promise.all(tabs.map((p) => p.locator(S.unsettled).count()));
    const srv = await serverUser(tabs[0]);
    return { 멈춤: !!stop, 사용자: stop ?? (await Promise.all(tabs.map(shownUser))), 서버: srv, 안내: stuck, 다시연횟수: tabs.map((p) => p.docs.filter((x) => x >= since).length), me: tabs.map((p) => Math.max(0, ...mePerDoc(p, since))) };
  };
  const good = (x) => x.me.every((n) => n <= 3) && x.사용자.every((u, i) => u === x.서버 || (x.안내[i] > 0)) && (x.멈춤 || x.안내.some(Boolean));
  await r.part('3', async () => {
    const rows = [];
    const t1 = await r.page('A-MGR');
    const tabs = [t1];
    for (let i = 0; i < 3; i++) tabs.push(await r.page('A-MGR', { ctx: t1.context(), login: false }));
    for (let i = 1; i <= N; i++) {
      const next = i % 2 ? 'B-REP' : 'A-MGR';
      await Promise.all(tabs.slice(1).map((p) => p.goto(`${BASE}/opportunities`).catch(() => {})));
      await t1.locator(S.navLogout).click();
      await t1.getByLabel('이메일').waitFor();
      await fillLogin(t1, next);
      await loginSlot();
      const t = Date.now();
      await Promise.all([t1.getByRole('button', { name: '로그인', exact: true }).click(), ...tabs.slice(1).map((p) => p.reload().catch(() => {}))]);
      rows.push({ 회차: i, ...(await settle(tabs, t)) });
    }
    r.file('step3.json', rows);
    r.ok(rows.every(good), `동시 새로 고침과 전환 ${N}회: 모두 멈추고 서버의 사용자와 같음, 문서마다 /auth/me 3회 이하(넘으면 가린 채 안내)`, rows.filter((x) => !good(x)).slice(0, 3));
    await r.closePages();
  });
  await r.part('4', async () => {
    const rows = [];
    const t1 = await r.page('A-MGR', { login: false });
    const t2 = await r.page('B-REP', { ctx: t1.context(), login: false });
    for (let i = 1; i <= N; i++) {
      await t1.context().clearCookies();
      await Promise.all([t1, t2].map((p) => p.goto(`${BASE}/login`)));
      await fillLogin(t1, 'A-MGR');
      await fillLogin(t2, 'B-REP');
      await loginSlot();
      await loginSlot();
      const t = Date.now();
      await Promise.all([t1, t2].map((p) => p.getByRole('button', { name: '로그인', exact: true }).click().catch(() => {})));
      await sleep(1500);
      rows.push({ 회차: i, ...(await settle([t1, t2], t)) });
    }
    r.file('step4.json', rows);
    r.ok(rows.every(good), `동시 로그인 ${N}회: 모든 탭의 사용자 = 서버의 마지막 세션 사용자`, rows.filter((x) => !good(x)).slice(0, 3));
    await r.closePages();
  });
  await r.part('5', async () => {
    const p = await r.page('A-REP1');
    const ls = await p.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])));
    const mark = JSON.parse(ls['chz-crm-session'] ?? 'null');
    r.eq(Object.keys(mark ?? {}).sort(), ['companyId', 'mark', 'userId'], '저장된 값은 userId·companyId·mark뿐');
    const all = JSON.stringify(ls) + (await p.evaluate(() => JSON.stringify(Object.values(sessionStorage))));
    const tok = await p.evaluate(async () => (await (await fetch('/api/v1/auth/me', { headers: { 'X-Background-Request': '1' } })).json()).csrfToken);
    const ck = (await p.context().cookies()).find((c) => c.name === 'crm_session').value;
    const { createHash } = await import('node:crypto');
    const h = (v) => createHash('sha256').update(v).digest('hex');
    r.ok(![tok, ck, h(tok), h(ck)].some((v) => all.includes(v)) && !/@example\.invalid/.test(all), '저장소에 토큰·토큰의 해시·이메일 없음', { localStorage키: Object.keys(ls), mark형식: typeof mark?.mark });
    const nav = () => p.evaluate(() => [...document.querySelectorAll('nav a')].map((a) => a.textContent.trim()).join('·'));
    const [u0, n0] = [await shownUser(p), await nav()];
    for (const [label, v] of [['깨진 문자열', '{깨짐'], ['삭제', null], ['관리자 id', JSON.stringify({ ...mark, userId: D['u:A-ADM1'] })]]) {
      await p.evaluate((x) => (x === null ? localStorage.removeItem('chz-crm-session') : localStorage.setItem('chz-crm-session', x)), v);
      await p.reload();
      await p.waitForLoadState('networkidle');
      await sleep(800);
      r.eq([await shownUser(p), await nav()], [u0, n0], `값을 ${label}(으)로 바꿔도 사용자·메뉴는 /auth/me를 따름`);
    }
    await r.closePages();
    const q = await r.page('A-REP1', { init: [[() => { const no = () => { throw new DOMException('막음', 'SecurityError'); }; Object.defineProperty(window, 'localStorage', { get: no }); }]] });
    r.eq(await shownUser(q), u0, '저장소가 막혀도 로그인됨');
    const t = Date.now();
    await editOpp(q, D['opp:R1'], `QA7A-하나기회 막힘 ${Date.now().toString(36)}`); // 금액 칸은 초점을 받으면 값을 다시 그려 fill이 뒤에 붙는다(422) — 이름을 바꾼다
    await saveDialog(q);
    await sleep(1500);
    r.eq(q.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => x.s), [200], '저장소가 막혀도 저장 200');
    const bad = await q.evaluate(async (id) => { const x = await fetch(`/api/v1/opportunities/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'If-Match': '"1"', 'X-CSRF-Token': '0'.repeat(64) }, body: '{"name":"x"}' }); return [x.status, (await x.json()).code]; }, D['opp:R1']);
    r.eq(bad, [403, 'CSRF_FAILED'], '옛(틀린) 토큰의 저장은 403');
    await r.shot(q, 'storage-blocked');
    { const B = await r.api('A-REP1', { fresh: true }), o = (await B.get(`/opportunities/${D['opp:R1']}`)).body; await B.must('PATCH', `/opportunities/${o.id}`, { name: 'QA7A-하나기회' }, o.version); }
    void writes;
  });
});
