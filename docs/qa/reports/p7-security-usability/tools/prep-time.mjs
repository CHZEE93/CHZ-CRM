// 준비 점검(판정 아님): 줄인 시간 설정과 손 확인을 대신하는 방법이 동작하는지만 본다. runs.log와 시나리오 폴더에 아무것도 남기지 않는다.
//   e = 설정 E: 입력 없는 준비 → 2분 만료, 찾기·접근성 트리, 실제로 숨긴 탭 1개(약 4분)   l = 설정 L: 잠금 단계(약 1분)   d = 설정 D: 기본값의 시작 값(몇 초)
//   a = 절대 만료 계산 확인과, 당기는 SQL이 한 건만 고르는지(되돌리는 트랜잭션, 약 15초)
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.QA_EVID = mkdtempSync(path.join(os.tmpdir(), 'qa7-prep-'));
const { Api, D, Run, WEB, cred, sleep } = await import('./lib.mjs');
const { rawBrowser } = await import('./rawtab.mjs');
const { S } = await import('./selectors.mjs');
const { Attempts, locks, throttle } = await import('./throttle.mjs');
const { axText, clockOffset, findText, quietEdit, quietGo, sessOf, track, waitFor, watch } = await import('./ui.mjs');
let n = 0, bad = 0;
const t = (name, ok, v) => { n += 1; if (!ok) bad += 1; console.log(`${ok ? '됨    ' : '안 됨 '} ${name} :: ${JSON.stringify(v)}`.slice(0, 400)); };
const r = new Run('prep', '준비 점검'), W = { old: ['QA7A'], neu: [] };
const jobs = {
  async e() {
    const c = await clockOffset();
    const page = async () => {
      const p = await r.page('A-REP1', { init: [watch(W)] });
      await quietGo(p, `/opportunities/${D['opp:R1']}`);
      const ax = await axText(p);
      t('가리기 전: 찾기·접근성 트리가 내용을 찾음', (await findText(p, 'QA7A')) && Object.values(ax).every((x) => x.includes('QA7A')), Object.fromEntries(Object.entries(ax).map(([k, v]) => [k, v.length])));
      await quietEdit(p, D['opp:R1'], 'QA7A 점검 입력', { visit: false });
      await sleep(1000);
      const again = await track(p), s = again(), from = Date.now();
      const at = await waitFor(async () => (await p.locator(S.expiredForm).count()) && Date.now(), 150000, 100), e = again();
      t('입력 없는 준비: 만료 시각이 늘지 않고 2분에 가려짐', at && e.idle === s.idle, { '준비 끝부터 초': at && Math.round((at - from) / 1000), '만료부터 ms': at && at + c.offset - e.idle, 일반me: p.sent.filter((x) => x.at > from && x.p === '/auth/me' && !x.bg).length });
      const covered = await axText(p);
      t('가린 뒤: 찾기·접근성 트리를 읽을 수 있음', Object.values(covered).every((x) => x.length > 20), { 찾기: await findText(p, 'QA7A'), 트리: Object.fromEntries(Object.entries(covered).map(([k, v]) => [k, v.includes('QA7A')])) });
    };
    const hidden = async () => {
      const own = await new Api(null, 'A-REP1').open({ fresh: true }), raw = await rawBrowser();
      try {
        const [name, value] = [own.cookie.slice(0, own.cookie.indexOf('=')), own.cookie.slice(own.cookie.indexOf('=') + 1)];
        const x = await raw.tab(watch(W), { name, value, url: WEB });
        await x.goto(`${WEB}/opportunities`);
        await x.until(() => location.pathname === '/opportunities' && document.body?.innerText.includes('QA7A'));
        await x.eval(async () => { await fetch('/api/v1/auth/me'); sessionStorage.setItem('chz-crm-reopened', '1'); });
        await x.goto(`${WEB}/opportunities/${D['opp:R1']}`);
        await x.until((s) => location.pathname !== '/opportunities' && !!document.querySelector(s), S.update);
        await x.cdp('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
        await sleep(500);
        const shots = x.shots.length;
        await raw.hideAll();
        await sleep(500);
        t('탭이 실제로 hidden', (await x.eval(() => document.visibilityState)) === 'hidden', { '숨기기 전 녹화': shots });
        const e = sessOf(own.cookie);
        await sleep(e.left * 1000 + 5000);
        t('숨은 동안 만료 시각이 늘지 않음', sessOf(own.cookie).idle === e.idle, e.left);
        const T = Date.now();
        await x.show();
        await sleep(2300);
        const v = x.frames.find((f) => f.at >= T && f.ev === 'visibilitychange' && !f.hidden)?.at, f = x.frames.filter((q) => q.at >= T && q.ev === 'frame');
        t('다시 보인 시각·프레임·녹화를 잡음', v && f.length && x.shots.some((s) => s.at >= T), { 프레임: f.map((q) => [q.at - v, q.old.length, q.cover, q.login]), 녹화: x.shots.filter((s) => s.at >= T).length });
      } finally { await raw.close(); }
    };
    await Promise.all([page(), hidden()]);
  },
  async l() {
    const T = new Attempts(r), L = cred('B-LOCK');
    await new Api(null, 'B-LOCK').open({ fresh: true, keep: false });
    for (const [i, want] of locks().entries()) {
      const s = (await T.fail(L.email, 5)).map((x) => x.status), x = await T.try(L.email, L.pw), k = throttle(L.email);
      t(`${(i + 1) * 5}회: 잠금 ${want}초`, x.status === 429 && Number(x.headers['retry-after']) <= want && Number(x.headers['retry-after']) > want - 6 && k.n === (i + 1) * 5, [s, x.status, x.headers['retry-after'], k.n]);
      await sleep(k.남은초 * 1000 + 1200);
    }
    t('잠금이 끝나면 로그인', (await T.try(L.email, L.pw)).status === 200);
  },
  async a() {
    const { checkCalc, pullSql } = await import('./abs.mjs');
    await checkCalc(null, (ok, name, v) => t(name, ok, v));
    const c = await new Api(null, 'A-REP1').open({ fresh: true }), s = sessOf(c.cookie), id = D['u:A-REP1'];
    const go = (q) => r.sqlw(`BEGIN; ${q}; ROLLBACK;`);
    t('당기는 SQL: 살아 있는 세션이 여럿이어도 한 건', /^UPDATE 1$/m.test(go(pullSql(s, id))), sessOf(c.cookie).absText === s.absText);
    t('당기는 SQL: 읽은 값이 다르면 0건', /^UPDATE 0$/m.test(go(pullSql({ ...s, absText: s.createdText }, id))));
    t('당기는 SQL: 사용자가 다르면 0건', /^UPDATE 0$/m.test(go(pullSql(s, D['u:A-MGR']))));
  },
  async d() {
    const c = await new Api(null, 'A-REP1').open({ fresh: true });
    t('기본값의 남은 시간', true, (await c.get('/auth/me')).body.session);
  },
};
try { await jobs[process.argv[2]](); } catch (e) { n += 1; bad += 1; console.log(`안 됨  중단 :: ${e.stack.slice(0, 500)}`); }
await r.closePages();
await r.b?.close();
rmSync(process.env.QA_EVID, { recursive: true, force: true });
console.log(`준비 점검(${process.argv[2]}) ${n}개, 안 된 것 ${bad}개 (판정 아님) · 여유 메모리 ${(os.freemem() / 2 ** 30).toFixed(2)}GB`);
process.exitCode = bad ? 1 : 0;
