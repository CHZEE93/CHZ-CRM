// 준비 점검: 환경·시드·도구가 도는지만 본다. **판정이 아니다** — PASS/FAIL을 적지 않고 runs.log에도 남기지 않는다.
// 인자 없음 = API·SQL·프록시, `ui` = 브라우저 하나로 로그인·시드 화면·선택자까지. 출력: 점검 이름과 됨/안 됨, 마지막에 횟수.
import { D, Api, WEB, env, go, hold, knob, lit, pathOf, pw, rev, sleep, sql, state, textOf, wonQuote, act } from './lib.mjs';
import { S, dialog, doAction } from './selectors.mjs';
import { throttle } from './throttle.mjs';
import { clockOffset, editOpp, openMenus, sess, shownUser, serverUser, watch, WORDS } from './ui.mjs';

let n = 0, bad = 0;
const t = async (name, fn) => {
  n += 1;
  try { const v = await fn(); if (v === false) throw new Error('기대한 자료가 없음'); console.log(`됨     ${name}${v === undefined || v === true ? '' : ` :: ${JSON.stringify(v)}`.slice(0, 260)}`); } catch (e) { bad += 1; console.log(`안 됨  ${name} :: ${String(e.message).split('\n')[0].slice(0, 260)}`); }
};
const R = { log() {} }, open = (w, o) => new Api(R, w).open(o);
if (process.argv[2] !== 'ui') {
  const c = {};
  for (const w of ['A-ADM1', 'A-ADM2', 'A-MGR', 'A-REP1', 'A-REP2', 'A-OPS', 'A-OPS2', 'A-LOCK', 'B-ADM', 'B-REP', 'B-OPS', 'B-LOCK', 'B-MGR', 'Q04-T1', 'Q09-T1', 'Q10-T2', 'Q11-E', 'Q12-T1', 'Q12-T2', 'Q13-T1', 'Q15-T1']) await t(`로그인 ${w}`, async () => { c[w] = await open(w); return c[w].me.user.displayName; });
  await t('시드 건수(DB)', () => sql('SELECT (SELECT count(*) FROM company), (SELECT count(*) FROM app_user), (SELECT count(*) FROM lead), (SELECT count(*) FROM opportunity), (SELECT count(*) FROM quotation), (SELECT count(*) FROM task), (SELECT count(*) FROM activity)')[0]);
  await t('11: A-T1의 열린 건 3·5', () => sql(`SELECT (SELECT count(*) FROM lead WHERE owner_user_id = ${lit(D['u:Q11-T1'])}), (SELECT count(*) FROM opportunity WHERE owner_user_id = ${lit(D['u:Q11-T1'])})`)[0].join() === '3,5');
  await t('11: R11-51 사용자 51명과 Lead 51건', () => sql(`SELECT count(DISTINCT l.owner_user_id), count(*) FROM lead l JOIN app_user u ON u.id = l.owner_user_id WHERE u.email LIKE 'q11-p%'`)[0].join() === '51,51');
  await t('13: A-REP3 비활성, 종료 Lead·영업기회 각 3건', () => sql(`SELECT (SELECT status FROM company_membership WHERE user_id = ${lit(D['u:Q13-REP3'])}), (SELECT count(*) FROM lead WHERE owner_user_id = ${lit(D['u:Q13-REP3'])} AND status = 'DISQUALIFIED'), (SELECT count(*) FROM opportunity WHERE owner_user_id = ${lit(D['u:Q13-REP3'])} AND status = 'LOST')`)[0]);
  await t('09: 읽는 사람이 자기 Task를 봄', async () => (await c['A-REP2'].get(`/tasks/${D['task:09own']}`)).status === 200);
  await t('B-REP은 A의 거래를 못 봄(시드가 기업별로 나뉨)', async () => (await c['B-REP'].get(`/opportunities/${D['opp:R1']}`)).status === 404);
  await t('견적 라인 조회', async () => (await rev(c['A-REP1'], D['quote:R1'])).lines.length === 1);
  await t('login_throttle 키 계산', async () => { const e = `prep-${Date.now()}@example.invalid`; await new Api(R, 'x').login(e, 'QA7-틀림-0000'); return throttle(e).n === 1; });
  await t('DB 시계 차이', () => clockOffset());
  await t('13-7의 점검 쿼리(ops0.sql)', async () => { const { readFileSync } = await import('node:fs'); return { 행: sql(readFileSync(new URL('./ops0.sql', import.meta.url), 'utf8')).filter((x) => x[0] === 'ROW').length }; });
  await t('읽기 전용 SQL이 쓰기를 막음', () => { try { sql("UPDATE app_user SET email = email WHERE false"); return false; } catch { return true; } });
  await t('14: 미매핑 고객의 연동 요청이 조치 필요가 됨(Worker·Mock)', async () => {
    const a = await c['A-REP1'].must('POST', '/accounts', { name: `QA7A 점검고객 ${Date.now()}` }), k = await c['A-REP1'].must('POST', '/contacts', { accountId: a.id, name: '점검' });
    const q = await wonQuote(c['A-REP1'], c['A-MGR'], a.id, k.id, '점검 기회', D['p:A']);
    for (let i = 0; i < 40; i++) { const s = (await c['A-REP1'].get(`/quotations/${q}`)).body.integration; if (s?.status === 'ACTION_REQUIRED') { const x = (await c['A-OPS'].get(`/integration/requests/${s.requestId}`)).body; return { 상태: x.status, version: x.version }; } await sleep(500); }
    return false;
  });
  await t('10: Lead 전환 요청 형식', async () => { const l = await c['A-REP1'].must('POST', '/leads', { companyName: '점검 리드', contactName: '송하준' }); for (const v of ['start-contact', 'qualify']) { const x = await act(c['A-REP1'], `/leads/${l.id}`, v); if (x.status !== 200) throw new Error(`${v} ${x.status} ${x.code}`); } const x = await act(c['A-REP1'], `/leads/${l.id}`, 'convert', { account: { mode: 'NEW', name: `점검 전환 ${Date.now()}` }, contact: { mode: 'NEW', name: '점검' }, opportunity: { name: '점검 전환기회' } }); if (x.status >= 300) throw new Error(`${x.status} ${x.code} ${JSON.stringify(x.body?.errors)}`); return Object.keys(x.body.conversion ?? {}); });
  await t('10: 견적 제출→철회→개정', async () => { const r1 = c['A-REP1'], o = await r1.must('POST', '/opportunities', { name: '점검 개정', accountId: D['acc:R1'].id }), q = await r1.must('POST', '/quotations', { opportunityId: o.id, validUntil: '2099-12-31', contactId: D['acc:R1'].con, lines: [{ productId: D['p:A'], quantity: '2', unitPrice: '1000', discountRate: '0' }] }); for (const [v, b] of [['submit'], ['withdraw', { reason: '점검' }]]) { const x = await r1.post(`/quotations/${q.id}/revisions/1/actions/${v}`, b, (await rev(r1, q.id)).version); if (x.status !== 200) throw new Error(`${v} ${x.status} ${x.code} ${JSON.stringify(x.body?.errors)}`); } const x = await r1.post(`/quotations/${q.id}/actions/revise`, { fromRevisionNo: 1, reason: '점검' }, (await r1.get(`/quotations/${q.id}`)).body.version); if (x.status >= 300) throw new Error(`revise ${x.status} ${x.code} ${JSON.stringify(x.body?.errors)}`); return x.status; });
} else {
  await t('판정 서버 응답 머리글', async () => (await fetch(`${WEB}/`)).headers.get('cache-control') === 'no-store');
  const b = await pw().chromium.launch({ channel: 'chromium' }), ctx = await b.newContext({ viewport: { width: 1440, height: 950 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const { uiLogin } = await import('./lib.mjs');
  const mk = async (who, tab) => { const p = await ctx.newPage(); Object.assign(p, { who, seen: [], sent: [], frames: [], docs: [] }); await p.addInitScript(...watch(WORDS.company)); await p.setExtraHTTPHeaders({ 'x-qa-tab': String(tab) }); p.on('console', (m) => m.text().startsWith('QAF') && p.frames.push(JSON.parse(m.text().slice(3)))); p.setDefaultTimeout(8000); return p; };
  const seen = (p, s) => p.locator(s).first().waitFor().then(() => true);
  const p = await mk('A-MGR', 1);
  await t('화면 로그인 A-MGR', () => uiLogin(p, 'A-MGR').then(() => pathOf(p)));
  await t('화면의 사용자 = 서버의 사용자', async () => { const [a, s] = [await shownUser(p), await serverUser(p)]; if (a !== s) throw new Error(`${a} / ${s}`); return a; });
  await t('쿠키로 세션 행 찾기', async () => (await sess(p)).left > 0);
  await t('프레임 감시가 QA7A를 봄', () => p.frames.some((f) => f.old.length > 0));
  await t('검색 목록에 시드가 보임', async () => { await go(p, '/opportunities?q=QA7A-엠'); return (await textOf(p)).includes('QA7A-엠기회'); });
  await t('영업기회 수정 창에 입력', async () => { await editOpp(p, D['opp:M'], '점검 입력'); return (await dialog(p).getByLabel('기회명').inputValue()) === '점검 입력' && (await dialog(p).locator('button[type="submit"]').count()) === 1; });
  await t('프록시 붙잡기·풀기', async () => { await p.keyboard.press('Escape'); const h = await hold({ tab: 1, m: 'GET', p: 'prepcheck', when: 'res' }); const f = p.evaluate(() => fetch('/api/v1/opportunities?q=prepcheck').then((x) => x.status)); const ok = await h.held(); const { released } = await h.release(); return ok && released === 1 && (await f) === 200; });
  await go(p, '/').catch(() => {});
  for (const [n2, l, u] of [['영업기회', '영업기회 검색', '/opportunities'], ['Lead', 'Lead 검색', '/leads'], ['고객사', '고객사 검색', '/accounts'], ['활동', '활동 검색', '/activities']]) await t(`검색 칸 이름: ${n2}`, async () => { await go(p, u); return p.getByLabel(l).isVisible(); });
  await t('16: 내비의 메뉴 링크(묶음 펼침)', async () => { await openMenus(p); return p.locator('nav a').evaluateAll((x) => x.map((a) => a.getAttribute('href'))); });
  await t('이관 메뉴와 담당자 선택', async () => { await go(p, `/opportunities/${D['opp:M']}`); await doAction(p, 'transfer', /이관/); return dialog(p).locator('select[name="ownerUserId"]').isVisible(); });
  await t('견적 품목 편집 칸', async () => { await go(p, `/quotes/${D['quote:M']}`); return p.getByLabel('1행 수량').isVisible(); });
  await t('Task 서랍과 수정', async () => { await go(p, `/tasks?task=${D['task:15']}`); await seen(p, '[data-slot="links"]'); return true; });
  await t('재개 버튼과 창', async () => { await go(p, `/leads/${D['lead:13-1']}`); await p.getByRole('button', { name: '재개', exact: true }).click(); return dialog(p).getByLabel('재개 사유').isVisible(); });
  await t('로그아웃 버튼', async () => { await go(p, '/'); await p.locator(S.navLogout).click(); await p.waitForURL(/login/); return true; });
  await t('화면 로그인 A-ADM1', () => uiLogin(p, 'A-ADM1').then(() => pathOf(p)));
  await t('역할 권한 편집표', async () => { await go(p, `/admin/roles?role=${D['role:Q15'].id}`); return (await p.locator(S.permSelect('lead.create')).isVisible()) && (await p.locator('tr[data-permission]').count()); });
  await t('기업 설정', async () => { await go(p, '/admin/company'); return (await p.getByLabel('기업명').inputValue()) === 'QA7A 기업' && p.locator(S.saveCompany).count(); });
  await t('감사 화면의 행·필터', async () => { await go(p, '/admin/audit-log'); return { 행: await p.locator(S.auditRow).count(), 더보기: await p.locator(S.loadMore).count(), 대상종류: await p.locator('[data-filter="entityType"]').count(), 행위자: await p.locator('[data-filter="actor"]').count() }; });
  await t('사용자 목록에서 A-LOCK 서랍', async () => { await go(p, '/admin/users?q=a-lock'); await p.locator('tbody tr').first().locator('button, a').first().click(); await seen(p, '.c-drawer'); return true; });
  await t('사용자 등록 창의 칸', async () => { await go(p, '/admin/users'); await p.locator('[data-action="new-user"]').click(); const g = dialog(p); return (await g.getByLabel('이메일').isVisible()) && (await g.getByLabel('표시명').isVisible()) && (await g.getByLabel('초기 비밀번호').isVisible()) && g.locator('[data-role="SALES_REP"] input').isVisible(); });
  await t('화면 로그인 A-OPS, 매핑 창', async () => { await p.keyboard.press('Escape'); await ctx.clearCookies(); await uiLogin(p, 'A-OPS'); await go(p, '/admin/erp-mapping?target=PRODUCT&q=QA7-SAME'); await p.locator('tbody tr').first().locator('button, a').first().click(); return dialog(p).getByLabel('대상 Item').isVisible(); });
  await b.close();
  await knob('/reset');
}
void env; void state;
console.log(`준비 점검 ${n}개, 안 된 것 ${bad}개 (판정 아님)`);
process.exitCode = bad ? 1 : 0;
