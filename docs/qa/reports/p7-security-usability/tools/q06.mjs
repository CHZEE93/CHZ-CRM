// P7-QA-06 로그인 실패 단계별 잠금과 재개. 설정 L(횟수 5·10·15는 그대로, 시간만 15·25·35초). 잠금을 끝까지 기다린다(약 9분). 기본값 60·300·900초는 q00.mjs가 한 번 확인한다.
import { D, Api, cred, fillLogin, loginSlot, scenario, sleep, sql, textOf, BASE, wsl } from './lib.mjs';
import { S, TEXT, dialog } from './selectors.mjs';
import { loginInForm, quietEdit, saveDialog, sess } from './ui.mjs';
import { Attempts, WRONG, events, keyOf, locks, throttle } from './throttle.mjs';

await scenario('P7-QA-06', '로그인 실패 단계별 잠금과 재개', ['L'], async (r) => {
  const T = new Attempts(r), L = cred('A-LOCK'), since = new Date(Date.now() - 1000).toISOString();
  await r.api('A-LOCK', { fresh: true }); // 첫 비밀번호 변경을 마친다
  await r.api('Q11-E', { fresh: true });
  const [L1, L2, L3] = locks();
  // 6단계 화면: 처음에 열어 입력해 둔다 — 스크립트가 도는 동안 유휴 2분이 지나 자동 만료된다
  const six = await r.page('A-REP1');
  const typed = 'QA7A-06 잠금 뒤에도 남을 이름';
  await quietEdit(six, D['opp:R1'], typed);

  /** 잠긴 순간의 429와 남은 시간 */
  const locked = async (want, label) => {
    const x = await T.try(L.email, L.pw, { db: true });
    const ra = Number(x.headers['retry-after']);
    r.eq([x.status, x.code], [429, 'ACCOUNT_LOCKED'], `${label}: 맞는 비밀번호여도 429 ACCOUNT_LOCKED`);
    r.ok(ra <= want && ra >= want - 6, `${label}: Retry-After ${want}초 이하이고 가까움`, ra);
    return ra;
  };
  const ui = async (label) => {
    const p = await r.page('A-LOCK', { login: false });
    await p.goto(`${BASE}/login`);
    await fillLogin(p, 'A-LOCK');
    await loginSlot();
    await p.getByRole('button', { name: '로그인', exact: true }).click();
    await p.locator(S.loginRetry).waitFor().catch(() => {});
    const t = await p.locator(S.loginRetry).innerText().catch(() => '');
    r.ok(/^(\d+분 ?)?(\d+초 ?)?후 다시 시도할 수 있습니다\.$/.test(t.trim()), `${label}: 화면의 남은 시간 문구`, t);
    await r.shot(p, `locked-${label}`);
    await p.context().close();
    r.pages = r.pages.filter((x) => x !== p);
  };
  const waitUnlock = async () => { const t = throttle(L.email); if (t.남은초 > 0) await sleep(t.남은초 * 1000 + 1200); };
  const five = async (label, total) => {
    const x = await T.fail(L.email, 5, { db: true });
    r.eq(x.map((y) => y.status), [401, 401, 401, 401, 401], `${label}: 5회 모두 401(잠그는 시도 포함)`);
    r.eq(throttle(L.email).n, total, `${label}: 누적 ${total}`);
    return x;
  };

  const main = async () => {
    await r.part('1', async () => {
      const f = await T.fail(L.email, 4, { db: true });
      r.ok(f.every((x) => x.status === 401 && x.text.includes(TEXT.badLogin)), '4회 401과 문구', f.map((x) => x.status));
      const okc = new Api(r, 'A-LOCK');
      r.eq((await okc.login(L.email, L.pw)).status, 200, '맞는 비밀번호 로그인');
      r.eq(throttle(L.email).n, 0, '성공하면 횟수 0');
      okc.me = (await okc.get('/auth/me')).body;
      r.eq((await okc.post('/auth/logout')).status < 300, true, '로그아웃');
      await five('1차', 5);
      await locked(L1, '1차 잠금');
    });
    await r.part('3', async () => {
      const b = throttle(L.email);
      const x = await T.fail(L.email, 3, { db: true });
      const a = throttle(L.email);
      r.ok(x.every((y) => y.status === 429 && y.code === 'ACCOUNT_LOCKED'), '잠긴 동안 3회 모두 429', x.map((y) => [y.status, y.headers['retry-after']]));
      r.eq([a.n, a.until], [b.n, b.until], '횟수와 locked_until 그대로');
      await ui('1차');
    });
    await r.part('2·4', async () => {
      await waitUnlock();
      await r.api('A-MGR', { fresh: true }); // 4: 누적 5회 잠금이 막 끝난 뒤 다른 계정 로그인
      await five('4·2차(잠금이 끝난 뒤 다른 계정이 로그인한 다음)', 10);
      await locked(L2, '2차 잠금(1차 시간이 다시 나오면 FAIL)');
      await ui('2차');
      await waitUnlock();
      await five('3차', 15);
      await locked(L3, '3차 잠금');
      await ui('3차');
      await waitUnlock();
      await five('4차', 20);
      await locked(L3, '4차 잠금');
      await waitUnlock();
    });
    await r.part('5', async () => {
      r.eq((await T.try(L.email, L.pw, { db: true })).status, 200, '마지막 잠금 뒤 맞는 비밀번호로 로그인');
      const f = await T.fail(L.email, 4, { db: true });
      r.eq(f.map((x) => x.status), [401, 401, 401, 401], '이후 4회 틀려도 잠기지 않음');
      r.eq((await T.try(L.email, L.pw)).status, 200, '이어서 맞는 비밀번호로 로그인됨');
      const e = events(D['u:A-LOCK'], since);
      r.eq([e.ACCOUNT_LOCKED, e.ACCOUNT_UNLOCKED], [4, 4], '보안 이벤트: 잠금 4건, 끝난 잠금마다 해제 1건');
    });
  };
  const seven = async () => {
    const a = [], b = [];
    for (let i = 1; a.length < 10 && i <= 20; i++) {
      const email = `q06-none-${Date.now().toString(36)}@example.invalid`;
      await T.fail(email, 4);
      const t0 = new Date().toISOString();
      const res = await Promise.all([1, 2, 3, 4, 5].map(() => T.try(email, WRONG)));
      if (res.some((x) => x.code === 'RATE_LIMITED')) { r.note(`7가 ${i}회차: IP 제한에 걸려 버림`); continue; }
      const over = Math.max(...res.map((x) => x.start)) < Math.min(...res.map((x) => x.end));
      const t = throttle(email), n401 = res.filter((x) => x.status === 401).length;
      const locks = Number(sql(`SELECT count(*) FROM security_event WHERE event_type = 'ACCOUNT_LOCKED' AND email_hmac = '${keyOf(email)}' AND occurred_at >= '${t0}'::timestamptz - interval '2 seconds'`)[0][0]);
      const row = { 겹침: over, 응답: res.map((x) => x.status), failed_count: t.n, 잠금: locks, 남은초: t.남은초, ok: res.every((x) => [401, 429].includes(x.status)) && t.n === 4 + n401 && t.n >= 5 && locks === 1 && t.남은초 > 0 && t.남은초 <= L1 };
      if (over || !row.ok) a.push(row);
    }
    const E = cred('Q11-E');
    for (let i = 1; b.length < 10 && i <= 20; i++) {
      const s = throttle(E.email);
      if (s.남은초 > 0) await sleep(s.남은초 * 1000 + 1200);
      if (throttle(E.email).n) await T.try(E.email, E.pw);
      await T.fail(E.email, 4);
      const [bad, good] = await Promise.all([T.try(E.email, WRONG), T.try(E.email, E.pw)]);
      if ([bad, good].some((x) => x.code === 'RATE_LIMITED')) continue;
      const over = Math.max(bad.start, good.start) < Math.min(bad.end, good.end), t = throttle(E.email);
      const goodFirst = good.status === 200 && bad.status === 401 && t.n === 1 && !(t.남은초 > 0);
      const badFirst = good.status === 429 && bad.status === 401 && t.n === 5 && t.남은초 > 0;
      const row = { 겹침: over, 틀린것: bad.status, 맞는것: good.status, failed_count: t.n, 순서: goodFirst ? '맞는 것 먼저' : badFirst ? '틀린 것 먼저' : '어긋남', ok: goodFirst || badFirst };
      if (over || !row.ok) b.push(row);
    }
    r.step = '7';
    r.file('step7.json', { 틀린것만: a, 섞음: b });
    r.ok(a.length >= 10 && a.every((x) => x.ok), '동시 실패 5건 10회: 모두 세어지고 잠금은 한 번', a.filter((x) => !x.ok).slice(0, 3));
    r.ok(b.length >= 10 && b.every((x) => x.ok), '틀린 것과 맞는 것 동시 10회: 처리 순서대로 한쪽만 이김', b.filter((x) => !x.ok).slice(0, 3));
  };
  await main();
  await r.part('7', seven);

  await r.part('6', async () => {
    const s6 = await sess(six);
    if (s6.left > -3) await sleep((s6.left + 3) * 1000);
    const f = six.locator(S.expiredForm);
    r.eq(await f.count(), 1, '입력 중이던 화면이 자동 만료로 가려짐');
    for (let i = 0; i < 5; i++) { await loginInForm(six, 'A-REP1', WRONG); await six.waitForResponse((x) => x.url().endsWith('/auth/login')).catch(() => {}); await sleep(400); }
    await loginInForm(six, 'A-REP1');
    await six.locator(S.loginRetry).waitFor();
    r.ok((await f.count()) === 1 && !(await textOf(six)).includes('QA7A'), '잠긴 동안에도 가려져 있음', await six.locator(S.loginRetry).innerText());
    await r.shot(six, 'expired-form-locked');
    await sleep(L1 * 1000 + 1200);
    await loginInForm(six, 'A-REP1');
    await f.waitFor({ state: 'detached' });
    r.eq(await dialog(six).getByLabel('기회명').inputValue(), typed, '로그인하면 입력하던 상태');
    const t = Date.now();
    await saveDialog(six);
    await sleep(1500);
    r.eq(six.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => x.s), [200], '저장 200');
    const R = await r.api('A-REP1', { fresh: true }), o = (await R.get(`/opportunities/${D['opp:R1']}`)).body;
    await R.patch(`/opportunities/${o.id}`, { name: 'QA7A-하나기회' }, o.version);
  });
  await r.part('8', async () => {
    const email = `q06-old-${Date.now().toString(36)}@example.invalid`;
    await T.fail(email, 4);
    r.eq(throttle(email).n, 4, '실패 4회');
    r.sqlw(`UPDATE login_throttle SET updated_at = updated_at - interval '25 hours' WHERE key_hash = '${keyOf(email)}'`);
    r.eq((await T.try(email, WRONG)).status, 401, '한 번 더 틀림');
    r.eq(throttle(email).n, 1, '0에서 다시 세어 1');
  });
  await r.part('9', async () => {
    const out = wsl('up.sh', ['oldvar']);
    r.file('oldvar.log', out);
    const code = /exit=(\d+)/.exec(out)?.[1];
    r.ok(code !== '0' && code !== '124' && /CRM_LOGIN_MAX_FAILURES/i.test(out), '옛 환경 변수가 있으면 오류를 알리고 시작하지 않음(124 = 떠 있었다)', { 종료코드: code });
  });
  T.save();
});
