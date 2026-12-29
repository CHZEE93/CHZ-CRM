// P7-QA-03 자동 만료 때 가림, 같은 사용자의 재개. 설정 E(유휴 2분). QA_ABS=1이면 5단계(절대 만료)만, 아니면 1~4·6·7·8. 만료 시각 계산은 q00.mjs
// 같은 만료를 여러 화면이 함께 맞는다(파도 1: 1·2·3·4·6·8, 다음: 실제로 숨긴 탭 5개, 파도 2·3: 7).
// 5단계는 12시간을 기다리지 않고 시험 세션 한 건의 절대 만료만 DB로 3분 뒤로 당긴다(abs.mjs, PM 승인 2026-12-28, 문서 §3-5)
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { ENGINE, D, WEB, go, hold, mkOpp, scenario, sleep, sql, textOf } from './lib.mjs';
import { pull } from './abs.mjs';
import { leaked } from './probe.mjs';
import { rawBrowser } from './rawtab.mjs';
import { S, TEXT, dialog } from './selectors.mjs';
import { axText, clockOffset, compare, cookieMark, findText, loginInForm, meBursts, quietEdit, quietGo, saveDialog, sess, sessOf, track, waitFor, watch } from './ui.mjs';

const W = { old: ['QA7A'], neu: [] };
const until = async (dbMs, off) => { const d = dbMs - off - Date.now(); if (d > 0) await sleep(d); };
const scrolls = (p) => p.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.scrollTop > 0).map((e) => [e.tagName, e.className, e.scrollTop]));
/** 가린 순간: 로그인 창이 있고 이전 글자가 없는 첫 프레임 */
const coverAt = (p, since) => p.frames.find((f) => f.at >= since && f.cover && f.old.length === 0)?.at;

await scenario('P7-QA-03', '자동 만료 때 가림, 같은 사용자의 재개', ['E'], async (r) => {
  const A = await r.api('A-REP1', { fresh: true, keep: true });
  const clock = await clockOffset();
  r.note('DB 시계 - PC 시계(ms)', clock);
  const mk = async (n) => (await mkOpp(A, D['acc:R1'].id, `QA7A-03 기회 ${n} ${Date.now().toString(36)}`)).id;
  const ver = async (id) => (await A.get(`/opportunities/${id}`)).body.version;
  const table = [];
  /** 계속 보이던 탭: 서버 만료 시각 뒤 2초 안에 가려지는가(Q2) */
  const judgeCover = async (p, name, exp) => {
    await until(exp - 3000, clock.offset); // 만료 전부터 기다린다
    const at = await waitFor(() => coverAt(p, exp - 30000), 15000);
    const late = at ? at + clock.offset - exp : null;
    table.push({ 화면: name, 만료: new Date(exp).toISOString(), '가림까지 ms': late, '시계 오차 ms': Math.round(clock.err) });
    r.ok(at && late <= 2000, `${name}: 만료 시각 뒤 2초 안에 가려짐`, { '가림까지 ms': late });
    if (at) r.eq(leaked(p, at + 1).length, 0, `${name}: 가린 뒤 내용이 보인 프레임 0`);
    return at;
  };

  /** 가림은 "확인하는 중"으로 먼저 시작한다. 로그인 창과 문구가 만료 뒤 2초 안에 나오는지 */
  const judgeForm = async (p, name, exp) => {
    const form = await p.locator(S.expiredForm).waitFor({ timeout: 8000 }).then(() => Date.now() + clock.offset - exp, () => null);
    r.ok(form !== null && form <= 2000, `${name}: 만료 시각 뒤 2초 안에 로그인 창`, { '로그인 창까지 ms': form });
    r.ok((await textOf(p)).includes(TEXT.covered), `${name}: 가림 문구`);
  };

  if (process.env.QA_ABS === '1') {
    await r.part('5', async () => {
      const p = await r.page('A-REP1', { init: [watch(W)] });
      await go(p, `/opportunities/${D['opp:R1']}`);
      const again = await track(p);
      pull(r, again, D['u:A-REP1']);
      await go(p, `/opportunities/${D['opp:R1']}`); // 화면이 새 남은 시간을 읽는다
      const s = again();
      while (Date.now() + clock.offset < s.abs - 60000) { // 활동을 이어 간다: 유휴 2분이므로 30초마다 메뉴를 누른다
        await p.locator('nav').getByRole('link', { name: '영업기회', exact: true }).first().click();
        await sleep(Math.min(30000, Math.max(1000, s.abs - 60000 - Date.now() - clock.offset)));
      }
      const m = again();
      r.ok(m.idle >= s.abs - 1000 || m.left > 60, '활동으로 유휴는 남아 있음', m);
      r.eq(m.absText, s.absText, '활동해도 당긴 절대 만료 시각은 그대로');
      await go(p, `/opportunities/${D['opp:R1']}`);
      await judgeCover(p, '절대 만료', s.abs);
      const e = again();
      r.ok(e.absText === s.absText && e.idle > s.abs + 2000, '유휴가 아니라 절대 만료로 가려짐(유휴 만료는 더 뒤)', { '유휴 - 절대 초': (e.idle - s.abs) / 1000 });
      await judgeForm(p, '절대 만료', s.abs);
      r.eq(await p.title(), TEXT.product, '문서 제목은 제품 이름만');
      await r.shot(p, 'absolute');
    });
    return;
  }
  // ---- 파도 1
  let wave = {};
  await r.part('1', async () => {
    const p = await r.page('A-REP1', { init: [watch(W)], video: true });
    const me = await p.evaluate(async () => (await (await fetch('/api/v1/auth/me', { headers: { 'X-Background-Request': '1' } })).json()).session);
    const s = await sess(p);
    r.eq(Object.keys(me ?? {}).sort(), ['absoluteRemainingSeconds', 'idleRemainingSeconds', 'idleTimeoutSeconds'], '/auth/me의 session 필드');
    r.eq(me?.idleTimeoutSeconds, 120, 'idleTimeoutSeconds = 설정 2분');
    r.ok(Math.abs(me?.idleRemainingSeconds - s.left) <= 3 && Math.abs(me?.absoluteRemainingSeconds - s.absLeft) <= 3, '남은 초가 DB와 맞음(조회 시간 3초 안)', { 응답: me, DB: [s.left, s.absLeft] });
    wave.p = p;
  });
  await r.part('2·3·4', async () => {
    const p = wave.p ?? (await r.page('A-REP1', { init: [watch(W)] }));
    const id = await mk('보임'), name = 'QA7A-03 만료 뒤에도 남을 이름';
    await p.setViewportSize({ width: 1440, height: 520 }); // 스크롤이 생기게
    await quietGo(p, `/opportunities/${id}`);
    // 양성 대조: 가리기 전에는 같은 검사가 내용을 찾아낸다
    const before = await axText(p);
    r.ok((await findText(p, 'QA7A')) && Object.values(before).every((t) => t.includes('QA7A')), '대조: 가리기 전에는 찾기와 접근성 트리에 내용이 있음', Object.keys(before));
    await p.mouse.move(900, 400);
    await p.mouse.wheel(0, 200);
    await sleep(500);
    const sc = await scrolls(p);
    await quietEdit(p, id, name, { visit: false });
    // 연결 끊긴 탭, 늦은 401 탭을 같은 만료에 태운다
    const off = await r.page('A-REP1', { init: [watch(W)] });
    await quietEdit(off, D['opp:R1'], 'QA7A-03 끊김');
    const late = await r.page('A-REP1', { init: [watch(W)], tab: 8 });
    const lateId = await mk('늦은401');
    await quietEdit(late, lateId, 'QA7A-03 늦은 401 뒤 저장');
    await sleep(11000); // 마지막 입력 뒤 10초: 이 뒤의 자동 요청은 유휴를 늘리지 않는다
    const again = await track(p), ex = again(), exOff = await sess(off), exLate = await sess(late);
    // 알림: 연결을 끊고 저장을 눌러 오류 알림을 띄운 채 만료를 맞는다(요청이 서버에 닿지 않아 유휴가 늘지 않는다)
    await until(exOff.idle - 5000, clock.offset);
    await off.context().setOffline(true);
    await saveDialog(off, { timeout: 2000 }).catch(() => {});
    await sleep(800);
    await r.shot(off, 'offline-alert-before-expiry');

    r.eq(again().idle, ex.idle, '손을 뗀 뒤 만료 시각이 늘지 않음');
    const at = await judgeCover(p, '보이는 탭', ex.idle);
    await judgeForm(p, '보이는 탭', ex.idle);
    r.eq(await p.title(), TEXT.product, '문서 제목은 제품 이름만');
    await r.shot(p, 'covered');
    // 3
    const act = [];
    for (let i = 0; i < 12; i++) { await p.keyboard.press('Tab'); act.push(await p.evaluate(() => { const a = document.activeElement; return a === document.body ? 'body' : a?.closest('[data-over-cover]') ? '로그인 창' : `뒤: ${a?.tagName}`; })); }
    r.ok(act.every((x) => !x.startsWith('뒤')), 'Tab 초점이 뒤 내용에 닿지 않음', act);
    const tree = await axText(p), words = ['QA7A', '기회명', '예상 공급가액'];
    for (const [k, t] of Object.entries(tree)) { r.file(`ax-covered-${k}.txt`, t); r.eq(words.filter((x) => t.includes(x)), [], `낭독기 대체: 접근성 트리(${k})에 가려진 내용 없음`); }
    const found = [];
    for (const x of words) if (await findText(p, x)) found.push(x);
    r.eq(found, [], 'Ctrl+F 대체: window.find로 가려진 내용이 찾아지지 않음');
    const from = Date.now();
    await sleep(60000);
    const auto = p.sent.filter((x) => x.at >= from && x.p !== '/auth/me');
    r.eq(auto.map((x) => `${x.m} ${x.p}`), [], '가려진 1분 동안 자동 재조회 0건(/auth/me 제외)');
    r.eq(leaked(p, at ?? from).length, 0, '가려진 1분 동안 내용이 보인 프레임 0');
    // 4
    const w = Date.now();
    await loginInForm(p, 'A-REP1');
    await p.locator(S.expiredForm).waitFor({ state: 'detached' });
    r.eq(await dialog(p).getByLabel('기회명').inputValue(), name, '재로그인 뒤 입력 그대로');
    r.eq(await scrolls(p), sc, '스크롤 그대로');
    await saveDialog(p);
    await dialog(p).waitFor({ state: 'detached' }).catch(() => {});
    r.eq(p.seen.filter((x) => x.at >= w && x.m === 'PATCH').map((x) => x.s), [200], '저장 200, 한 번');
    // 6
    r.step = '6';
    const t6 = await textOf(off);
    r.ok(t6.includes(TEXT.unknown) && !t6.includes('QA7A'), '끊긴 채 만료: 가린 채 확인 실패 안내, 알림에도 내용 없음', t6.slice(0, 200));
    await r.shot(off, 'offline-covered');
    await off.locator(S.recheck).click();
    await sleep(1500);
    r.ok((await textOf(off)).includes(TEXT.unknown), '끊긴 채 다시 확인: 안내 그대로');
    await off.context().setOffline(false);
    if (await off.locator(S.recheck).count()) await off.locator(S.recheck).click().catch(() => {});
    r.ok(await off.locator(S.expiredForm).waitFor({ timeout: 10000 }).then(() => true, () => false), '연결이 돌아오면 로그인 창');
    r.eq(leaked(off, exOff.idle - clock.offset + 2000).length, 0, '끊긴 화면: 만료 2초 뒤부터 내용이 보인 프레임 0');
    // 8
    r.step = '8';
    await until(exLate.idle + 1000, clock.offset);
    const hold8 = await hold({ tab: 8, m: 'GET', p: 'qa8late', when: 'res' });
    await late.evaluate(() => { window.__late = fetch('/api/v1/opportunities?q=qa8late', { headers: { 'X-Background-Request': '1' } }).then((x) => x.status); });
    r.ok(await hold8.held(), '옛 세션의 조회 응답을 붙잡음');
    await loginInForm(late, 'A-REP1');
    await late.locator(S.expiredForm).waitFor({ state: 'detached' });
    const c0 = await cookieMark(late);
    await hold8.release();
    r.eq(await late.evaluate(() => window.__late), 401, '붙잡았던 응답은 401');
    await sleep(1500);
    r.eq(await cookieMark(late), c0, '늦은 401 뒤에도 새 세션 쿠키 그대로(값은 적지 않음)');
    r.eq((await late.locator(S.expiredForm).count()), 0, '로그인 창이 다시 뜨지 않음');
    const z = Date.now();
    await saveDialog(late);
    await sleep(1500);
    r.eq(late.seen.filter((x) => x.at >= z && x.m === 'PATCH').map((x) => x.s), [200], '이어서 저장 200');
    r.file('cover-times.json', table);
    await r.closePages();
  });
  // ---- 실제 창에서 정말로 숨긴 탭 5개. 만료 1분 뒤 차례로 앞으로 가져온다
  await r.part('2숨긴탭', async () => {
    if (ENGINE !== 'chromium') return r.note('숨긴 탭은 Chromium만');
    const own = await r.api('A-REP1', { fresh: true }), raw = await rawBrowser(), rows = [];
    try {
      const cookie = { name: own.cookie.slice(0, own.cookie.indexOf('=')), value: own.cookie.slice(own.cookie.indexOf('=') + 1), url: WEB };
      const tabs = [];
      for (let i = 1; i <= 5; i++) {
        const t = await raw.tab(watch(W), cookie);
        await t.goto(`${WEB}/opportunities`);
        await t.until(() => location.pathname === '/opportunities' && document.body?.innerText.includes('QA7A'));
        await t.eval(async () => { await fetch('/api/v1/auth/me'); sessionStorage.setItem('chz-crm-reopened', '1'); });
        await t.goto(`${WEB}/opportunities/${D['opp:R1']}`);
        await t.until((s) => location.pathname !== '/opportunities' && !!document.querySelector(s), S.update);
        await t.eval((s) => document.querySelector(s).click(), S.update);
        await t.until(() => !!document.querySelector('[role="dialog"] input'));
        await t.eval((v) => { const el = [...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent.includes('기회명')).control; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); }, `QA7A-03 숨긴 ${i}`);
        await sleep(400);
        t.ref = (await t.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 })).data;
        await t.cdp('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
        await sleep(400);
        t.control = t.shots.at(-1)?.data;
        tabs.push(t);
      }
      await raw.hideAll();
      await sleep(11000);
      const e = sessOf(own.cookie), was = await Promise.all(tabs.map((t) => t.eval(() => document.visibilityState)));
      r.eq(was, Array(5).fill('hidden'), '시험 탭 5개가 실제로 hidden');
      await until(e.idle + 1000, clock.offset);
      r.eq(await Promise.all(tabs.map((t) => t.eval(() => document.visibilityState))), Array(5).fill('hidden'), '만료 순간에도 hidden');
      r.eq(sessOf(own.cookie).idle, e.idle, '숨은 동안 만료 시각이 늘지 않음');
      await until(e.idle + 60000, clock.offset);
      for (const [i, t] of tabs.entries()) {
        const T = Date.now();
        await t.show();
        await sleep(2300);
        const v = t.frames.find((f) => f.at >= T && f.ev === 'visibilitychange' && !f.hidden)?.at;
        const f = t.frames.filter((x) => x.at >= T && x.ev === 'frame'), form = f.find((x) => x.login && x.cover && !x.old.length)?.at;
        rows.push({ 탭: i + 1, 다시보임: v && new Date(v).toISOString(), '로그인 창까지 ms': v && form ? form - v : null, '내용 프레임(DOM)': f.filter((x) => x.old.length).length, 그림: t.shots.filter((s) => s.at >= T), t });
      }
    } finally { await raw.close(); }
    const b = await r.browser();
    for (const { 그림, t, ...x } of rows) {
      const [c, ...d] = await compare(b, t.ref, [t.control ?? t.ref, ...그림.map((s) => s.data)]);
      const bad = d.map((v, i) => (v < 1.5 ? i : -1)).filter((i) => i >= 0);
      그림.slice(0, 3).concat(bad.map((i) => 그림[i])).forEach((s, i) => writeFileSync(path.join(r.dir, `hidden-${x.탭}-${i}.jpg`), Buffer.from(s.data, 'base64')));
      Object.assign(x, { '녹화 프레임': 그림.length, '내용 프레임(녹화)': bad.length, '대조(가리기 전 녹화와 기준의 차이)': t.control ? c : '없음' });
      table.push(x);
      r.ok(x.다시보임 && x['내용 프레임(DOM)'] === 0 && bad.length === 0 && x['로그인 창까지 ms'] !== null && x['로그인 창까지 ms'] <= 2000, `숨긴 탭 ${x.탭}: 보인 뒤 내용 프레임 0, 2초 안에 로그인 창`, x);
      r.ok(t.control && c < 1.5 && 그림.length > 0, `숨긴 탭 ${x.탭}: 녹화 비교가 유효함(가리기 전 화면을 같다고 봄, 보인 뒤 녹화 있음)`, { 차이: c, 녹화: 그림.length });
    }
    r.file('cover-times.json', table);
  });
  // ---- 파도 2·3: 만료 1초 전후의 저장 10회(+시계 1시간 앞·뒤 흉내)
  await r.part('7', async () => {
    const shifts = ENGINE === 'chromium' ? [3600000, -3600000] : [];
    for (let wv = 0; wv < 2; wv++) {
      const list = [];
      for (let i = 0; i < 5; i++) {
        const id = await mk(`경계${wv * 5 + i}`), p = await r.page('A-REP1', { init: [watch(W)] });
        await quietEdit(p, id, `QA7A-03 경계 저장 ${wv * 5 + i}`);
        list.push({ p, id, v: await ver(id), when: -1000 + (wv * 5 + i) * 222 }); // -1000 ~ +998ms
      }
      const sh = wv === 1 ? await Promise.all(shifts.map(async (ms) => {
        const p = await r.page('A-REP1', { init: [watch(W)] });
        await quietEdit(p, D['opp:R1'], 'QA7A-03 시계');
        return { ms, p };
      })) : [];
      await sleep(11000);
      for (const x of sh) await x.p.evaluate((d) => { const N = Date.now.bind(Date), O = Date; Date.now = () => N() + d; window.Date = new Proxy(O, { construct: (T, a) => (a.length ? new T(...a) : new T(N() + d)) }); }, x.ms);
      const jobs = list.map(async (x) => {
        const e = await sess(x.p);
        await until(e.idle + x.when, clock.offset);
        const t = Date.now();
        await saveDialog(x.p, { timeout: 1500, noWaitAfter: true }).catch(() => (x.막힘 = true));
        await sleep(4000);
        x.보냄 = x.p.seen.filter((s) => s.at >= t && s.m === 'PATCH').map((s) => s.s);
      });
      const cl = sh.map(async (x) => {
        const e = (await sess(x.p)).idle;
        await until(e - 2000, clock.offset);
        await sleep(6000);
        // 프레임 시각은 흉내 낸 시계라 되돌려 잰다
        // 시계를 옮긴 순간에도 잠깐 가려질 수 있다(확인 뒤 풀림) — 만료 때의 가림은 내용이 마지막으로 보인 뒤 처음 가린 프레임이다
        const fr = x.p.frames.map((q) => ({ ...q, ms: q.at - x.ms + clock.offset - e })), last = fr.findLastIndex((q) => q.ev === 'frame' && q.old.length);
        const f = fr.slice(last + 1).find((q) => q.cover && q.old.length === 0), lateMs = f ? f.ms : null;
        r.note(`시계 ${x.ms / 3600000}시간: 가림이 바뀐 때(만료 기준 ms)`, fr.filter((q, i) => i && q.cover !== fr[i - 1].cover).map((q) => [q.ms, q.cover ? '가림' : '풀림']).slice(0, 8));
        r.ok(f && lateMs <= 2000 && lateMs > -3000, `시계를 ${x.ms / 3600000}시간 옮긴 화면(흉내)도 만료 뒤 2초 안에 가려짐`, { '가림까지 ms': lateMs });
      });
      await Promise.all([...jobs, ...cl]);
      await A.open({ fresh: true, keep: true }); // 기다리는 동안 준비용 세션도 만료됐다
      for (const x of list) {
        const now = await ver(x.id);
        r.ok(x.보냄.length <= 1 && now - x.v <= 1 && (x.보냄[0] !== 200) === (now === x.v), `만료 ${x.when}ms의 저장: 많아야 한 번 반영, 401이면 자동 재전송 없음`, { 요청: x.보냄, version: [x.v, now], '가려져 누르지 못함': !!x.막힘 });
      }
      await r.closePages();
    }
    r.unverified('PC 절전 뒤 복귀', '같이 쓰는 PC라 하지 않는다(PM 결정). 잔여 위험으로 보고');
    r.unverified('실제 PC 시계 1시간 앞뒤', '화면 안의 시계만 옮겨 흉내 냈다(PM 결정). 잔여 위험으로 보고');
    r.eq(sql(`SELECT count(*) FROM opportunity WHERE name LIKE 'QA7A-03 경계 저장%' AND created_at >= '${r.stamp}' GROUP BY name HAVING count(*) > 1`), [], '중복 저장 0');
  });
  await r.part('연속 요청', async () => { // QA2-P7-02
    const list = r.every.map((p, i) => ({ 화면: i + 1, '/auth/me': p.sent.filter((x) => x.p === '/auth/me').length, 몰린묶음: meBursts(p) }));
    r.file('me-bursts.json', list);
    r.eq(list.filter((x) => x.몰린묶음.length), [], `/auth/me를 몰아 보낸 화면 0(화면 ${list.length}개, 0.4초 안에 이어진 5번 이상)`);
  });
});
