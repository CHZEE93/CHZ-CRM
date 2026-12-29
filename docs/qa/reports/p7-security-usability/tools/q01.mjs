// P7-QA-01 두 탭에서 다른 기업 사용자로 전환, 로그아웃. QA_CONTROL=1: 수정 전 빌드에서 섞임을 잡아내는지(양성 대조, §2.4-4)
import { BASE, D, go, inputsOf, pathOf, refocus, scenario, sleep, textOf, uiLogin } from './lib.mjs';
import { leaked, learnedAt, mixed } from './probe.mjs';
import { S, userButton } from './selectors.mjs';
import { WORDS, editOpp, muteStorage, saveDialog, shownUser, waitFor, watch, writes } from './ui.mjs';

const CONTROL = process.env.QA_CONTROL === '1';
if (CONTROL) process.env.QA_TAG = 'control';
const TYPED = 'QA7A 엠기회 저장 안 한 이름';

await scenario('P7-QA-01', CONTROL ? '양성 대조(수정 전 빌드)' : '두 탭에서 다른 기업 사용자로 전환, 로그아웃', ['N'], async (r) => {
  /** 탭 1·2·3을 A-MGR로: 2 = 검색 목록 뒤 수정 창에 입력, 3 = 견적 상세 */
  const prepare = async (words, mute = false) => {
    const init = [watch(words)];
    const t1 = await r.page('A-MGR', { init, tab: 1, video: true });
    const ctx = t1.context();
    const t2 = await r.page('A-MGR', { ctx, login: false, init: mute ? [...init, muteStorage] : init, tab: 2 });
    const t3 = await r.page('A-MGR', { ctx, login: false, init, tab: 3 });
    await go(t2, '/opportunities?q=QA7A');
    await editOpp(t2, D['opp:M'], TYPED);
    await go(t3, `/quotes/${D['quote:M']}`);
    return [t1, t2, t3];
  };
  const logout1 = async (t1) => { const t = Date.now(); await t1.locator(S.navLogout).click(); await t1.waitForURL(/\/login/); return t; };
  /** 전환 뒤 공통 판정 */
  const judge = async (p, name, since, neu) => {
    const L = learnedAt(p, since);
    r.eq(mixed(p, since).length, 0, `${name}: 이전 사용자의 틀과 새 사용자의 자료가 함께 있는 프레임 0`);
    const lk = leaked(p, L);
    r.ok(lk.length === 0, `${name}: 전환을 안 뒤 이전 내용이 보인 프레임 0`, { '안 시각(전환 뒤 ms)': L - since, 프레임: lk.slice(0, 3) });
    r.eq(writes(p, since), [], `${name}: 나간 쓰기 요청 0`);
    if (neu) {
      const u = await waitFor(async () => (await shownUser(p)) === neu && neu);
      r.eq(u ?? (await shownUser(p)), neu, `${name}: 화면의 사용자`);
      r.ok(!/QA7A|[0-9a-f]{8}-/.test(pathOf(p)), `${name}: 주소에 앞 사용자의 검색어·레코드 id 없음`, pathOf(p));
    }
  };

  if (CONTROL) {
    await r.part('대조', async () => {
      const [t1, t2, t3] = await prepare(WORDS.company);
      const t = await logout1(t1);
      await uiLogin(t1, 'B-REP', { goto: false });
      await t2.keyboard.press('Escape');
      for (let i = 0; i < 3; i++) { await refocus(t2); await sleep(2500); }
      await r.shot(t2, 'control-tab2');
      // 섞임은 옛 틀에서 새 자료를 불러야 생긴다: 입력 창이 없는 탭 3에서 메뉴로 옮긴다(문서를 다시 열지 않는다)
      for (const n of ['영업기회', '고객사']) { await t3.locator('nav').getByRole('link', { name: n, exact: true }).first().click({ timeout: 5000 }).catch((e) => r.note(`탭 3 메뉴 ${n}`, e.message.split('\n')[0])); await sleep(2500); await r.shot(t3, `control-tab3-${n}`); }
      const got = { 섞임: mixed(t2, t).length + mixed(t3, t).length, 이전내용: leaked(t2, t).length, '탭 2 사용자': await shownUser(t2), '탭 3 사용자': await shownUser(t3), '섞인 예': mixed(t3, t)[0] };
      r.ok(got.섞임 > 0 || got.이전내용 > 0, '검사가 수정 전 빌드의 두 탭 증상을 잡는다', got);
      if (!got.섞임) r.note('섞인 프레임은 잡지 못했다: 이 경우 01·02의 "섞임 0"은 근거가 되지 않는다', got);
    });
    return;
  }

  for (const [set, words, next, name] of [['', WORDS.company, 'B-REP', 'QA7B 담당자'], ['6-', WORDS.sameCompany, 'A-REP1', 'QA7A 담당하나']]) {
    await r.part(set ? '6(1·2)' : '2', async () => {
      const [t1, t2, t3] = await prepare(words);
      const t = await logout1(t1);
      for (const [p, n] of [[t2, '탭 2'], [t3, '탭 3']]) {
        await p.waitForURL(/\/login/, { timeout: 5000 }).catch(() => {});
        r.ok(pathOf(p).startsWith('/login'), `로그아웃: ${n}가 로그인 화면이 됨`, pathOf(p));
        await judge(p, `로그아웃 ${n}`, t);
        r.ok(!(await inputsOf(p)).some((v) => v.includes(TYPED)) && !(await textOf(p)).includes(TYPED), `로그아웃: ${n}에 저장하지 않은 입력 없음`);
        await r.shot(p, `${set}logout-${n}`);
      }
      await r.closePages();
    });
    await r.part(set ? '6(3)' : '3', async () => {
      const [t1, t2, t3] = await prepare(words);
      const t = await logout1(t1);
      await uiLogin(t1, next, { goto: false });
      for (let i = 0; i < 3; i++) { await sleep(20000); await refocus(t2); } // 1분 동안 창 복귀 3회
      await sleep(1500);
      await judge(t2, '전환 탭 2', t, name);
      await judge(t3, '전환 탭 3', t, name);
      const same = await Promise.all([t1, t2].map((p) => p.evaluate(() => [...document.querySelectorAll('nav a')].map((a) => a.textContent.trim()).join('·'))));
      r.eq(same[1], same[0], '탭 2의 메뉴가 새 사용자의 것');
      r.eq(pathOf(t2).split('?')[0], pathOf(t1).split('?')[0], '탭 2의 주소가 새 사용자의 첫 화면');
      await userButton(t2).click();
      const who = await t2.locator('.c-who').innerText();
      r.ok(who.includes(name) && who.includes(set ? 'QA7A 기업' : 'QA7B 기업'), '사용자 메뉴의 이름·기업', who);
      await r.shot(t2, `${set}switched`);
      await r.closePages();
    });
  }
  await r.part('4', async () => {
    const [t1, t2] = await prepare(WORDS.company, true);
    const t = await logout1(t1);
    await uiLogin(t1, 'B-REP', { goto: false });
    r.note('storage 이벤트를 막은 탭 2의 저장 직전 화면', { 사용자: await shownUser(t2), 주소: pathOf(t2) });
    const s = Date.now();
    await saveDialog(t2, { timeout: 3000 }).catch(() => r.note('저장을 누르기 전에 이미 다시 열렸다'));
    await sleep(3000);
    r.eq(writes(t2, t), [], '저장 요청이 나가지 않음');
    // storage를 못 받았으므로 "안 시각"은 창 복귀나 저장(요청 직전 검사)
    const lk = leaked(t2, Math.min(learnedAt(t2, s), s + 1000));
    r.ok(lk.length === 0, '검사가 막은 뒤 이전 내용이 보인 프레임 0', lk.slice(0, 3));
    r.eq(mixed(t2, t).length, 0, '섞인 프레임 0');
    r.eq(await waitFor(async () => (await shownUser(t2)) === 'QA7B 담당자' && 'QA7B 담당자'), 'QA7B 담당자', '탭 2가 새 사용자로 다시 열림');
    await r.shot(t2, 'muted-after-save');
    await r.closePages();
  });
  await r.part('5', async () => {
    const [a, b] = [await r.api('A-MGR', { fresh: true }), await r.api('B-REP', { fresh: true })];
    const v = async () => [(await a.get(`/opportunities/${D['opp:M']}`)).body.version, (await b.get(`/opportunities/${D['opp:BR']}`)).body.version];
    const v0 = await v();
    for (const [n, id] of [['A', D['opp:M']], ['B', D['opp:BR']]]) {
      const x = await b.patch(`/opportunities/${id}`, { name: 'QA7A 침입' }, v0[n === 'A' ? 0 : 1], { csrf: a.me.csrfToken });
      r.eq([x.status, x.code], [403, 'CSRF_FAILED'], `옛 CSRF 토큰 + 지금 쿠키로 ${n} 기업 영업기회 PATCH`);
    }
    r.eq(await v(), v0, '두 영업기회의 version 불변');
    const g = await b.get(`/opportunities/${D['opp:M']}`);
    r.eq([g.status, g.code], [404, 'NOT_FOUND'], 'B-REP으로 A의 id 조회');
  });
  r.eye('탭 1의 녹화(video/)와 캡처에서 탭 2·3이 바로 가려졌는지 본다');
  void BASE;
});
