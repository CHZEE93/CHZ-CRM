// P7-QA-07 계정 존재 비노출, 비밀번호 변경 잠금, 잠금 해제. 설정 L(잠금 시간만 15·25·35초)
import { Api, BASE, D, cred, diff, env, go, scenario, setActive, sleep, today } from './lib.mjs';
import { S, dialog } from './selectors.mjs';
import { Attempts, WRONG, events, locks, throttle } from './throttle.mjs';

await scenario('P7-QA-07', '계정 존재 비노출, 비밀번호 변경 잠금, 잠금 해제', ['L'], async (r) => {
  const T = new Attempts(r), A = await r.api('A-ADM1'), M = await r.api('A-MGR'), B = await r.api('B-ADM');
  const L = cred('A-LOCK'), BL = cred('B-LOCK');
  await r.api('A-LOCK', { fresh: true }); // 첫 비밀번호 변경·횟수 0
  await r.api('B-LOCK', { fresh: true });
  const [L1] = locks();
  await r.part('1', async () => {
    const who = { '있는 계정': L.email, '없는 이메일': `q07-none-${Date.now().toString(36)}@example.invalid`, '비활성 계정': cred('A-OFF').email };
    const got = Object.fromEntries(Object.keys(who).map((k) => [k, []]));
    const round = async () => { for (const [k, e] of Object.entries(who)) got[k].push(await T.try(e, WRONG)); };
    for (let i = 0; i < 5; i++) await round();
    await round(); // 6번째: 셋 다 잠겨 있어야 한다
    await sleep(Math.max(...Object.values(who).map((e) => throttle(e).남은초 ?? 0)) * 1000 + 1200);
    for (let i = 0; i < 5; i++) await round();
    await round(); // 12번째: 두 번째 잠금
    const rows = [];
    for (let i = 0; i < 12; i++) for (const k of ['없는 이메일', '비활성 계정']) { const d = diff(got['있는 계정'][i], got[k][i]); if (d.length) rows.push({ 순번: i + 1, 경우: k, 다름: d }); }
    r.file('compare.json', { 다름: rows, 상태: Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.map((x) => `${x.status} ${x.code} ${x.headers['retry-after'] ?? ''}`)])) });
    r.eq(rows, [], '세 경우의 상태·본문·머리글·잠기는 시점이 같음(§2.4-6)');
    r.eq(got['있는 계정'].map((x) => x.status), [401, 401, 401, 401, 401, 429, 401, 401, 401, 401, 401, 429], '잠기는 시점');
    const p = await r.page('A-LOCK', { login: false }); // 화면 문구 비교
    const txt = {};
    for (const [k, e] of Object.entries(who)) {
      await go(p, '/login');
      await p.getByLabel('이메일').fill(e);
      await p.getByLabel('비밀번호').fill(WRONG);
      await p.getByRole('button', { name: '로그인', exact: true }).click();
      await p.locator(S.loginRetry).waitFor().catch(() => {});
      txt[k] = (await p.locator('main, form').first().innerText()).replace(/\d+분( \d+초)?|\d+초/g, 'N').replace(/요청 참조 [0-9a-f]+/g, '요청 참조 N');
      await r.shot(p, `login-${k.replace(/ /g, '')}`);
    }
    r.ok(new Set(Object.values(txt)).size === 1, '화면 문구도 같음(남은 시간 숫자 제외)', txt);
    await sleep(1000);
  });
  await r.part('1시간분포', async () => { // 판정하지 않는다(Q3)
    const mk = async (i, off) => { const e = `q07-t${off ? 'x' : 'a'}${i}-${Date.now().toString(36)}@example.invalid`; const u = await A.must('POST', '/admin/users', { email: e, displayName: `QA7A 07시간${i}`, password: env.QA_FIRST_PASSWORD, roles: ['SALES_REP'] }); if (off) await setActive(A, u.id, false); return e; };
    const act = [], off = [], none = [];
    for (let i = 0; i < 8; i++) { act.push(await mk(i)); off.push(await mk(i, true)); none.push(`q07-n${i}-${Date.now().toString(36)}@example.invalid`); }
    const ms = { 있는계정: [], 비활성: [], 없는이메일: [] };
    for (let i = 0; i < 30; i++) for (const [k, l] of [['있는계정', act], ['비활성', off], ['없는이메일', none]]) { const x = await T.try(l[Math.floor(i / 4)], WRONG); ms[k].push(+(x.end - x.start).toFixed(1)); }
    const q = (a, f) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * f)];
    r.file('timing.json', ms);
    r.note('응답 시간 분포(ms, 30회씩, 판정하지 않음)', Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, { 최소: q(v, 0), 중앙: q(v, 0.5), p90: q(v, 0.9), 최대: q(v, 1) }])));
  });
  await r.part('2', async () => {
    let t = throttle(L.email);
    if (t.남은초 > 0) await sleep(t.남은초 * 1000 + 1200);
    const c = await r.api('A-LOCK', { fresh: true });
    const ch = (cur) => c.req('POST', '/auth/password', { currentPassword: cur, newPassword: `${env.QA_USER_PASSWORD}-x` });
    const bad = [];
    for (let i = 0; i < 5; i++) bad.push(await ch(WRONG));
    r.ok(bad.every((x) => x.status === 422 && x.body.errors?.[0]?.field === 'currentPassword' && x.body.errors[0].code === 'INVALID_VALUE'), '현재 비밀번호 5회 틀림: 422 currentPassword INVALID_VALUE', bad.map((x) => x.status));
    const six = await ch(L.pw);
    r.ok(six.status === 429 && six.code === 'ACCOUNT_LOCKED' && Number(six.headers['retry-after']) <= L1, '6번째(맞음): 429 ACCOUNT_LOCKED, Retry-After 첫 단계 이하', [six.status, six.code, six.headers['retry-after']]);
    r.eq([(await c.get('/auth/me')).status, (await c.get('/leads')).status], [200, 200], '세션 유지, 다른 조회 200');
    r.eq((await new Api(r, 'A-LOCK').login(L.email, L.pw)).status, 200, '다른 브라우저에서 로그인: 잠기지 않음');
    t = throttle(L.email);
    r.eq(t.n, 0, '로그인 실패 횟수에 영향 없음');
    // 화면: 비밀번호 변경 화면은 첫 로그인 때만 열리므로 새 사용자로 본다
    const email = `q07-first-${Date.now().toString(36)}@example.invalid`;
    await A.must('POST', '/admin/users', { email, displayName: 'QA7A 07첫로그인', password: env.QA_FIRST_PASSWORD, roles: ['SALES_REP'] });
    const p = await r.page('A-LOCK', { login: false });
    await p.goto(`${BASE}/login`);
    await p.getByLabel('이메일').fill(email);
    await p.getByLabel('비밀번호').fill(env.QA_FIRST_PASSWORD);
    await p.getByRole('button', { name: '로그인', exact: true }).click();
    const form = p.locator('[data-slot="password-change-form"]');
    await form.waitFor();
    const send = async (cur) => {
      for (const [l, v] of [['현재 비밀번호', cur], ['새 비밀번호', `${env.QA_USER_PASSWORD}-y`], ['새 비밀번호 확인', `${env.QA_USER_PASSWORD}-y`]]) await form.getByLabel(l, { exact: true }).fill(v);
      const w = p.waitForResponse((x) => x.url().endsWith('/auth/password'));
      await form.locator('[data-action="submit"]').click();
      const st = (await w).status();
      await sleep(300);
      return st;
    };
    r.eq(await send(WRONG), 422, '화면: 현재 비밀번호 틀림 422');
    r.eq(await form.getByLabel('현재 비밀번호', { exact: true }).getAttribute('aria-invalid'), 'true', '화면: 현재 비밀번호 칸의 오류로 표시, 로그아웃되지 않음');
    await r.shot(p, 'password-wrong');
    for (let i = 0; i < 4; i++) await send(WRONG);
    r.eq(await send(env.QA_FIRST_PASSWORD), 429, '화면: 5회 뒤에는 맞아도 429');
    const said = await form.innerText();
    r.ok(said.includes('현재 비밀번호를 여러 번 잘못 입력해 잠시 비밀번호를 변경할 수 없습니다.') && /\d+초 후 다시 시도할 수 있습니다\./.test(said), '화면: 변경만 잠겼다는 문구와 남은 시간', said.slice(0, 300));
    await r.shot(p, 'password-locked');
  });
  await r.part('3', async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const p = await r.page('A-ADM1'); // 화면을 먼저 열어 둔다: 잠금이 짧아 저절로 풀리기 전에 눌러야 한다
    await go(p, `/admin/users?q=${encodeURIComponent('a-lock')}`);
    await p.locator('tbody tr').first().locator('button, a').first().click();
    await p.locator('[data-action="unlock-login"]').waitFor();
    await T.fail(L.email, 5);
    r.eq((await T.try(L.email, L.pw)).status, 429, 'A-LOCK 로그인 잠금');
    const until = Date.now() + (throttle(L.email).남은초 ?? 0) * 1000, t0 = Date.now();
    await p.locator('[data-action="unlock-login"]').click();
    // 확인 창은 없다. 사용자 상세 자체가 dialog라 여기서 '해제' 단추를 또 찾으면 같은 단추를 두 번 누른다
    await sleep(1500);
    r.eq(p.seen.filter((x) => x.at >= t0 && x.p.endsWith('/actions/unlock-login')).map((x) => x.s), [204], '화면의 잠금 해제 204');
    const after = await T.try(L.email, L.pw), early = until - Date.now();
    if (early > 0) r.eq(after.status, 200, '바로 로그인 성공(잠금이 저절로 풀리기 전)');
    else r.blocked('해제 뒤 로그인', '잠금이 먼저 저절로 풀렸다. 3만 다시 실행');
    await r.shot(p, 'unlocked');
    const [x, y] = [await A.post(`/admin/users/${D['u:A-LOCK']}/actions/unlock-login`), await A.post(`/admin/users/${D['u:A-REP2']}/actions/unlock-login`)];
    r.eq([x.status, y.status, diff(x, y)], [204, 204, []], '잠기지 않은 사용자도 204, 잠김 여부를 알리지 않음');
    r.note('보안 이벤트', events(D['u:A-LOCK'], since));
  });
  await r.part('4', async () => {
    await T.fail(BL.email, 5);
    r.eq((await T.try(BL.email, BL.pw)).status, 429, 'B-LOCK 잠금');
    const b0 = throttle(BL.email);
    const x = await A.post(`/admin/users/${D['u:B-LOCK']}/actions/unlock-login`);
    r.eq([x.status, x.code], [404, 'NOT_FOUND'], '다른 기업 사용자 404');
    r.eq(throttle(BL.email).until, b0.until, 'B-LOCK은 잠긴 채');
    const m = await M.post(`/admin/users/${D['u:A-LOCK']}/actions/unlock-login`);
    r.eq([m.status, m.code], [403, 'FORBIDDEN'], 'A-MGR 403');
    const n = await A.post(`/admin/users/${D['u:A-LOCK']}/actions/unlock-login`, undefined, undefined, { csrf: null });
    r.eq([n.status, n.code], [403, 'CSRF_FAILED'], 'CSRF 토큰 없음 403');
    await B.post(`/admin/users/${D['u:B-LOCK']}/actions/unlock-login`); // 정리
  });
  T.save();
  void today;
});
