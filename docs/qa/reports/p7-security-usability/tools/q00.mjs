// 기본값 확인(설정 D: 덮어쓴 값 없음). 03·06이 줄인 시간으로 돌기 때문에 실제 값을 한 번씩만 본다. 끝까지 기다리지 않는다(PM 결정 2026-12-28).
//   03: /auth/me의 남은 시간이 30분·12시간에서 시작, 절대 만료 = 로그인 + 12시간이고 활동으로 바뀌지 않음   06: 5회 뒤 실제 1분이 지나 풀림, 10회·15회의 Retry-After가 300·900
import { BASE, Api, cred, fillLogin, loginSlot, scenario, sleep, state } from './lib.mjs';
import { checkCalc } from './abs.mjs';
import { S } from './selectors.mjs';
import { sessOf } from './ui.mjs';
import { Attempts, keyOf, throttle } from './throttle.mjs';

process.env.QA_TAG = 'default';
await scenario('P7-QA-03', '기본값: 유휴 30분·절대 12시간의 시작 값', ['D'], async (r) => {
  await r.part('기본값', async () => {
    const c = await r.api('A-REP1', { fresh: true }), me = (await c.get('/auth/me')).body.session, s = sessOf(c.cookie);
    r.eq(me.idleTimeoutSeconds, 1800, 'idleTimeoutSeconds 1800');
    r.ok(me.idleRemainingSeconds > 1790 && me.idleRemainingSeconds <= 1800, '유휴 남은 시간이 30분에서 시작', me.idleRemainingSeconds);
    r.ok(me.absoluteRemainingSeconds > 43190 && me.absoluteRemainingSeconds <= 43200, '절대 남은 시간이 12시간에서 시작', me.absoluteRemainingSeconds);
    r.ok(Math.abs(s.left - me.idleRemainingSeconds) <= 5 && Math.abs(s.absLeft - me.absoluteRemainingSeconds) <= 5, 'DB의 만료 시각과 맞음', [s.left, s.absLeft]);
  });
  await r.part('절대 만료 계산', async () => { r.file('absolute-calc.json', await checkCalc(r, (...a) => r.ok(...a))); });
});
await scenario('P7-QA-06', '기본값: 잠금 60·300·900초', ['D'], async (r) => {
  const T = new Attempts(r), A = cred('A-LOCK'), B = cred('B-LOCK');
  /** 같은 IP 분당 20회(기본값)에 걸려 잠금 시간을 놓치지 않게, 이어서 할 로그인 n번의 자리를 먼저 비운다 */
  const room = async (n) => { while (state.logins.filter((t) => Date.now() - t < 61000).length > 15 - n) await sleep(1000); };
  const lock = async (who, n, want) => {
    await room(7);
    r.eq((await T.fail(who.email, 5)).map((x) => x.status), [401, 401, 401, 401, 401], `${n}회째까지 401`);
    const x = await T.try(who.email, who.pw), ra = Number(x.headers['retry-after']);
    r.eq(throttle(who.email).n, n, `누적 ${n}`);
    r.ok(x.status === 429 && x.code === 'ACCOUNT_LOCKED' && ra <= want && ra > want - 6, `${n}회 잠금: Retry-After ${want}초`, [x.status, ra]);
  };
  const ui = async (n) => {
    const p = await r.page('A-LOCK', { login: false });
    await p.goto(`${BASE}/login`);
    await fillLogin(p, 'A-LOCK');
    await loginSlot();
    await p.getByRole('button', { name: '로그인', exact: true }).click();
    const t = await p.locator(S.loginRetry).innerText();
    r.ok(/^\d+분( \d+초)? 후 다시 시도할 수 있습니다\.$/.test(t.trim()), `${n}회 잠금: 화면의 분·초 문구`, t);
    await r.shot(p, `locked-${n}`);
    await r.closePages();
  };
  await r.part('10·15회', async () => {
    await new Api(r, 'A-LOCK').open({ fresh: true, keep: false }); // 횟수 0에서 시작
    for (const [n, want] of [[5, 60], [10, 300], [15, 900]]) {
      await lock(A, n, want);
      if (n > 5) await ui(n);
      // 다음 단계로 넘어가려고 잠금 끝만 앞당긴다. 횟수는 그대로다(문서 §3-5: 06은 시험 자료를 바꿀 수 있다)
      r.note(`${n}회 잠금을 끝냄`, r.sqlw(`UPDATE login_throttle SET locked_until = clock_timestamp() - interval '1 second' WHERE key_hash = '${keyOf(A.email)}'`));
    }
    await room(1);
    r.eq((await T.try(A.email, A.pw)).status, 200, '정리: 맞는 비밀번호로 로그인');
  });
  await r.part('실제 1분', async () => {
    await new Api(r, 'B-LOCK').open({ fresh: true, keep: false });
    await room(9);
    await lock(B, 5, 60);
    const t = Date.now(), left = throttle(B.email).남은초;
    await sleep((left - 5) * 1000);
    r.eq((await T.try(B.email, B.pw)).status, 429, '풀리기 5초 전: 아직 429');
    await sleep(Math.max(0, t + left * 1000 + 1200 - Date.now()));
    r.eq((await T.try(B.email, B.pw)).status, 200, '1분이 지나면 맞는 비밀번호로 로그인');
  });
  T.save();
});
