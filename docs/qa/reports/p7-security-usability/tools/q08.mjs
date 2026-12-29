// P7-QA-08 사용자 등록의 이메일 존재 노출. 설정 L 또는 N(거절 한도 10/시간은 둘 다 기본값). 거절 횟수는 api 프로세스 메모리에 있어
// 시작 전과 4단계 전에 api를 다시 띄운다(up.sh mode).
import { D, cred, diff, env, go, lit, mode, races, scenario, sleep, sql, wsl } from './lib.mjs';
import { TEXT, dialog } from './selectors.mjs';

const uniq = () => `q08-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}@example.invalid`;
await scenario('P7-QA-08', '사용자 등록의 이메일 존재 노출', ['L', 'N'], async (r) => {
  const restart = () => r.note('api 다시 띄움(거절 횟수 0)', wsl('up.sh', ['mode', mode()]).split('\n').pop());
  restart();
  const [A, A2, B] = [await r.api('A-ADM1'), await r.api('A-ADM2'), await r.api('B-ADM')];
  const reg = (c, email) => c.post('/admin/users', { email, displayName: 'QA7A 08등록', password: env.QA_FIRST_PASSWORD, roles: ['SALES_REP'] });
  const counts = () => sql('SELECT (SELECT count(*) FROM app_user), (SELECT count(*) FROM company_membership), (SELECT count(*) FROM audit_log)')[0];
  const ev = (since) => sql(`SELECT event_type, actor_user_id, company_id, left(email_hmac, 8), email_masked, row_to_json(s)::text FROM (SELECT * FROM security_event WHERE event_type = 'USER_CREATE_REJECTED' AND occurred_at >= ${lit(since)}) s`);
  const start = new Date(Date.now() - 500).toISOString();
  const rej = [];
  await r.part('1·2', async () => {
    const list = [['A 활성', cred('A-REP2').email], ['A 비활성', cred('A-OFF').email], ['B 사용자', cred('B-REP').email], ['대문자', cred('B-REP').email.toUpperCase()]];
    const sys = sql('SELECT u.email FROM app_user u WHERE u.email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM company_membership m WHERE m.user_id = u.id)')[0]?.[0];
    if (sys) list.push(['시스템 사용자', sys]);
    else r.note('이메일이 있는 시스템 사용자 없음');
    const c0 = counts();
    for (const [k, e] of list) rej.push([k, e, await reg(A, e)]);
    r.eq([rej[0][2].status, rej[0][2].code], [409, 'EMAIL_ALREADY_REGISTERED'], '409 EMAIL_ALREADY_REGISTERED');
    r.ok(rej[0][2].text.includes(TEXT.email) && !rej.some((x) => x[2].text.includes('이미 등록된')), '중립 문구', rej[0][2].body.errors ?? rej[0][2].body.detail);
    r.eq(rej.slice(1).map(([k, , x]) => [k, diff(rej[0][2], x)]).filter(([, d]) => d.length), [], '모든 경우의 응답이 같음(§2.4-6)');
    const c1 = counts();
    r.eq(c1, c0, '새 사용자·구성원·감사 행 0');
    const e = ev(start);
    r.eq(e.length, rej.filter((x) => x[2].status === 409).length, '거절(409)마다 USER_CREATE_REJECTED 1건');
    r.ok(e.every((x) => x[1] === D['u:A-ADM1'] && x[2] && x[3] && x[4]) && !e.some((x) => x.at(-1).toLowerCase().includes('@example.invalid') && list.some(([, m]) => x.at(-1).toLowerCase().includes(m.trim().toLowerCase()))), '행위자·기업·HMAC·가린 이메일이 있고 원문 없음', e.map((x) => x.slice(3, 5)));
  });
  const uiReg = async (p, email, how = 'fill') => {
    await go(p, '/admin/users');
    await p.locator('[data-action="new-user"]').click();
    const g = dialog(p), box = g.getByLabel('이메일');
    if (how === '키 입력') { await box.click(); await p.keyboard.type(email); } else await box.fill(email);
    await g.getByLabel('표시명').fill('QA7A 08화면');
    await g.getByLabel('초기 비밀번호').fill(env.QA_FIRST_PASSWORD);
    await g.locator('[data-role="SALES_REP"] input').check();
    await g.getByRole('button', { name: '등록', exact: true }).click();
    await sleep(1500);
    return g.innerText();
  };
  await r.part('1(공백)', async () => { // PM 결정(2026-12-28): API는 있는 이메일이든 없는 이메일이든 같은 422, 화면은 잘라 보내 409
    const t0 = new Date(Date.now() - 500).toISOString(), c0 = counts(), used = cred('B-REP').email, rows = [];
    for (const [k, f] of [['앞', (e) => `  ${e}`], ['뒤', (e) => `${e} `], ['앞뒤', (e) => `  ${e} `], ['앞뒤, 대문자', (e) => `  ${e.toUpperCase()} `]]) rows.push([k, await reg(A, f(used)), await reg(A, f(uniq()))]);
    r.eq(rows.map(([k, x, y]) => [k, x.status, y.status]), rows.map(([k]) => [k, 422, 422]), 'API, 공백 붙임: 있는 이메일과 없는 이메일 모두 422');
    r.eq(rows.map(([k, x, y]) => [k, diff(x, y)]).filter(([, d]) => d.length), [], 'API, 공백 붙임: 있는 이메일과 없는 이메일의 응답 코드·본문이 같음(§2.4-6)');
    r.ok(!rows.some(([, x, y]) => [x.text, y.text].some((t) => t.toLowerCase().includes('@example.invalid'))), '422 본문에 보낸 이메일이 되돌아오지 않음', rows[0][1].body?.errors);
    r.eq([counts(), ev(t0).length], [c0, 0], '422: 새 행 0, 거절 이벤트 0');
    const p = await r.page('A-ADM1'), t1 = new Date(Date.now() - 100).toISOString(), t = Date.now();
    const text = await uiReg(p, `  ${cred('A-REP2').email} `, '키 입력');
    const w = p.seen.filter((x) => x.at >= t && x.m === 'POST' && x.p === '/admin/users'), sent = p.sent.filter((x) => x.at >= t && x.m === 'POST' && x.p === '/admin/users').map((x) => x.q.postDataJSON().email);
    r.eq(w.map((x) => [x.s, x.code]), [[409, 'EMAIL_ALREADY_REGISTERED']], '화면, 공백 붙임: 요청 1번, 409');
    r.eq(sent.map((e) => e === cred('A-REP2').email), [true], '화면이 공백을 잘라 보냄');
    r.ok(text.includes(TEXT.email), '화면: 이메일 칸 아래 거절 문구', text.slice(0, 300));
    r.eq([counts(), ev(t1).length], [c0, 1], '화면: 새 행 0, 거절 이벤트 1건');
    await r.shot(p, 'email-spaces');
    await r.closePages();
  });
  await r.part('3', async () => {
    restart(); // 앞 단계의 거절 횟수를 0으로
    const p = await r.page('A-ADM1');
    const u = await uiReg(p, cred('A-REP2').email);
    r.ok(u.includes(TEXT.email), '화면: 이메일 칸 아래 같은 문구', u.slice(0, 300));
    await r.shot(p, 'email-rejected');
    let n = 1; // 다시 띄운 뒤 위의 화면 거절 1건
    const good = [];
    while (n < 10) { if (good.length < 2) good.push((await reg(A, uniq())).status); const x = await reg(A, cred('B-REP').email); n += 1; if (x.status !== 409) { r.ok(false, `${n}번째 거절이 409가 아님`, [x.status, x.code]); break; } }
    r.eq(good, [201, 201], '중간의 정상 등록 2건은 201이고 세지 않음');
    r.eq(n, 10, '10번째 거절까지 409');
    const c0 = counts(), [x, y] = [await reg(A, cred('B-REP').email), await reg(A, uniq())];
    r.eq([x.status, x.code, y.status, y.code], [429, 'RATE_LIMITED', 429, 'RATE_LIMITED'], '한도 뒤: 있는 이메일·없는 이메일 모두 429');
    r.eq(diff(x, y), [], '한도 뒤 두 응답이 같음');
    r.eq(counts(), c0, '429로 만든 행 0');
    r.eq((await reg(A2, uniq())).status, 201, 'A-ADM2의 정상 등록은 영향 없음');
    const v = await uiReg(p, uniq());
    r.ok(v.includes(TEXT.later), '화면: 잠시 후 다시 시도해 주세요.', v.slice(0, 300));
    await r.shot(p, 'rate-limited');
  });
  await r.part('4', async () => {
    restart();
    await races(r, 10, '같은 새 이메일을 두 기업이 동시에 등록', async (i) => {
      if (i === 9) restart(); // 진 횟수가 한도에 가까워지면 0으로
      const e = uniq(), since = new Date(Date.now() - 300).toISOString();
      return { run: [() => reg(A2, e), () => reg(B, e)], check: (res) => { const l = res.find((x) => x.status !== 201), k = ev(since).length; const ok = res.filter((x) => x.status === 201).length === 1 && l?.status === 409 && l.code === 'EMAIL_ALREADY_REGISTERED' && (!rej[0] || diff(l, rej[0][2]).length === 0) && k === 1; return ok || { 이벤트: k, 진쪽: l && [l.status, l.code] }; } };
    });
  });
});
