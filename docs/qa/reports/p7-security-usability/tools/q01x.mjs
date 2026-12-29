// P7-QA-01 보강: 로그아웃을 거쳐 로그인 화면이 된 탭 2가 다른 탭의 로그인을 따라가는가(3단계 FAIL의 재현율·우회 방법)
import { D, go, pathOf, refocus, scenario, sleep, uiLogin } from './lib.mjs';
import { S, userButton } from './selectors.mjs';
import { WORDS, shownUser, watch } from './ui.mjs';
process.env.QA_TAG = 'x';
await scenario('P7-QA-01', '보강: 로그인 화면이 된 탭의 추종과 우회', ['N'], async (r) => {
  const rows = [];
  for (const [next, name, who] of [['B-REP', 'QA7B 담당자', '다른 기업'], ['A-REP1', 'QA7A 담당하나', '같은 기업 다른 사용자'], ['A-MGR', 'QA7A 매니저', '같은 사용자']]) await r.part(who, async () => {
    const t1 = await r.page('A-MGR', { init: [watch(WORDS.company)], tab: 1 });
    const t2 = await r.page('A-MGR', { ctx: t1.context(), login: false, init: [watch(WORDS.company)], tab: 2 });
    await go(t2, `/quotes/${D['quote:M']}`);
    await t1.locator(S.navLogout).click();
    await t1.waitForURL(/\/login/);
    await t2.waitForURL(/\/login/);
    await sleep(800);
    const at = Date.now();
    await uiLogin(t1, next, { goto: false });
    for (let i = 0; i < 3; i++) { await sleep(1500); await refocus(t2); }
    await sleep(1500);
    const row = { 전환: who, '탭 2가 받은 storage 이벤트': t2.frames.filter((f) => f.at >= at && f.ev === 'storage').length, '탭 2가 보낸 요청': t2.sent.filter((x) => x.at >= at).length, '탭 2': await shownUser(t2), 주소: pathOf(t2) };
    r.eq(row['탭 2'], name, `${who}: 새로 고치지 않고 탭 2가 새 사용자의 화면이 됨`);
    await r.shot(t2, `follow-${next}`);
    await t2.reload();
    await userButton(t2).waitFor({ timeout: 8000 }).catch(() => {});
    row['새로 고침 뒤'] = await shownUser(t2);
    row['새로 고침 뒤 주소'] = pathOf(t2);
    await userButton(t2).click().catch(() => {});
    row['사용자 메뉴'] = (await t2.locator('.c-who').innerText().catch(() => '')).replace(/\s+/g, ' ');
    r.note(`${who}: 새로 고침(우회)`, row);
    rows.push(row);
    await r.closePages();
  });
  r.file('rows.json', rows);
});
