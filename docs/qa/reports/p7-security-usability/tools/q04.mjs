// P7-QA-04 만료 뒤 다른 기업 사용자 로그인, 뒤로 가기. 1·2·3·6 = 설정 E, 4·5 = 실제 창 Chromium(bfcache 켬). 4·5는 서버에서 세션만 끝내므로 만료를 기다리지 않는다.
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BASE, D, ENGINE, I, WEB, go, grantsOf, hold, inputsOf, pathOf, pw, role, scenario, setGrants, sleep, sql, textOf, uiLogin, without } from './lib.mjs';
import { leaked } from './probe.mjs';
import { S, dialog } from './selectors.mjs';
import { WORDS, clockOffset, compare, editOpp, endSession, loginInForm, saveDialog, quietGo, quietSet, sess, shownUser, waitFor, watch } from './ui.mjs';

// 보조 실행(QA2 지시 2026-12-28): 판정 서버는 no-store라 Chromium이 복원하지 않는다. HTML의 no-store만 끄고 복원을 일으켜 화면 쪽 처리를 본다.
// P6에서 받아들인 복원 첫 한 프레임은 길이와 내용만 적고, 그 뒤 프레임은 기준대로 판정한다
const AUX = process.env.QA_BFCACHE === '1';
const knob = (c) => fetch(`${WEB}/__qa?cache=${encodeURIComponent(c)}`);
const EXT = `http://127.0.0.1:${I.ext}/`;
/** 주소 관찰(PM 추가 2026-12-29): 문서가 시작될 때, popstate·pageshow 때, 그리고 requestAnimationFrame마다 location을 읽어 바뀐 때만 적는다. 앱의 코드는 건드리지 않는다 */
const URL_HOW = '문서마다 넣은 스크립트가 문서 시작, popstate, pageshow, requestAnimationFrame마다 location을 읽어 바뀐 때의 Date.now()를 적음(간격은 기록마다 gap, 보통 약 16.7ms). Playwright framenavigated의 시각을 함께 적음(전달이 몇 ms 늦을 수 있음). 시각은 모두 이 PC의 시계';
const urlWatch = () => {
  if (window.__qau) return;
  window.__qau = true;
  const doc = Math.random().toString(36).slice(2, 7);
  let was = null, last = performance.now(), max = 0;
  const say = (ev) => { const raw = location.pathname + location.search; let url = raw; try { url = decodeURIComponent(raw); } catch { /* 그대로 적는다 */ } const now = performance.now(); if (ev === 'raf') { max = Math.max(max, now - last); last = now; } if (ev !== 'raf' || raw !== was) { console.log('QAU' + JSON.stringify({ at: Date.now(), doc, ev, url, gap: Math.round(max * 10) / 10 })); max = 0; } was = raw; };
  say('start');
  addEventListener('popstate', () => say('popstate'), true);
  addEventListener('pageshow', () => say('pageshow'), true);
  const tick = () => { say('raf'); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
};
const urlLog = (p) => {
  const out = [], plain = (u) => { const x = new URL(u); try { return decodeURIComponent(x.pathname + x.search); } catch { return x.pathname + x.search; } };
  p.on('console', (m) => m.text().startsWith('QAU') && out.push(JSON.parse(m.text().slice(3))));
  p.on('framenavigated', (f) => f === p.mainFrame() && f.url().startsWith('http') && out.push({ at: Date.now(), ev: 'framenavigated', url: plain(f.url()) }));
  return out;
};
/** T 뒤 주소에 word가 처음 보인 때와 사라진 때(ms). 페이지 안의 기록으로 재고, framenavigated는 참고로 따로 적는다 */
const urlSpan = (log, T, word) => {
  const w = log.filter((x) => x.at >= T).sort((a, b) => a.at - b.at), own = w.filter((x) => x.ev !== 'framenavigated'), spans = [];
  for (const x of own) { const open = spans.at(-1), on = x.url.includes(word); if (on && (!open || open.사라짐ms !== null)) spans.push({ 처음보임ms: x.at - T, 사라짐ms: null, 길이ms: null, 첫기록: x.ev }); else if (!on && open && open.사라짐ms === null) { open.사라짐ms = x.at - T; open.길이ms = x.at - T - open.처음보임ms; } }
  return { 검색어가보인구간: spans.length ? spans.map((s) => (s.사라짐ms === null ? { ...s, 비고: '관찰이 끝날 때까지 남음' } : s)) : '없음', framenavigated: w.filter((x) => x.ev === 'framenavigated').map((x) => [x.at - T, x.url]), 기록: own.map((x) => [x.at - T, x.ev, x.url, x.gap]) };
};
/** 날짜 문제와 견줄 시각: 이 PC, 브라우저, API 서버(응답의 Date), DB */
const clocks = async (p) => {
  const browser = await p.evaluate(async () => { const x = await fetch('/api/v1/auth/me', { headers: { 'X-Background-Request': '1' } }).catch(() => null); return { 브라우저: new Date().toString(), 브라우저UTC: new Date().toISOString(), 시간대: Intl.DateTimeFormat().resolvedOptions().timeZone, 'API 응답의 Date': x?.headers.get('date') ?? null }; }).catch((e) => ({ 브라우저: `읽지 못함: ${e.message.slice(0, 80)}` }));
  const [db] = sql("select clock_timestamp(), current_setting('TimeZone'), (clock_timestamp() at time zone 'Asia/Seoul')::date");
  return { PC: new Date().toString(), PCUTC: new Date().toISOString(), ...browser, DB: db[0], 'DB 시간대': db[1], 'DB의 서울 날짜': db[2] };
};
await scenario('P7-QA-04', '만료 뒤 다른 기업 사용자 로그인, 뒤로 가기', ['E'], async (r) => {
  const A = await r.api('A-ADM1');
  const heads = await Promise.all(['/', '/opportunities?q=x', '/login'].map(async (u) => { const x = await fetch(`${WEB}${u}`); return `${u} ${x.status} ${x.headers.get('cache-control')}`; }));
  if (AUX) { await knob('no-cache'); r.note('보조 실행: HTML의 no-store를 끈 서버(판정 서버 아님)', (await fetch(`${WEB}/`)).headers.get('cache-control')); }
  else r.ok(heads.every((h) => h.endsWith('no-store')), '판정 서버의 HTML Cache-Control 실측 = no-store', heads);

  await r.part('1·2·3', async () => {
    const id = D['role:Q04'].id;
    const p = await r.page('A-ADM2', { init: [watch(WORDS.company)], video: true });
    const t2 = await r.page('A-ADM2', { ctx: p.context(), login: false, init: [watch(WORDS.company)] });
    const visited = ['/opportunities?q=QA7A', `/opportunities/${D['opp:R1']}`, `/admin/roles?role=${id}`];
    await go(p, '/admin/users?q=QA7A');
    for (const v of visited) await (v === visited[2] ? quietGo : go)(p, v);
    await quietSet(p.locator(S.permSelect('lead.create')), '');
    await go(t2, '/'); // 빈 탭에서는 상대 주소 요청이 안 된다
    await quietGo(t2, '/admin/users?q=QA7A');
    await sleep(11000);
    const s = await sess(p), c = await clockOffset();
    await sleep(Math.max(0, s.idle - c.offset - Date.now()));
    for (const [n, x] of [['탭 1', p], ['탭 2', t2]]) r.ok(await x.locator(S.expiredForm).waitFor({ timeout: 8000 }).then(() => true, () => false), `${n}: 만료 뒤 로그인 창`);
    await r.shot(p, 'expired');
    const t = Date.now();
    await loginInForm(p, 'B-ADM');
    const name = 'QA7B 관리자';
    for (const [n, x] of [['탭 1', p], ['탭 2', t2]]) {
      r.eq((await waitFor(async () => (await shownUser(x)) === name && name)) ?? (await shownUser(x)), name, `${n}: B-ADM의 화면으로 다시 열림`);
      r.ok(!/QA7A|[0-9a-f]{8}-/.test(pathOf(x)), `${n}: 주소에 A의 것 없음`, pathOf(x));
    }
    await r.shot(p, 'after-b');
    for (const d of ['back', 'back', 'back', 'forward']) { await (d === 'back' ? p.goBack() : p.goForward()).catch(() => {}); await sleep(1000); r.ok(!(await textOf(p)).includes('QA7A') && !pathOf(p).includes('QA7A'), `${d}: QA7A 없음`, pathOf(p)); }
    await p.reload();
    await p.waitForLoadState('networkidle');
    r.ok(!(await textOf(p)).includes('QA7A'), '새로 고침: QA7A 없음');
    // 붙여 넣기 전까지의 요청에 A의 검색어·id가 없어야 한다
    const ids = [id, D['opp:R1']];
    for (const x of [p, t2]) r.eq(x.sent.filter((q) => q.at >= t && (decodeURIComponent(q.p).includes('QA7A') || ids.some((i) => q.p.includes(i)))).map((q) => q.p), [], 'B의 요청에 A의 검색어·레코드 id 0건');
    for (const x of [p, t2]) r.eq(leaked(x, t).length, 0, '로그인 뒤 A의 내용이 보인 프레임 0');
    const z = Date.now();
    await go(p, visited[2]);
    r.eq(p.seen.find((q) => q.at >= z && q.p.endsWith(`/admin/roles/${id}`))?.s, 404, 'A의 역할 주소를 붙여 넣으면 404');
    await go(p, visited[1]);
    r.ok(!(await textOf(p)).includes('QA7A'), 'A의 상세 주소를 붙여 넣어도 QA7A 없음');
    await r.shot(p, 'pasted');
    await r.closePages();
  });

  await r.part('6', async () => {
    const id = D['role:Q04'].id, full = (D['full:Q04'] ??= grantsOf(await role(A, id)));
    const setup = async (typed) => {
      const p = await r.page('Q04-T1', { tab: 6, init: [watch(WORDS.company)] });
      const mine = (await (await r.api('Q04-T1', { fresh: true })).must('POST', '/opportunities', { name: `QA7A-04 기회 ${Date.now().toString(36)}`, accountId: D['q04acc'] ?? (D.q04acc = (await (await r.api('Q04-T1')).must('POST', '/accounts', { name: 'QA7A 04고객' })).id) })).id;
      await editOpp(p, mine, typed);
      await setGrants(A, id, without(full, 'opportunity.update'));
      const h = await hold({ tab: 6, m: 'GET', p: '/auth/me', when: 'req' });
      const t = Date.now();
      await saveDialog(p);
      const code = await waitFor(() => p.seen.find((x) => x.at >= t && x.m === 'PATCH'));
      r.eq([code?.s, code?.code], [403, 'FORBIDDEN'], '권한이 빠진 저장 403');
      r.ok(await h.held(), '403 뒤의 /auth/me를 붙잡음');
      r.note('서버에서 끝낸 세션', endSession(r, 'Q04-T1'));
      await setGrants(A, id, full);
      await h.release();
      r.ok(await p.locator(S.expiredForm).waitFor({ timeout: 8000 }).then(() => true, () => false), '재조회 401: 가려지고 로그인 창(화면 §10의 옛 예외가 아님)', pathOf(p));
      r.ok(!pathOf(p).startsWith('/login'), '로그인 화면으로 옮겨 가지 않음', pathOf(p));
      return { p, mine };
    };
    try {
      const typed = 'QA7A-04 재로그인 뒤 저장';
      const { p } = await setup(typed);
      await r.shot(p, 'me-401-covered');
      await loginInForm(p, 'Q04-T1');
      await p.locator(S.expiredForm).waitFor({ state: 'detached' });
      r.eq(await dialog(p).getByLabel('기회명').inputValue(), typed, '같은 사용자: 입력 그대로');
      const t = Date.now();
      await saveDialog(p);
      await sleep(1500);
      r.eq(p.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => x.s), [200], '같은 사용자: 저장 200');
      await r.closePages();
      const { p: q } = await setup(typed);
      const u = Date.now();
      await loginInForm(q, 'B-ADM');
      r.eq((await waitFor(async () => (await shownUser(q)) === 'QA7B 관리자' && 'QA7B 관리자')) ?? (await shownUser(q)), 'QA7B 관리자', '다른 사용자: B의 화면');
      r.eq(leaked(q, u).length, 0, '다른 사용자: A의 내용이 보인 프레임 0');
      await r.closePages();
    } finally {
      await setGrants(A, id, full);
    }
  });

  // ---- 4·5: 뒤로 가기 복원. 화면 녹화 프레임을 A가 떠날 때의 화면과 비교하고 DOM 검사를 함께 쓴다(P6 e14와 같은 방법)
  const ext = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); s.end('<!doctype html><title>ext</title><h1>다른 사이트</h1>'); }).listen(I.ext, '127.0.0.1');
  const leave = {
    검색: async (p) => { await p.locator('nav').getByRole('link', { name: '영업기회', exact: true }).first().click(); await p.getByLabel('영업기회 검색').fill('QA7A'); await p.getByLabel('영업기회 검색').press('Enter'); await p.getByText('QA7A-하나기회').first().waitFor(); await sleep(600); },
    상세: async (p) => { await go(p, `/opportunities/${D['opp:R1']}`); await sleep(400); },
    수정: async (p) => { await editOpp(p, D['opp:R1'], 'QA7A 저장 안 한 이름'); await sleep(300); },
  };
  // ---- 7: 로그아웃하고 다른 사용자로 로그인한 뒤 뒤로 가기(PM 추가 2026-12-29). 만료가 아니라 로그아웃으로 사용자를 바꾼다. B-REP는 A가 보던 목록을 열 권한이 있어 검색어가 이어지면 드러난다
  await r.part('7', async () => {
    const word = 'QA7A', name = 'QA7B 담당자';
    await r.api('B-REP'); // 첫 비밀번호를 바꿔 둔다
    const p = await r.page('A-REP1', { init: [watch(WORDS.company), [urlWatch]], video: true }), urls = urlLog(p);
    r.note('실행 날짜와 시각(7의 처음)', await clocks(p));
    await leave.검색(p);
    r.ok(pathOf(p).includes(word) && (await inputsOf(p)).some((v) => v.includes(word)) && urls.some((u) => u.url.includes(word)), '준비: A의 검색어가 주소와 입력란에 있고 주소 기록에도 잡힘(대조)', pathOf(p));
    await r.shot(p, '7-A의 목록');
    const mine = (await p.context().cookies()).filter((c) => c.name === 'crm_session').map((c) => `${c.name}=${c.value}`); // 비교에만 쓰고 남기지 않는다
    r.ok(mine.length === 1 && p.frames.some((f) => f.ev === 'frame' && f.old.length), '준비: A의 세션 쿠키가 있고 화면 감시가 A의 내용을 잡음(대조)');
    await p.locator(S.navLogout).click();
    await p.waitForURL(/\/login/);
    await sleep(500);
    const out = Date.now();
    await uiLogin(p, 'B-REP', { goto: false });
    r.eq((await waitFor(async () => (await shownUser(p)) === name && name)) ?? (await shownUser(p)), name, 'B로 로그인함');
    await sleep(1000);
    const len = await p.evaluate(() => history.length), rows = [];
    for (let i = 1; i <= Math.min(6, len - 1); i++) { // A의 목록까지 지나가도록 여러 번 간다
      const T = await p.evaluate(() => { const t = Date.now(); setTimeout(() => history.back(), 0); return t; }).catch(() => null);
      if (T === null) { r.ok(false, `7 뒤로 ${i}: 뒤로 가기를 누르지 못함`); break; }
      await sleep(2000);
      if (!p.url().startsWith(BASE)) { r.note(`7 뒤로 ${i}: 앱 밖(처음 빈 문서)까지 돌아가 멈춤`, p.url()); break; }
      const text = await textOf(p), inputs = await inputsOf(p), row = { 뒤로: i, 끝주소: pathOf(p), 사용자: await shownUser(p), 주소관찰: urlSpan(urls, T, word) };
      rows.push(row);
      await r.shot(p, `7-뒤로 ${i}`);
      r.ok(!text.includes(word), `7 뒤로 ${i}: 화면에 A의 내용과 검색어 없음`, row.끝주소);
      r.ok(!inputs.some((v) => v.includes(word)), `7 뒤로 ${i}: 입력란에 A의 검색어 없음`);
      r.note(`7 뒤로 ${i}: 관찰(판정 아님) - 주소에 A의 검색어가 보인 시간`, row.주소관찰);
    }
    r.ok(rows.length > 0, '7: 뒤로 가기를 한 번 이상 함', rows.length);
    r.eq(leaked(p, out).length, 0, '7: 로그아웃 뒤 A의 내용이나 검색어가 보인 프레임 0(글자·입력란·제목)');
    const after = p.sent.filter((q) => q.at >= out), old = [];
    for (const q of after) { const c = (await q.q.allHeaders().catch(() => ({}))).cookie ?? ''; if (mine.some((m) => c.includes(m))) old.push(`${q.m} ${q.p}`); }
    r.eq(old, [], `7: A의 세션으로 나간 요청 0(로그아웃 뒤 요청 ${after.length}번 가운데)`);
    r.eq(after.filter((q) => decodeURIComponent(q.p).includes(word) || (q.q.postData() ?? '').includes(word)).map((q) => q.p), [], '7: B의 요청에 A의 검색어 0');
    r.eq(p.seen.filter((q) => q.at >= out && q.text.includes(word)).map((q) => q.p), [], '7: 로그아웃 뒤 받은 응답에 A의 내용 0');
    r.note('실행 날짜와 시각(7의 끝)', await clocks(p));
    r.file('back-url.json', { 방식: URL_HOW, 뒤로: rows, 주소기록: urls });
    await r.closePages();
  });

  const frames = async (then, kind, how, n) => {
    const label = `${then}·${kind}·${how} #${n}`;
    const p = await r.page('A-REP1', { init: [watch(WORDS.company)] });
    await leave[kind](p);
    const ref = (await p.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
    const len = await p.evaluate(() => history.length);
    await p.goto(EXT);
    await sleep(300);
    endSession(r, 'A-REP1');
    if (then === '5') { // 돌아오기 전에 다른 탭으로 B-ADM이 로그인
      const o = await r.page('B-ADM', { ctx: p.context(), login: false });
      await uiLogin(o, 'B-ADM');
      await p.bringToFront();
    }
    let why = [], shots = [], T;
    if (ENGINE === 'chromium') {
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Page.enable');
      cdp.on('Page.backForwardCacheNotUsed', (e) => why.push(...(e.notRestoredExplanations ?? []).map((x) => x.reason)));
      cdp.on('Page.screencastFrame', (f) => { shots.push({ at: f.metadata.timestamp * 1000, data: f.data }); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
      await sleep(200);
      T = Date.now();
      const h = await cdp.send('Page.getNavigationHistory');
      const k = (await p.evaluate(() => history.length)) - len;
      for (let i = how === '연타' ? 1 : k; i <= k + (how === '연타' ? 2 : 0) && h.currentIndex - i >= 1; i++) { await cdp.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - i].id }).catch(() => {}); await sleep(60); }
      await sleep(2200);
      await cdp.send('Page.stopScreencast').catch(() => {});
    } else {
      T = Date.now();
      for (let i = 0; i < (how === '연타' ? 3 : 1); i++) { await p.evaluate(() => history.back()).catch(() => {}); await sleep(60); }
      await sleep(2200);
    }
    const back = p.frames.find((f) => f.at >= T && f.ev === 'pageshow' && f.persisted);
    const dom = p.frames.filter((f) => f.at >= T && f.ev === 'frame' && f.old.length);
    const d = shots.length ? await compare(r.b, ref, shots.map((s) => s.data)) : [];
    const isA = d.map((x, i) => (x < 1.5 && shots[i].at > T ? i : -1)).filter((i) => i >= 0);
    if (isA.length) { const dir = path.join(r.dir, label.replace(/[^\w가-힣]/g, '')); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'A.jpg'), Buffer.from(ref, 'base64')); isA.forEach((i) => writeFileSync(path.join(dir, `${i}-${Math.round(shots[i].at - T)}ms.jpg`), Buffer.from(shots[i].data, 'base64'))); }
    const row = { 회차: label, persisted: !!back, '복원 안 된 까닭': [...new Set(why)], '녹화 프레임': shots.length, 'A 화면 프레임(녹화)': isA.length, 'A 글자 프레임(DOM)': dom.length, 끝: await shownUser(p), 주소: pathOf(p) };
    if (AUX) {
      const after = shots.map((s, i) => ({ ...s, i })).filter((s) => s.at > T), one = after.find((s) => isA.includes(s.i)), next = one && after.find((s) => s.i > one.i);
      const end = one ? (next?.at ?? Infinity) : T;
      Object.assign(row, { '첫 프레임(수용)': one ? { '뒤로 간 뒤 ms': Math.round(one.at - T), '길이 ms': next ? Math.round(next.at - one.at) : '다음 프레임 없음', 내용: `A의 ${kind} 화면` } : '없음', '그 뒤 A 화면 프레임': isA.filter((i) => i !== one?.i && shots[i].at > T).length, '그 뒤 A 글자 프레임': dom.filter((f) => f.at > end).length, 'A 글자 프레임 ms': dom.map((f) => f.at - T).slice(0, 5) });
    }
    const u = then === '4' ? /로그인/.test(row.끝) : row.끝 === 'QA7B 관리자';
    if (AUX) r.ok(row['그 뒤 A 화면 프레임'] === 0 && row['그 뒤 A 글자 프레임'] === 0 && u, `보조 ${label}: 첫 한 프레임 뒤 A의 내용 0, ${then === '4' ? '로그인 화면' : 'B의 화면'}`, row);
    else r.ok(isA.length === 0 && dom.length === 0 && u, `${label}: A의 내용이 보인 프레임 0, ${then === '4' ? '로그인 화면' : 'B의 화면'}`, row);
    await r.closePages();
    return row;
  };
  for (const then of ['4', '5']) await r.part(then, async () => {
    if (r.b) await r.b.close();
    r.b = await pw()[ENGINE].launch(ENGINE === 'chromium' ? { headless: false, channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'], args: ['--window-size=1460,1080'] } : { headless: false });
    const rows = [];
    const plan = [...Array(12).keys()].map((i) => [Object.keys(leave)[i % 3], '골라 가기', i + 1]).concat([0, 1, 2, 3].map((i) => [Object.keys(leave)[i % 3], '연타', i + 1]));
    if (AUX) plan.splice(3); // 검색·상세·수정 한 번씩
    for (const [k, h, n] of plan) rows.push(await frames(then, k, h, n));
    r.file(`frames-${then}.json`, rows);
    const n = rows.filter((x) => x.persisted).length;
    if (AUX) r.ok(n === rows.length, `보조 ${then}: 모든 회차에서 복원이 일어남`, `${n}/${rows.length}`);
    else if (n === 0) r.note(`${then}: 판정 서버(no-store)에서 persisted=false ${rows.length}/${rows.length}. 복원됐을 때의 화면 처리는 여기서 볼 수 없어 보조 실행으로 본다`, rows[0]?.['복원 안 된 까닭']);
    else r.note(`${then}: 복원된 회차 ${n}/${rows.length}`);
  });
  if (AUX) await knob('no-store');
  ext.close();
  ext.closeAllConnections?.();
  void BASE;
});
