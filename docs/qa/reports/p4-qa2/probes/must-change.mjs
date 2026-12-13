// MVP 추가 ② 첫 로그인 비밀번호 변경 강제(P4-C) 실서버 API 검수. 기대값: api-conventions v1.0.23 §3.3·§6.1·§8·§9, rules v1.0.23 §7.
// 단계: node must-change.mjs phase1  (생성 경로·차단·우회·422·변경) → CLI 재설정 → node must-change.mjs phase2 (CLI 경로)
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { client, secrets, check, summary, note, rnd, API } from './lib.mjs';

const s = secrets();
const phase = process.argv[2];
const STATE = process.env.QA2_STATE;
const n = rnd();
const login = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status} ${r.body?.code}`); return Object.assign(c, { me: r.body }); };
const PCR = (r) => r.status === 403 && r.body?.code === 'PASSWORD_CHANGE_REQUIRED' && r.body?.nextAction == null;
// raw 요청(경로 정규화 없이 그대로 보낸다) — 우회 시도용
const raw = (c, method, rawPath, body) => new Promise((resolve) => {
  const u = new URL(API);
  const headers = { Origin: API, Cookie: c.getCookie(), Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  const req = http.request({ host: u.hostname, port: u.port, method, path: rawPath, headers }, (res) => {
    let d = ''; res.on('data', (x) => (d += x)); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch { j = d.slice(0, 120); } resolve({ status: res.statusCode, body: j }); });
  });
  req.on('error', (e) => resolve({ status: 0, body: String(e) }));
  if (body) req.write(JSON.stringify(body));
  req.end();
});

if (phase === 'phase1') {
  const admin = await login('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);
  const adminB = await login('adminB', 'qa2-admin-b@example.invalid', s.ADMIN_PW);
  // ---- 1. 플래그 설정 경로
  const seeds = {};
  for (const [k, e, p] of [['adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW], ['rep', 'sales-rep@example.invalid', s.DEV_PW], ['mgr', 'sales-manager@example.invalid', s.DEV_PW], ['op', 'integration-operator@example.invalid', s.DEV_PW]]) {
    const c = await login(`seed-${k}`, e, p);
    seeds[k] = c.me.mustChangePassword;
  }
  check('F1-seed', '시드 사용자(최초 관리자·개발 3명) 로그인 응답 mustChangePassword=false', Object.values(seeds).every((v) => v === false), seeds);
  const U = {};
  for (const [k, roles] of [['rep', ['SALES_REP']], ['mgr', ['SALES_MANAGER']], ['op', ['INTEGRATION_OPERATOR']], ['adm', ['ADMIN']], ['chg', ['SALES_REP']], ['val', ['SALES_REP']]]) {
    const r = await admin.post('/admin/users', { email: `qa2-mc-${k}-${n}@example.invalid`, displayName: `QA2 MC ${k}`, password: s.DEV_PW, roles });
    U[k] = r.body;
    check(`F1-create-${k}`, `관리자 생성(${roles[0]}) 201·응답 mustChangePassword=true`, r.status === 201 && r.body.mustChangePassword === true, [r.status, r.body?.mustChangePassword]);
  }
  const list = await admin.get(`/admin/users?q=qa2-mc-&pageSize=50`);
  const flags = Object.fromEntries((list.body.items ?? []).map((i) => [i.email.split('-')[2], i.mustChangePassword]));
  check('F1-list', '관리자 목록 항목 mustChangePassword=true(6명)', Object.values(flags).length === 6 && Object.values(flags).every((v) => v === true), flags);
  const aud = await admin.get(`/audit-logs?action=membership.create&limit=50`);
  const ce = (aud.body.items ?? []).find((i) => JSON.stringify(i).includes(U.rep.email) || JSON.stringify(i.changes ?? {}).includes('mustChange'));
  check('F1-audit', '사용자 생성 감사 changes에 mustChange [null,true], 비밀번호 값 없음', !!ce && JSON.stringify(ce.changes).includes('mustChange') && !JSON.stringify(aud.body).includes(s.DEV_PW), ce?.changes);
  // B 기업
  const bu = await adminB.post('/admin/users', { email: `qa2-mc-b-${n}@example.invalid`, displayName: 'QA2 MC B', password: s.DEV_PW, roles: ['SALES_REP'] });
  const aList2 = await admin.get(`/admin/users?q=qa2-mc-&pageSize=50`);
  const bSee = await adminB.get(`/admin/users/${U.rep.id}`);
  check('F7-company', 'B 관리자 생성은 A 사용자 목록·플래그에 영향 없음, B에서 A 사용자 404', bu.status === 201 && bu.body.mustChangePassword === true && aList2.body.items.length === 6 && aList2.body.items.every((i) => i.mustChangePassword) && bSee.status === 404, [bu.status, aList2.body.items.length, bSee.status]);

  // ---- 2·6. 차단 범위(역할 4종)
  const probes = [
    ['GET', '/accounts'], ['POST', '/accounts', { name: 'x' }], ['PATCH', `/accounts/${randomUUID()}`, { name: 'x' }], ['GET', '/opportunities'], ['POST', '/leads', { companyName: 'x' }],
    ['GET', '/products'], ['GET', '/lookups/units-of-measure'], ['GET', '/reports/pipeline-summary'], ['GET', '/integration/requests'], ['GET', '/admin/users'],
    ['PUT', `/admin/users/${U.chg.id}/roles`, { roles: ['ADMIN'] }], ['DELETE', `/admin/code-sets/${randomUUID()}/values/${randomUUID()}`], ['GET', '/audit-logs'], ['GET', '/pipeline-stages'],
  ];
  const roleRes = {};
  for (const k of ['rep', 'mgr', 'op', 'adm']) {
    const c = await login(`mc-${k}`, U[k].email, s.DEV_PW);
    const res = [];
    for (const [m, p, b] of probes) { const r = await c.req(m, p, b); res.push([`${m} ${p.split('/').slice(0, 3).join('/')}`, r.status, r.body?.code]); }
    const me = await c.get('/auth/me');
    roleRes[k] = res;
    const bad = res.filter(([, st, code]) => !(st === 403 && code === 'PASSWORD_CHANGE_REQUIRED'));
    check(`F2-block-${k}`, `${k}: 대표 API 14종(조회·생성·수정·관리·연동·감사) 모두 403 PASSWORD_CHANGE_REQUIRED, /auth/me 200(true)`, bad.length === 0 && me.status === 200 && me.body.mustChangePassword === true, { bad, me: [me.status, me.body?.mustChangePassword] });
  }
  note('F2-role-results', roleRes);
  // 우회 시도 (영업 담당자 플래그 세션)
  const c = await login('mc-rep-bypass', U.rep.email, s.DEV_PW);
  const by = {};
  by.trailing = await raw(c, 'GET', '/api/v1/accounts/');
  by.upper = await raw(c, 'GET', '/api/v1/Accounts');
  by.doubleSlash = await raw(c, 'GET', '/api/v1//accounts');
  by.dotdot = await raw(c, 'GET', '/api/v1/auth/me/../../accounts');
  by.encoded = await raw(c, 'GET', '/api/v1/auth/me%2F..%2F..%2Faccounts');
  by.query = await raw(c, 'GET', '/api/v1/accounts?x=/auth/me');
  by.meTrailing = await raw(c, 'GET', '/api/v1/auth/me/');
  by.meQuery = await raw(c, 'GET', '/api/v1/auth/me?redirect=/accounts');
  by.head = await raw(c, 'HEAD', '/api/v1/accounts');
  by.options = await raw(c, 'OPTIONS', '/api/v1/accounts');
  by.getPassword = await raw(c, 'GET', '/api/v1/auth/password');
  by.postMe = await raw(c, 'POST', '/api/v1/auth/me', {});
  by.noCsrfPost = await c.req('POST', '/accounts', { name: 'x' }, { noCsrf: true });
  by.v1less = await raw(c, 'GET', '/accounts');
  const show = Object.fromEntries(Object.entries(by).map(([k, r]) => [k, `${r.status} ${typeof r.body === 'object' ? r.body?.code ?? (r.body?.user ? 'me-body' : '') : ''}`]));
  note('F2-bypass', show);
  const leaked = Object.entries(by).filter(([k, r]) => r.status >= 200 && r.status < 300 && !['meQuery'].includes(k) && !(r.body && r.body.user && !r.body.items));
  check('F2-bypass', '우회(끝 슬래시·대소문자·이중 슬래시·..·인코딩·쿼리·HEAD·OPTIONS·메서드 바꾸기·CSRF 없음·접두사 없음) 중 업무 데이터 2xx 0건', leaked.length === 0 && PCR(by.noCsrfPost), show);
  // 다른 세션 쿠키 재사용(같은 사용자 두 번째 로그인)
  const c2 = await login('mc-rep-2nd', U.rep.email, s.DEV_PW);
  const c2r = await c2.get('/accounts');
  check('F2-second-session', '같은 사용자의 두 번째 세션도 403 PASSWORD_CHANGE_REQUIRED', PCR(c2r), [c2r.status, c2r.body?.code]);

  // ---- 4. 422 (val 사용자)
  const v = await login('mc-val', U.val.email, s.DEV_PW);
  const pw = (body) => v.post('/auth/password', body);
  const e = {};
  e.wrongCurrent = await pw({ currentPassword: 'wrong-' + s.DEV_PW, newPassword: `Qa2New-${n}-ok` });
  e.short11 = await pw({ currentPassword: s.DEV_PW, newPassword: 'abcdefghijk' });
  e.same = await pw({ currentPassword: s.DEV_PW, newPassword: s.DEV_PW });
  e.both = await pw({ currentPassword: 'wrong', newPassword: 'short' });
  e.long1025 = await pw({ currentPassword: s.DEV_PW, newPassword: 'a'.repeat(1025) });
  e.missing = await pw({ currentPassword: s.DEV_PW });
  e.noCsrf = await v.req('POST', '/auth/password', { currentPassword: s.DEV_PW, newPassword: `Qa2New-${n}-ok` }, { noCsrf: true });
  e.anon = await client('anon').post('/auth/password', { currentPassword: s.DEV_PW, newPassword: `Qa2New-${n}-ok` });
  const ef = (r, field) => (r.body?.errors ?? []).filter((x) => x.field === field).map((x) => x.code);
  note('F4-422', Object.fromEntries(Object.entries(e).map(([k, r]) => [k, [r.status, r.body?.code, r.body?.errors]])));
  check('F4-wrong', '현재 비밀번호 틀림 → 422 currentPassword INVALID_VALUE', e.wrongCurrent.status === 422 && ef(e.wrongCurrent, 'currentPassword').includes('INVALID_VALUE'), e.wrongCurrent.body?.errors);
  check('F4-short', '새 비밀번호 11자 → 422 newPassword', e.short11.status === 422 && ef(e.short11, 'newPassword').length > 0, e.short11.body?.errors);
  check('F4-same', '새 = 현재 비밀번호 → 422 newPassword INVALID_VALUE', e.same.status === 422 && ef(e.same, 'newPassword').includes('INVALID_VALUE'), e.same.body?.errors);
  check('F4-both', '현재 틀림 + 새 짧음 → 한 번에 두 필드 오류', e.both.status === 422 && ef(e.both, 'currentPassword').length > 0 && ef(e.both, 'newPassword').length > 0, e.both.body?.errors);
  check('F4-long', '새 비밀번호 1025자 → 422(상한 1024, 화면 maxLength와 같음)', e.long1025.status === 422, [e.long1025.status, e.long1025.body?.errors]);
  check('F4-missing', '필드 누락 → 422', e.missing.status === 422, e.missing.status);
  check('F4-csrf', 'CSRF 토큰 없이 변경 → 403 CSRF_FAILED', e.noCsrf.status === 403 && e.noCsrf.body?.code === 'CSRF_FAILED', [e.noCsrf.status, e.noCsrf.body?.code]);
  check('F4-anon', '세션 없이 변경 → 401', e.anon.status === 401, e.anon.status);
  const vme = await v.get('/auth/me');
  check('F4-flag-kept', '실패 후 플래그 유지·여전히 차단', vme.body.mustChangePassword === true && PCR(await v.get('/accounts')), vme.body.mustChangePassword);

  // ---- 3. 변경 성공(chg 사용자, 새 비밀번호 정확히 12자 = 경계)
  const NEWPW = `Q2${n.slice(0, 9)}x`; // 12자
  const s1 = await login('mc-chg-s1', U.chg.email, s.DEV_PW);
  const s2 = await login('mc-chg-s2', U.chg.email, s.DEV_PW);
  const ok = await s1.post('/auth/password', { currentPassword: s.DEV_PW, newPassword: NEWPW });
  check('F3-204', '새 비밀번호 12자(경계) → 204', ok.status === 204, [ok.status, ok.body?.code, ok.body?.errors]);
  const m1 = await s1.get('/auth/me');
  const a1 = await s1.get('/accounts');
  check('F3-current', '현재 세션 유지: /auth/me mustChangePassword=false, 업무 API 200', m1.status === 200 && m1.body.mustChangePassword === false && a1.status === 200, [m1.status, m1.body?.mustChangePassword, a1.status]);
  const m2 = await s2.get('/auth/me');
  check('F3-other', '같은 사용자의 다른 세션 폐기 → 401', m2.status === 401, m2.status);
  const ln = await client('mc-chg-new').login(U.chg.email, NEWPW);
  const lo = await client('mc-chg-old').login(U.chg.email, s.DEV_PW);
  check('F3-login', '새 비밀번호 로그인 200(false), 옛 비밀번호 401', ln.status === 200 && ln.body.mustChangePassword === false && lo.status === 401, [ln.status, ln.body?.mustChangePassword, lo.status]);
  const al = await admin.get(`/admin/users/${U.chg.id}`);
  check('F3-admin-view', '관리자 단건 mustChangePassword=false', al.body.mustChangePassword === false, al.body.mustChangePassword);
  const again = await s1.post('/auth/password', { currentPassword: NEWPW, newPassword: NEWPW + 'z' });
  check('F3-voluntary', '플래그 없는 사용자의 자발적 변경도 허용(204)', again.status === 204, [again.status, again.body?.code]);
  writeFileSync(STATE, JSON.stringify({ n, U: Object.fromEntries(Object.entries(U).map(([k, x]) => [k, { id: x.id, email: x.email }])), chgPw: NEWPW + 'z' }));
  summary();
} else if (phase === 'phase2') {
  // CLI 재설정 뒤: 대상 sales-rep(시드, false였음) — 플래그 true, 기존 세션 폐기, 새 비밀번호로 로그인 → 차단
  const st = JSON.parse(readFileSync(STATE, 'utf8'));
  const admin = await login('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);
  const pre = JSON.parse(readFileSync(STATE + '.pre', 'utf8'));
  const old = client('rep-old-session'); old.setCookie(pre.cookie);
  const os = await old.get('/auth/me');
  check('F1-cli-revoke', 'CLI 재설정 전 세션 → 401', os.status === 401, os.status);
  const r = await client('rep-cli').login('sales-rep@example.invalid', s.RESET_PW);
  check('F1-cli-flag', 'CLI 재설정 사용자 로그인 → mustChangePassword=true', r.status === 200 && r.body.mustChangePassword === true, [r.status, r.body?.mustChangePassword]);
  const c = await login('rep-cli2', 'sales-rep@example.invalid', s.RESET_PW);
  const b = await c.get('/accounts');
  check('F1-cli-block', 'CLI 재설정 사용자 업무 API 403 PASSWORD_CHANGE_REQUIRED', PCR(b), [b.status, b.body?.code]);
  const list = await admin.get('/admin/users?q=sales-rep');
  const it = (list.body.items ?? []).find((i) => i.email === 'sales-rep@example.invalid');
  check('F1-cli-admin', '관리자 목록에서도 true', it?.mustChangePassword === true, it?.mustChangePassword);
  // 원래 비밀번호(DEV_PW)로 되돌려 다른 시험이 쓸 수 있게 한다(자기 변경 → 플래그 해제)
  const back = await c.post('/auth/password', { currentPassword: s.RESET_PW, newPassword: s.DEV_PW });
  const after = await c.get('/accounts');
  check('F1-cli-selfchange', '본인 변경 뒤 플래그 해제·업무 API 200', back.status === 204 && after.status === 200, [back.status, after.status]);
  summary();
} else if (phase === 'pre2') {
  const c = await login('rep-pre', 'sales-rep@example.invalid', s.DEV_PW);
  writeFileSync(STATE + '.pre', JSON.stringify({ cookie: c.getCookie() }));
  console.log('pre2 ok, flag', c.me.mustChangePassword);
}
