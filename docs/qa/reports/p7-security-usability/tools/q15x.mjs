// P7-QA-15 보강(Frontend 요청·PM 결정 2026-12-28): 남아 있는 창의 입력, 화면이 계속 보일 때의 한 줄 안내, 저장이 성공했는데 "저장되지 않았습니다"가 나오는가
// 창이 남는 경우의 기준(PM 결정 2026-12-28): 저장을 눌렀을 때 404나 403이 창 안에 보이고 입력이 남으면 PASS. 저장 전에 알리지 않는 것은 결함이 아니다.
import { D, go, grantsOf, mkNote, pathOf, refocus, role, scenario, setGrants, sleep, textOf, without } from './lib.mjs';
import { S, TEXT, dialog, doAction } from './selectors.mjs';
import { editOpp, waitFor } from './ui.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'x'].filter(Boolean).join('-');

await scenario('P7-QA-15', '보강: 남는 창의 입력, 한 줄 안내, 거짓 안내', ['N'], async (r) => {
  const [M, A, A2] = [await r.api('A-MGR'), await r.api('A-ADM1'), await r.api('A-ADM2')];
  const T1 = 'Q15-T1', roleId = D['role:Q15'].id, full = D['full:Q15'] ?? (D['full:Q15'] = grantsOf(await role(A, roleId)));
  const ERR = /찾을 수 없습니다|권한이 없습니다|볼 권한이 없습니다/;
  /** g에서 pre로 시작하는 권한의 범위를 바꾼다 */
  const scope = (g, pre, s) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, pre.some((x) => k.startsWith(x)) ? s : v]));
  const notice = async (p) => ({ 줄: await p.getByText(TEXT.lost).count(), 셸: await p.locator(S.inputLost).count() });
  /** 저장을 누른 뒤: 응답, 창 안의 오류, 입력 */
  const pressed = async (p, field, value, method, want, label) => {
    const t = Date.now(), n0 = await p.getByRole('dialog').count();
    await dialog(p).locator('button[type="submit"]').first().click({ timeout: 5000 });
    const w = await waitFor(() => p.seen.find((x) => x.at >= t && x.m === method), 10000);
    await sleep(3500);
    const open = await p.getByRole('dialog').count(), inside = open ? await dialog(p).innerText() : '';
    const kept = open ? await field().inputValue({ timeout: 1500 }).catch(() => null) : null;
    const o = { 응답: [w?.m, w?.s, w?.code], '창(전→후)': [n0, open], '창 안의 오류': inside.split('\n').find((l) => ERR.test(l)) ?? null, '창 밖의 오류': (await textOf(p)).replace(inside, '').split('\n').filter((l) => ERR.test(l)).slice(0, 3), 입력: kept === value ? '그대로' : kept, 안내: await notice(p) };
    r.ok(want.includes(w?.s), `${label}: 저장 응답이 ${want.join('·')}`, o.응답);
    r.ok(open > 0 && !!o['창 안의 오류'] && kept === value, `${label}: 오류가 창 안에 보이고 입력이 남음(PM 결정 2026-12-28)`, o);
    r.ok(!(kept === value && o.안내.줄 > 0), `${label}: 입력이 남았는데 저장되지 않았다고 알리지 않음`, o.안내);
    await r.shot(p, label.replace(/[^\w가-힣]+/g, '-'));
    return o;
  };
  /** 응답 흉내: 실제 서버로 만들 수 없는 404 */
  const fake404 = (p, re, method) => p.route(re, (x) => (x.request().method() === method ? x.fulfill({ status: 404, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'Not Found', status: 404, code: 'NOT_FOUND', detail: '대상을 찾을 수 없습니다.', traceId: '0'.repeat(32) }) }) : x.fallback()));
  const back = () => setGrants(A, roleId, full);
  await back();

  await r.part('활동 수정', async () => {
    const wide = scope(full, ['activity.', 'lead.read', 'opportunity.read', 'report.'], 'COMPANY'), v = 'QA7A-15 활동 고친 내용';
    for (const [label, who, g] of [['활동 수정 404', M, full], ['활동 수정 403', null, without(full, 'activity.update')]]) {
      try {
        await setGrants(A, roleId, wide);
        const c = who ?? (await r.api(T1));
        const a = await mkNote(c, `QA7A-15 활동 ${Date.now().toString(36)}`, { opportunityId: D['opp:15o'] });
        const p = await r.page(T1);
        await go(p, '/activities');
        await p.locator(`[data-activity-open="${a.id}"]`).first().click();
        await p.locator('[data-action="edit-activity"]').click();
        const f = () => dialog(p).getByLabel('내용', { exact: false }).first();
        await f().fill(v);
        await setGrants(A, roleId, g);
        await refocus(p);
        await sleep(1500);
        r.note(`${label}: 저장 전에 미리 알리는가(판정하지 않음)`, { 창: await p.getByRole('dialog').count(), 오류: ERR.test(await textOf(p)), 안내: await notice(p) });
        await pressed(p, f, v, 'PATCH', [404, 403], label);
      } finally { await back(); await r.closePages(); }
    }
  });
  await r.part('코드 편집', async () => {
    const set = (await A.get('/admin/code-sets')).body.items.find((x) => /LEAD_SOURCE|INDUSTRY|SOURCE/.test(x.code ?? x.key ?? '')) ?? (await A.get('/admin/code-sets')).body.items[0];
    const code = `QA7_${Date.now().toString(36).toUpperCase()}`, val = await A.must('POST', `/admin/code-sets/${set.id}/values`, { code, label: 'QA7A 15코드', sortOrder: 900 });
    const p = await r.page('A-ADM1');
    await go(p, `/admin/codes?set=${encodeURIComponent(set.code)}`);
    if (!(await p.getByRole('button', { name: '코드 편집: QA7A 15코드' }).count())) await p.getByText(set.name, { exact: false }).first().click();
    await p.getByRole('button', { name: '코드 편집: QA7A 15코드' }).first().click();
    const f = () => dialog(p).getByLabel('이름', { exact: false }).or(dialog(p).getByLabel('표시', { exact: false })).first();
    const v = 'QA7A 15코드 고침';
    await f().fill(v);
    const cur = (await A2.get(`/admin/code-sets/${set.id}/values/${val.id}`)).body;
    const del = await A2.req('DELETE', `/admin/code-sets/${set.id}/values/${val.id}`, undefined, cur.version);
    r.ok(del.status < 300, '준비: 다른 관리자가 그 코드를 삭제', [del.status, del.code]);
    await pressed(p, f, v, 'PATCH', [404], '코드 편집 404');
    await r.closePages();
  });
  await r.part('역할 복사', async () => {
    const src = await A.must('POST', '/admin/roles', { name: `QA7A 15원본 ${Date.now().toString(36)}`, sourceRoleId: roleId });
    const v = `QA7A 15복사 ${Date.now().toString(36)}`, f = (p) => () => dialog(p).getByLabel('새 역할 이름', { exact: false });
    const p = await r.page('A-ADM1');
    await go(p, `/admin/roles?role=${src.id}`);
    await doAction(p, 'copy', /이 역할 복사/);
    await f(p)().fill(v);
    const off = await A2.post(`/admin/roles/${src.id}/actions/deactivate`, undefined, (await A2.get(`/admin/roles/${src.id}`)).body.version);
    const t = Date.now();
    await fake404(p, '**/api/v1/admin/roles', 'POST');
    r.note('역할은 지울 수 없어(API에 삭제 없음) 404는 응답 흉내로 만든다. 원본을 비활성화해 둔 상태', [off.status, off.code]);
    await pressed(p, f(p), v, 'POST', [404], '역할 복사 404(응답 흉내)');
    await p.unroute('**/api/v1/admin/roles');
    await dialog(p).locator('button[type="submit"]').first().click();
    const w = await waitFor(() => p.seen.filter((x) => x.at >= t && x.m === 'POST').at(1), 8000);
    await sleep(1500);
    r.note('비활성 원본을 실제로 복사하면(관찰)', { 응답: [w?.s, w?.code], 창: await p.getByRole('dialog').count(), 화면: (await textOf(p)).split('\n').filter((l) => /역할을 만들|비활성|없습니다/.test(l)).slice(0, 4) });
    await r.shot(p, 'copy-real');
    await r.closePages();
  });
  await r.part('등록 창', async () => {
    const W = [['Lead 등록', '/leads', 'new-lead', 'lead.create', { 회사: 'QA7A-15 등록회사' }], ['고객사 등록', '/accounts', 'new-account', 'account.create', { 표시명: 'QA7A-15 등록고객' }], ['Task 등록', '/tasks', 'new-task', 'task.create', { 제목: 'QA7A-15 등록할일' }]];
    for (const [name, path, action, perm, vals] of W) for (const kind of ['403', '404(응답 흉내)']) {
      try {
        const p = await r.page(T1);
        await go(p, path);
        await p.locator(`[data-action="${action}"]`).first().click();
        const [[label, v]] = Object.entries(vals), f = () => dialog(p).getByLabel(label, { exact: false }).first();
        await f().fill(v);
        const more = dialog(p).getByLabel('담당자 이름', { exact: false });
        if (await more.count()) await more.first().fill('송하준');
        for (const s of await dialog(p).locator('input[type="date"]').all()) if (!(await s.inputValue())) await s.fill('2027-01-04');
        if (kind === '403') await setGrants(A, roleId, without(full, perm)); else await fake404(p, `**/api/v1${path}`, 'POST');
        if (await dialog(p).locator('button[type="submit"]').first().isDisabled()) { r.note(`${name} ${kind}: 저장 단추가 꺼져 있음`, (await dialog(p).innerText()).slice(-300)); await r.shot(p, `${action}-disabled`); }
        await pressed(p, f, v, 'POST', [Number(kind.slice(0, 3))], `${name} ${kind}`);
      } catch (e) { r.blocked(`${name} ${kind}`, e.message.split('\n')[0]); } finally { await back(); await r.closePages(); }
    }
    r.unverified('영업기회 등록 창의 403·404', '고객사 고르기가 필요한 창이라 이 스크립트로 열지 않았다. 등록 창의 404는 실제 서버로 만들 수 없어 위의 세 창도 응답 흉내다');
  });
  const wideOpp = scope(full, ['opportunity.', 'report.'], 'COMPANY'), narrowOpp = without(full, 'opportunity.update');
  /** 조회 범위가 회사 전체 → 본인으로 줄고 저장이 403: 본인 것이라 화면은 계속 보인다 */
  const dropped = async () => {
    await setGrants(A, roleId, wideOpp);
    const p = await r.page(T1);
    await editOpp(p, D['opp:15o'], 'QA7A-15 사라질 입력');
    await setGrants(A, roleId, narrowOpp);
    await p.route('**/api/v1/opportunities/**', async (x) => { await sleep(700); await x.continue().catch(() => {}); });
    const t = Date.now();
    await dialog(p).locator('button[type="submit"]').first().click();
    await waitFor(() => p.seen.find((x) => x.at >= t && x.m === 'PATCH'), 8000);
    await sleep(5000);
    return p;
  };
  await r.part('한 줄 안내', async () => {
    for (const how of ['닫기 단추', '다른 화면으로 이동', '다시 입력 시작']) {
      try {
        const p = await dropped(), box = await p.locator(S.inputLost).boundingBox().catch(() => null), t = await textOf(p);
        const o = { 창: await p.getByRole('dialog').count(), 안내: await notice(p), 자리: box && { 가운데차이: Math.round(box.x + box.width / 2 - 720), 아래여백: Math.round(950 - box.y - box.height), 높이: Math.round(box.height) }, 화면: pathOf(p), '저장 응답': p.seen.filter((x) => x.m === 'PATCH').map((x) => [x.s, x.code]) };
        r.ok(o.창 === 0 && o.안내.줄 === 1 && o.안내.셸 === 1 && t.includes('QA7A-15 기회o'), `${how}: 창이 닫히고 화면은 계속 보이며 안내 한 줄`, o);
        r.ok(box && Math.abs(o.자리.가운데차이) <= 2 && o.자리.아래여백 < 120 && o.자리.높이 < 60, `${how}: 아래 가운데 한 줄`, o.자리);
        r.ok(!t.includes('QA7A-15 사라질 입력'), `${how}: 입력값을 다시 보여 주지 않음`);
        await r.shot(p, `notice-${how}`);
        if (how === '닫기 단추') await p.getByRole('button', { name: '안내 닫기' }).click();
        else if (how === '다른 화면으로 이동') await p.locator('nav').getByRole('link', { name: 'Lead', exact: true }).first().click();
        else {
          await p.unroute('**/api/v1/opportunities/**');
          await p.locator('nav').first().hover();
          await p.locator('[role="tab"]', { hasText: '활동' }).first().click();
          await p.locator('[data-action="create-activity"]').first().click();
          await dialog(p).locator('textarea').first().fill('다시 적기');
        }
        await sleep(800);
        r.eq((await notice(p)).줄, 0, `${how}: 안내가 사라짐`);
        await r.shot(p, `notice-gone-${how}`);
      } finally { await back(); await r.closePages(); }
    }
  });
  await r.part('거짓 안내', async () => {
    // 저장이 성공했는데 "입력하던 내용은 저장되지 않았습니다."가 보이는가. 조회 범위가 줄어 다시 읽는 틈에 저장이 성공하게 한다:
    // 회사 → 본인 범위 + Task 조회 제거 → 창 복귀 때 Task 목록이 403 → 권한 재조회 → 비우고 다시 읽기. 그 앞뒤로 저장을 누른다
    const g = without(full, 'task'), rows = [];
    for (const [cond, gap, slow] of [...[0, 60, 120, 200, 300, 450].map((x) => ['지연 없음', x, 0]), ...[0, 100, 300].map((x) => ['저장 응답 1.2초', x, 1200]), ...[100, 300].map((x) => ['조회 응답 0.7초', x, -700])]) {
      try {
        await setGrants(A, roleId, wideOpp);
        const p = await r.page(T1), name = `QA7A-15 기회o ${Date.now().toString(36)}`;
        await editOpp(p, D['opp:15o'], name);
        await setGrants(A, roleId, g);
        if (slow) await p.route('**/api/v1/opportunities/**', async (x) => { const w = x.request().method() === 'PATCH'; if (slow > 0 ? w : !w) { const y = await x.fetch().catch(() => null); await sleep(Math.abs(slow)); return y ? x.fulfill({ response: y }).catch(() => {}) : undefined; } return x.fallback(); });
        const t = Date.now(), seenNotice = [];
        await refocus(p);
        await sleep(gap);
        const clicked = await dialog(p).locator('button[type="submit"]').first().click({ timeout: 1500 }).then(() => true, () => false);
        for (let i = 0; i < 40; i++) { const n = await notice(p); if (n.줄) seenNotice.push(Date.now() - t); await sleep(100); }
        const saved = (await M.get(`/opportunities/${D['opp:15o']}`)).body.name === name;
        const row = { 조건: cond, '복귀→저장 ms': gap, 누름: clicked, 저장: p.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => x.s), '서버에 저장됨': saved, '권한 재조회': p.sent.some((x) => x.at >= t && x.p === '/auth/me'), '403': p.seen.filter((x) => x.at >= t && x.s === 403).length, '안내가 보인 ms(처음~끝)': seenNotice.length ? [seenNotice[0], seenNotice.at(-1)] : null };
        row.거짓 = saved && !!seenNotice.length;
        rows.push(row);
        if (row.거짓) await r.shot(p, `false-notice-${rows.length}`);
      } finally { await back(); const o = (await M.get(`/opportunities/${D['opp:15o']}`)).body; if (o.name !== 'QA7A-15 기회o') await M.patch(`/opportunities/${o.id}`, { name: 'QA7A-15 기회o' }, o.version); await r.closePages(); }
    }
    r.file('false-notice.json', rows);
    const by = (f) => `${rows.filter((x) => f(x) && x.거짓).length}/${rows.filter((x) => f(x) && x['서버에 저장됨']).length}`;
    r.ok(rows.every((x) => !x.거짓), '저장이 성공했으면 저장되지 않았다고 알리지 않음', { '거짓/저장 성공': by(() => true), '지연 없음': by((x) => x.조건 === '지연 없음'), 시도: rows.length, 예: rows.filter((x) => x.거짓).slice(0, 3) });
  });
});
