// P7-QA-15 저장하지 않은 입력 안내(로그아웃, 404)
import { D, act, aware, go, grantsOf, pathOf, refocus, rev, role, scenario, setGrants, sleep, textOf, uiLogin, without, inputsOf, mkLead } from './lib.mjs';
import { S, TEXT, dialog, doAction, userButton } from './selectors.mjs';
const noRead = (g) => Object.fromEntries(Object.entries(g).filter(([k]) => !/^(opportunity|task|quotation|account|contact|lead|activity|report)[.]/.test(k)));
import { editOpp, saveDialog, waitFor } from './ui.mjs';

await scenario('P7-QA-15', '저장하지 않은 입력 안내(로그아웃, 404)', ['N'], async (r) => {
  const [M, A] = [await r.api('A-MGR'), await r.api('A-ADM1')];
  const T = await r.api('Q15-T1');
  const T1 = 'Q15-T1', own = (id, u) => act(M, id, 'transfer', { ownerUserId: D[u] });
  const qty = (p) => p.getByLabel('1행 수량');
  // 떠날 때 확인하는(LeaveGuard) 화면 — 코드(5ca817c)에서 뽑은 목록: LineEditor·RolesPage·CompanyPage. 모달 폼은 내비를 덮는다
  const roleId = D['role:Q15'].id;
  const SCREENS = {
    '견적 품목': { who: T1, open: (p) => go(p, `/quotes/${D['quote:15']}`), field: qty, edit: async (p, v) => qty(p).fill(String(v)), save: S.saveLines, server: async () => (await rev(M, D['quote:15'])).lines[0].quantity },
    '역할 권한': { who: 'A-ADM1', open: (p) => go(p, `/admin/roles?role=${roleId}`), field: (p) => p.locator(S.permSelect('lead.create')), edit: async (p, v) => p.locator(S.permSelect('lead.create')).selectOption(v % 2 ? '' : 'OWN'), save: S.savePerms, server: async () => grantsOf(await role(A, roleId))['lead.create'] ?? '' },
    '기업 설정': { who: 'A-ADM1', open: (p) => go(p, '/admin/company'), field: (p) => p.getByLabel('기업명'), edit: async (p, v) => p.getByLabel('기업명').fill(`QA7A 기업${v % 2 ? ' 고침' : ''}`), save: S.saveCompany, server: async () => (await A.get('/admin/company')).body.name },
  };
  const outs = (p, t) => p.sent.filter((x) => x.at >= t && x.p === '/auth/logout').length;
  const confirm = (p) => p.getByRole('dialog').filter({ hasText: TEXT.leave });
  const viaAvatar = async (p) => { await userButton(p).click(); await p.locator(S.menuLogout).click(); };
  const viaNav = (p) => p.locator(S.navLogout).click();
  await r.part('1', async () => {
    for (const [name, s] of Object.entries(SCREENS)) for (const [how, out] of [['내비', viaNav], ['아바타', viaAvatar]]) {
      const p = await r.page(s.who);
      await s.open(p);
      const before = await s.server();
      const n = name === '견적 품목' ? (Number(before) === 7 ? 8 : 7) : before === '' || String(before).endsWith('고침') ? 2 : 1;
      await s.edit(p, n);
      const typed = await s.field(p).inputValue();
      let t = Date.now();
      await out(p);
      await confirm(p).waitFor({ timeout: 4000 }).catch(() => {});
      r.eq([await confirm(p).count(), outs(p, t)], [1, 0], `${name}·${how}: 세션을 끝내기 전에 확인 창, 로그아웃 요청 0`);
      const me = await p.evaluate(async () => (await fetch('/api/v1/auth/me', { headers: { 'X-Background-Request': '1' } })).status);
      r.eq(me, 200, `${name}·${how}: 확인 창이 뜬 동안 /auth/me 200`);
      await r.shot(p, `leave-${how}`);
      if (!(await confirm(p).count())) { await p.context().close(); r.pages = []; continue; }
      await confirm(p).getByRole('button', { name: '계속 입력' }).click();
      r.eq([await s.field(p).inputValue(), outs(p, t)], [typed, 0], `${name}·${how}: 계속 입력 → 입력 그대로, 로그아웃 요청 없음`);
      t = Date.now();
      await p.locator(s.save).first().click();
      const wd = p.locator('[data-action="widen-confirm"]');
      await sleep(700);
      if (await wd.isVisible().catch(() => false)) await wd.click();
      await sleep(1200);
      r.ok(p.seen.some((x) => x.at >= t && ['PUT', 'PATCH'].includes(x.m) && x.s === 200) && String(await s.server()) !== String(before), `${name}·${how}: 저장 200`, p.seen.filter((x) => x.at >= t && x.m !== 'GET').map((x) => [x.m, x.s, x.code]));
      const saved = await s.server();
      await s.edit(p, name === '견적 품목' ? 9 : n + 1);
      t = Date.now();
      await out(p);
      await confirm(p).getByRole('button', { name: '나가기' }).click();
      await p.waitForURL(/\/login/).catch(() => {});
      r.eq([outs(p, t), pathOf(p).startsWith('/login'), await s.server()], [1, true, saved], `${name}·${how}: 나가기 → 로그아웃 1회, 로그인 화면, 고친 값은 서버에 없음`);
      await r.closePages();
    }
    const p = await r.page(T1); // 모달 폼은 메뉴를 덮는다 — 사실만 적는다
    await editOpp(p, D['opp:15o'], 'QA7A-15 덮는 창');
    r.note('영업기회 수정 창이 떠 있을 때 내비의 로그아웃을 누를 수 있나', await p.locator(S.navLogout).click({ timeout: 1500 }).then(() => '누를 수 있음', () => '창이 메뉴를 덮어 누를 수 없음'));
    await r.closePages();
  });
  await r.part('2', async () => {
    for (const [name, s] of Object.entries(SCREENS)) {
      const p = await r.page(s.who), t = Date.now();
      await s.open(p);
      await viaNav(p);
      await p.waitForURL(/\/login/, { timeout: 5000 }).catch(() => {});
      r.eq([await confirm(p).count(), outs(p, t), pathOf(p).startsWith('/login')], [0, 1, true], `${name}: 고친 것이 없으면 묻지 않고 로그아웃`);
      await r.closePages();
    }
  });
  // ---- 3·4·5·6: 그 사이 이관
  const FRESH = 16000; // 조회의 신선 시간 15초(api/query.ts) 안에는 창에 돌아와도 다시 읽지 않는다
  const OLD = { o: 'QA7A-15 기회o', q: 'QA7A-15 기회q', t: 'QA7A 15할일' }, NEW = {};
  /** 4단계의 고객사·담당자·Lead: 실행마다 새로 만든 것을 넘긴다(되돌리지 않는다) */
  const fresh = (k, page, label, make) => ({ k, only: '4,7', path: () => `${page}/${NEW[k]}`, prep: async () => { const x = await make(`QA7A-15 ${k}${Date.now().toString(36)}`); NEW[k] = x.id; OLD[k] = x.name ?? x.companyName; }, open: async (p) => { await go(p, `${page}/${NEW[k]}`); await doAction(p, 'update', '수정'); await dialog(p).getByLabel(label, { exact: true }).fill('QA7A-15 입력값'); }, away: () => own(`${page}/${NEW[k]}`, 'u:A-REP2'), back: async () => {}, save: (p) => saveDialog(p, { timeout: 4000 }), server: async () => { const b = (await M.get(`${page}/${NEW[k]}`)).body; return b.name ?? b.companyName; } });
  const CASES = {
    영업기회: { path: () => `/opportunities/${D['opp:15o']}`, k: 'o', open: async (p, dirty) => { await go(p, `/opportunities/${D['opp:15o']}`); await p.locator(S.update).first().click(); if (dirty) await dialog(p).getByLabel('기회명').fill('QA7A-15 입력값'); }, away: () => own(`/opportunities/${D['opp:15o']}`, 'u:A-REP2'), back: () => own(`/opportunities/${D['opp:15o']}`, `u:${T1}`), save: (p) => saveDialog(p, { timeout: 4000 }), server: async () => (await M.get(`/opportunities/${D['opp:15o']}`)).body.name },
    Task: { path: () => `/tasks/${D['task:15']}`, k: 't', open: async (p, dirty) => { await go(p, `/tasks?task=${D['task:15']}`); await doAction(p, 'update', '수정'); if (dirty) await dialog(p).getByLabel('제목').fill('QA7A-15 입력값'); }, away: () => act(M, `/tasks/${D['task:15']}`, 'reassign', { ownerUserId: D['u:A-REP2'] }), back: () => act(M, `/tasks/${D['task:15']}`, 'reassign', { ownerUserId: D[`u:${T1}`] }), save: (p) => saveDialog(p, { timeout: 4000 }), server: async () => (await M.get(`/tasks/${D['task:15']}`)).body.title },
    견적: { path: () => `/quotations/${D['quote:15']}`, k: 'q', open: async (p, dirty) => { await go(p, `/quotes/${D['quote:15']}`); if (dirty) await qty(p).fill('55'); }, away: () => own(`/opportunities/${D['opp:15q']}`, 'u:A-REP2'), back: () => own(`/opportunities/${D['opp:15q']}`, `u:${T1}`), save: (p) => p.locator(S.saveLines).first().click({ timeout: 4000 }), server: async () => (await rev(M, D['quote:15'])).lines[0].quantity },
    고객사: fresh('a', '/accounts', '표시명', (n) => M.must('POST', '/accounts', { name: n, ownerUserId: D[`u:${T1}`] })),
    담당자: fresh('c', '/contacts', '이름', (n) => M.must('POST', '/contacts', { accountId: D['acc:15'].id, name: n, ownerUserId: D[`u:${T1}`] })),
    Lead: fresh('l', '/leads', '회사', (n) => mkLead(M, n, { ownerUserId: D[`u:${T1}`] })),
  };
  /** 저장이 거절된 뒤 상세를 다시 읽었는가. 다시 읽은 응답과 걸린 시간 */
  const reread = async (p, c, t) => {
    const w = await waitFor(() => p.seen.find((x) => x.at >= t && ['PATCH', 'PUT', 'POST'].includes(x.m) && x.s >= 400), 6000);
    const d = w && (await waitFor(() => p.seen.find((x) => x.m === 'GET' && x.at - (x.ms ?? 0) >= w.at - 20 && (x.p.split('?')[0] === c.path() || x.p.split('?')[0].startsWith(`${c.path()}/revisions`))), 6000));
    return { 저장: w ? [w.s, w.code] : null, 상세: d?.s ?? null, 'ms(거절→상세 요청)': d ? d.at - (d.ms ?? 0) - w.at : null };
  };
  /** ② 상세가 요약 보기로 줄었으면 창과 입력이 내려가고 줄이 계속 보인다(PM 결정 2026-12-28). 옛 값의 DOM 전체 찾기는 q15t */
  const reduced = async (p, c, label) => {
    await p.getByText(TEXT.lost).first().waitFor({ timeout: 5000 }).catch(() => {});
    const v = await inputsOf(p), s = await stays(p);
    r.ok(!(await p.getByRole('dialog').count()) && !v.includes('QA7A-15 입력값') && (await textOf(p)).includes('요약 보기'), `${label}: 상세가 요약 보기, 창과 입력이 내려감`);
    r.ok(s.안보인횟수 === 0, `${label}: 상세가 요약 보기, 7초 동안 미저장 줄이 계속 보임`, s);
  };
  /** ③ 상세가 전체 보기 그대로면 창과 입력이 남고 창 안에 오류(PM 결정 2026-12-28) */
  const kept = async (p, c, label) => {
    await sleep(1500);
    const g = dialog(p), n = await p.getByRole('dialog').count(), text = n ? await g.innerText() : '', v = await inputsOf(p);
    r.ok(n > 0 && v.includes('QA7A-15 입력값'), `${label}: 상세 200, 창과 입력이 남음`, { 창: n });
    r.ok(/찾을 수 없습니다|권한이 없습니다/.test(text), `${label}: 상세 200, 창 안에 오류`, text.slice(0, 200));
    r.ok(!(await textOf(p)).includes(TEXT.lost), `${label}: 상세 200, 저장되지 않았다는 줄은 없음(입력이 남아 있다)`);
  };
  /** 안내가 나온 뒤 그 주소에 머무는 동안 줄이 계속 보이는가 */
  const stays = async (p, ms = 7000) => { const t = Date.now(), miss = []; let n = 0; while (Date.now() - t < ms) { n += 1; if (!(await p.getByText(TEXT.lost).count())) miss.push(Date.now() - t); await sleep(100); } return { 본횟수: n, 안보인횟수: miss.length, 처음안보인ms: miss[0] ?? null, 주소: pathOf(p) }; };
  const gone = async (p, c, label, text, dirty) => {
    await p.getByText(text).first().waitFor({ timeout: 8000 }).catch(() => {});
    if (dirty) await p.getByText(TEXT.lost).first().waitFor({ timeout: 8000 }).catch(() => {}); // 404를 받은 뒤 화면이 내려갈 시간을 준다
    else await sleep(2000);
    const t = await textOf(p), v = await inputsOf(p);
    r.note(`${label}: 화면 상태`, { 창: await dialog(p).count(), '창 안 문구': (await dialog(p).count()) ? (await dialog(p).first().innerText()).slice(0, 160) : null, 입력값: v.filter((x) => x.includes('QA7A-15') || x === '55') });
    const flat = t.replace(/\s+/g, ' '); // 안내가 두 줄로 나뉘어 그려진다
    r.ok(flat.includes(text), `${label}: 없음(권한 없음) 안내`, flat.match(/.{0,20}(찾을 수 없습니다|권한이 없습니다).{0,60}/)?.[0] ?? flat.slice(0, 160));
    r.eq(t.includes(TEXT.lost), dirty, `${label}: \`${TEXT.lost}\` ${dirty ? '있음' : '없음(바꾼 것이 없다)'}`);
    r.ok(!v.some((x) => x.includes('QA7A-15 입력값') || x === '55') && !t.includes('QA7A-15 입력값') && !(await p.getByRole('heading', { name: OLD[c.k] }).count()), `${label}: 옛 내용·입력값이 보이지 않음`);
  };
  for (const [step, how, dirty] of [['3', '창 복귀', true], ['4', '바로 저장', true], ['5', '창 복귀', false]]) await r.part(step, async () => {
    for (const [name, c] of Object.entries(CASES)) {
      if (c.only && !c.only.split(',').includes(step)) continue;
      await c.prep?.();
      const s0 = await c.server(), p = await r.page(T1);
      await c.open(p, dirty);
      const x = await c.away(), t = Date.now();
      if (x.status !== 200) throw new Error(`이관 ${x.status} ${x.code}`);
      try {
        if (how === '창 복귀') { await sleep(FRESH); await refocus(p); await sleep(1500); if (!(await textOf(p)).includes('찾을 수 없습니다')) await refocus(p); } else {
          await c.save(p);
          const d = await reread(p, c, t), got = await T.get(c.path()), real = got.status;
          r.eq(d.저장?.[0] ?? null, 404, `4 ${name}: 저장이 404`);
          r.ok(d.상세 !== null, `4 ${name}: 저장 404 뒤 상세를 바로 다시 읽음`, { ...d, '담당자의 상세(API)': real });
          if (real === 200) { await (got.body.accessLevel === 'SUMMARY' ? reduced : kept)(p, c, `4 ${name}`); await r.shot(p, `4-${c.k}`); r.eq(await c.server(), s0, `4 ${name}: 서버의 값 그대로`); continue; }
        }
        await gone(p, c, `${step} ${name}(${how})`, TEXT.gone, dirty);
        if (step === '4') r.note(`4 ${name}: 7초 동안 줄이 보였나`, await stays(p));
        await r.shot(p, `${step}-${c.k}`);
        r.eq(await c.server(), s0, `${step} ${name}: 서버의 값 그대로`);
        if (step === '3') { // 6: 다른 화면에 갔다가 돌아오면 줄이 남지 않는다
          const u = pathOf(p);
          await p.locator('nav').getByRole('link', { name: 'Lead', exact: true }).first().click({ timeout: 5000 }).catch(() => go(p, '/leads'));
          await sleep(800);
          await p.goBack();
          await sleep(1200);
          r.ok(!(await textOf(p)).includes(TEXT.lost), `6 ${name}: 다녀온 뒤 그 줄이 남지 않음`, [u, pathOf(p)]);
        }
      } finally { await c.back(); await r.closePages(); }
    }
  });
  await r.part('7', async () => {
    const full = grantsOf(await role(A, roleId));
    const list = [];
    for (const [name, c] of Object.entries(CASES)) { await c.prep?.(); const p = await r.page(T1); await c.open(p, true); list.push([name, c, p]); }
    try {
      await sleep(FRESH);
      await setGrants(A, roleId, noRead(full)); // 영업기회·Task·견적·고객사·담당자·Lead의 권한을 모두 뺀다
      await Promise.all(list.map(async ([name, c, p]) => {
        const t7 = Date.now();
        await refocus(p);
        if ('ac'.includes(c.k)) { // account.read·contact.read는 뺄 수 없는 고정 권한이라 상세가 계속 200이다. 읽기 권한이 하나라도 빠졌으므로 입력이 내려가고 줄이 계속 보여야 한다(규칙 ③은 쓰기만 빠졌을 때)
          await sleep(3000);
          const left = (await inputsOf(p)).includes('QA7A-15 입력값'), s = await stays(p), k = await aware(p, t7, c.k === 'c' ? 'contacts' : 'accounts');
          if (left && !k['권한 변경을 앎'] && k['상세 200']) { r.ok(!k['빠진 권한의 값(활동 건수)'], `7 ${name}: 화면이 권한 변경을 모르고 입력이 남음 - 남은 값은 지금도 읽을 수 있는 것뿐`, k); r.note(`7 ${name}: 입력이 남음(관찰, PM 결정)`, { ...s, ...k }); }
          else r.ok(!left && s.안보인횟수 === 0, `7 ${name}: 이 대상의 조회 권한은 고정이지만 다른 읽기 권한이 함께 빠짐 - 입력이 내려가고 줄이 7초 동안 계속 보임(PM 결정 2026-12-28)`, { 입력이남음: left, ...s });
          await r.shot(p, `7-${c.k}`);
          return;
        }
        await gone(p, c, `7 ${name}: 조회 권한이 빠짐(403)`, '권한이 없습니다', true);
        const s = await stays(p);
        r.ok(s.안보인횟수 === 0, `7 ${name}: 그 주소에 머무는 7초 동안 줄이 계속 보임`, s);
        await r.shot(p, `7-${c.k}`);
      }));
    } finally { await setGrants(A, roleId, full); }
  });
  void uiLogin;
});
