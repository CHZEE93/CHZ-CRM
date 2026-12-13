// MVP+2a 비밀번호 변경 오입력 제한(429) 실서버 API 검수. 기대값: api-conventions v1.0.24 §6(429 ACCOUNT_LOCKED), §9(POST /auth/password 현재 비밀번호 오입력 제한).
//   한도 20(24시간 창 연속 실패) → 20번째까지 422, 21번째부터 429 ACCOUNT_LOCKED + Retry-After + nextAction RETRY_LATER, 잠금 60초.
//   잠긴 동안 올바른 현재 비밀번호도 429, 스키마 오류·"새=현재"는 세지 않음, 성공 시 카운터 초기화, 사용자 기준(로그인과 별개 키), 다른 세션 폐기 안 함.
//   검사 순서: 인증 → CSRF → 제한 확인 → 스키마 검증 → 현재 비밀번호 확인.
// 로그인 IP 제한(60초 20회)을 넘지 않게 로그인 수를 세며 쉰다. 비밀번호·쿠키·CSRF는 기록하지 않는다.
// 사용: QA2_SECRETS=… QA2_LOG=…jsonl node pw-throttle.mjs
import { appendFileSync } from 'node:fs';
import { secrets, check, summary, note, rnd, API } from './lib.mjs';

const s = secrets();
const LOG = process.env.QA2_LOG;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const n = rnd();
let seq = 0;
const redact = (v) => (Array.isArray(v) ? v.map(redact) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /password|csrf/i.test(k) ? '<redacted>' : redact(x)])) : v);

let loginCount = 0;
let windowStart = Date.now();
async function loginGate() {
  // 로그인 IP 제한: 60초 20회. 18회마다 창을 비운다
  if (loginCount >= 18) {
    const wait = Math.max(0, 61000 - (Date.now() - windowStart));
    note('login-gate-sleep', { ms: wait });
    await sleep(wait);
    loginCount = 0;
    windowStart = Date.now();
  }
  if (loginCount === 0) windowStart = Date.now();
  loginCount++;
}

function client(label) {
  let cookie = '';
  let csrf = null;
  const c = {
    label,
    async req(method, path, body, extra = {}) {
      const headers = { Origin: API, Accept: 'application/json', ...(extra.headers ?? {}) };
      if (cookie) headers.Cookie = cookie;
      if (csrf && method !== 'GET' && !extra.noCsrf) headers['X-CSRF-Token'] = csrf;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${API}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const pair = sc.split(';')[0];
        cookie = /max-age=0/i.test(sc) || !pair.slice(pair.indexOf('=') + 1) ? '' : pair;
      }
      const t = await res.text();
      let j = null;
      try { j = t ? JSON.parse(t) : null; } catch { j = t; }
      const out = { status: res.status, body: j, retryAfter: res.headers.get('retry-after'), at: Date.now() };
      if (LOG) appendFileSync(LOG, JSON.stringify({ n: ++seq, at: new Date().toISOString(), who: label, method, path, extraHeaders: extra.headers ?? null, reqBody: redact(body), status: res.status, retryAfter: out.retryAfter, traceId: res.headers.get('x-trace-id'), body: redact(j) }) + '\n');
      return out;
    },
    async login(email, password) {
      await loginGate();
      const r = await c.req('POST', '/auth/login', { email, password });
      if (r.status === 200) csrf = r.body.csrfToken;
      return r;
    },
    pw: (currentPassword, newPassword, extra) => c.req('POST', '/auth/password', { currentPassword, newPassword }, extra),
    me: () => c.req('GET', '/auth/me'),
  };
  return c;
}
const must = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status} ${r.body?.code}`); return c; };
const code = (r) => `${r.status}${r.body?.code ? ' ' + r.body.code : ''}${r.body?.errors?.length ? ' ' + r.body.errors.map((e) => `${e.field}:${e.code}`).join(',') : ''}`;
const isWrong = (r) => r.status === 422 && r.body?.errors?.length === 1 && r.body.errors[0].field === 'currentPassword' && r.body.errors[0].code === 'INVALID_VALUE';
const isLocked = (r) => r.status === 429 && r.body?.code === 'ACCOUNT_LOCKED' && r.body?.nextAction === 'RETRY_LATER' && /^\d+$/.test(r.retryAfter ?? '') && Number(r.retryAfter) >= 1 && Number(r.retryAfter) <= 60;
const wrongPw = (i) => `Qa2-wrong-current-${i}-xx`;
const newPw = (tag) => `Qa2-New-${tag}-${n}-ok`;

// ---------------------------------------------------------------- 준비
const adminA = await must('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);
const adminB = await must('adminB', 'qa2-admin-b@example.invalid', s.ADMIN_PW);
const U = {};
for (const [k, adm, roles] of [['p', adminA, ['SALES_REP']], ['q', adminA, ['SALES_REP']], ['l', adminA, ['SALES_REP']], ['r', adminB, ['SALES_REP']]]) {
  const r = await adm.req('POST', '/admin/users', { email: `qa2-thr-${k}-${n}@example.invalid`, displayName: `QA2 THR ${k}`, password: s.DEV_PW, roles });
  U[k] = { email: r.body?.email, id: r.body?.id, pw: s.DEV_PW, status: r.status };
}
check('T0-setup', '사용자 4명 생성(A: p·q·l, B: r) 201', Object.values(U).every((u) => u.status === 201), Object.fromEntries(Object.entries(U).map(([k, u]) => [k, u.status])));
note('users', Object.fromEntries(Object.entries(U).map(([k, u]) => [k, { email: u.email, id: u.id }])));

const p1 = await must('p-s1', U.p.email, U.p.pw);
const p2 = await must('p-s2', U.p.email, U.p.pw);

// ---------------------------------------------------------------- 1. 경계값 N-1·N·N+1 + 세지 않는 422
const seq1 = [];
for (let i = 1; i <= 19; i++) seq1.push(await p1.pw(wrongPw(i), newPw('a')));
check('T1-1..19', '현재 비밀번호 1~19회 틀림: 모두 422 currentPassword INVALID_VALUE(N-1까지)', seq1.every(isWrong), seq1.map(code));
const schemaErr = await p1.pw(wrongPw('s'), 'short');
check('T1-schema', '스키마 오류(새 5자, 현재도 틀림) 422 newPassword — 오입력으로 세지 않아야 함(아래 T1-20이 422면 확인)', schemaErr.status === 422 && schemaErr.body?.errors?.some((e) => e.field === 'newPassword'), code(schemaErr));
const same = await p1.pw(U.p.pw, U.p.pw);
check('T1-same', '올바른 현재 + 새=현재 → 422 newPassword INVALID_VALUE만(세지 않음·초기화도 안 함)', same.status === 422 && same.body?.errors?.length === 1 && same.body.errors[0].field === 'newPassword', code(same));
const n20 = await p1.pw(wrongPw(20), newPw('a'));
check('T1-20', '20번째 틀림(N) → 여전히 422(스키마 오류·새=현재는 세지 않았다)', isWrong(n20), code(n20));
const n21 = await p1.pw(wrongPw(21), newPw('a'));
check('T1-21', '21번째(N+1) → 429 ACCOUNT_LOCKED + Retry-After(1~60) + nextAction RETRY_LATER', isLocked(n21), { code: code(n21), retryAfter: n21.retryAfter, nextAction: n21.body?.nextAction, detail: n21.body?.detail });
const n22 = await p1.pw(wrongPw(22), newPw('a'));
check('T1-22', '22번째(N+2) → 429', isLocked(n22), code(n22));
note('T1-body-429', { body: n21.body, retryAfter: n21.retryAfter });
const lockedAt = n20.at; // 20번째 실패가 잠금을 건다

// ---------------------------------------------------------------- 2·8. 잠금 중 차단 + 우회 시도
const okDuring = await p1.pw(U.p.pw, newPw('b'));
check('T2-correct', '잠금 중 올바른 현재 비밀번호도 429', isLocked(okDuring), code(okDuring));
const schemaDuring = await p1.pw(U.p.pw, 'short');
check('T2-order', '잠금 중 스키마 오류 본문도 429(제한 확인이 스키마 검증보다 앞)', isLocked(schemaDuring), code(schemaDuring));
const otherSession = await p2.pw(U.p.pw, newPw('b'));
check('T8-other-session', '같은 사용자의 다른 기존 세션에서도 429', isLocked(otherSession), code(otherSession));
const xff = await p1.pw(U.p.pw, newPw('b'), { headers: { 'X-Forwarded-For': '203.0.113.77', 'X-Real-IP': '203.0.113.78', Forwarded: 'for=203.0.113.79' } });
check('T8-xff', 'X-Forwarded-For·X-Real-IP·Forwarded 조작 → 429', isLocked(xff), code(xff));
const p3login = client('p-s3');
const p3r = await p3login.login(U.p.email, U.p.pw);
check('T5-login-during', '비밀번호 변경 잠금 중에도 로그인은 200(로그인 카운터와 별개)', p3r.status === 200 && p3r.body?.mustChangePassword === true, code(p3r));
const newSession = await p3login.pw(U.p.pw, newPw('b'));
check('T8-new-session', '잠금 중 새로 발급한 세션에서도 429', isLocked(newSession), code(newSession));
const noCsrf = await p1.pw(U.p.pw, newPw('b'), { noCsrf: true });
check('T2-csrf-first', '잠금 중 CSRF 없는 요청은 403 CSRF_FAILED(CSRF가 제한 확인보다 앞)', noCsrf.status === 403 && noCsrf.body?.code === 'CSRF_FAILED', code(noCsrf));
const me1 = await p1.me();
const me2 = await p2.me();
check('T2-no-revoke', '한도 도달 뒤에도 기존 세션 유지(/auth/me 200 ×2, mustChangePassword=true)', me1.status === 200 && me2.status === 200 && me1.body?.mustChangePassword === true, [me1.status, me2.status]);
const biz = await p1.req('GET', '/accounts');
check('T2-guard', '변경 강제 가드는 그대로: 업무 API 403 PASSWORD_CHANGE_REQUIRED', biz.status === 403 && biz.body?.code === 'PASSWORD_CHANGE_REQUIRED', code(biz));

// ---------------------------------------------------------------- 4. 범위 분리(같은 기업·같은 IP 다른 사용자, 다른 기업)
const q = await must('q-s1', U.q.email, U.q.pw);
const qWrong = await q.pw(wrongPw('q1'), newPw('q'));
check('T4-same-company', '같은 기업·같은 IP 사용자 q: 틀림 422(429 아님)', isWrong(qWrong), code(qWrong));
const qOk = await q.pw(U.q.pw, newPw('q1'));
check('T4-same-company-ok', 'q 올바른 변경 204', qOk.status === 204, code(qOk));
U.q.pw = newPw('q1');
const r = await must('r-s1', U.r.email, U.r.pw);
const rOk = await r.pw(U.r.pw, newPw('r1'));
check('T4-other-company', '다른 기업 사용자 r: 올바른 변경 204', rOk.status === 204, code(rOk));
// 비밀번호 변경 API에는 IP 기준 제한이 없다(문서) — 같은 IP에서 q가 25회 연속 시도해도 IP 429(RATE_LIMITED)가 나오지 않는지
// (q의 카운터는 성공으로 초기화됨 → 아래 3번 시나리오 일부로 쓴다)

// ---------------------------------------------------------------- 3. 성공 시 카운터 초기화(q)
const q19 = [];
for (let i = 1; i <= 19; i++) q19.push(await q.pw(wrongPw(`q-${i}`), newPw('q2')));
check('T3-19', 'q: 1~19회 틀림 모두 422', q19.every(isWrong), q19.map(code));
const qOk2 = await q.pw(U.q.pw, newPw('q2'));
check('T3-success', 'q: 19회 뒤 올바른 변경 204', qOk2.status === 204, code(qOk2));
U.q.pw = newPw('q2');
const q20 = [];
for (let i = 1; i <= 20; i++) q20.push(await q.pw(wrongPw(`q2-${i}`), newPw('q3')));
check('T3-reset', 'q: 성공 뒤 다시 1~20회 틀림 모두 422(성공이 카운터를 0으로 — 초기화 안 됐으면 2번째에 429)', q20.every(isWrong), q20.map(code));
const q21 = await q.pw(wrongPw('q2-21'), newPw('q3'));
check('T3-relock', 'q: 성공 뒤 21번째 → 429', isLocked(q21), code(q21));
check('T4-no-ip-limit', '같은 IP에서 비밀번호 변경 요청 60여 회 — RATE_LIMITED 0건(문서상 IP 기준 없음, 사용자 기준만)', ![...seq1, ...q19, ...q20].some((x) => x.body?.code === 'RATE_LIMITED'), null);
const pStill = await p1.pw(U.p.pw, newPw('b'));
check('T4-p-still', 'q의 시도와 무관하게 p는 여전히 잠금 429', isLocked(pStill), code(pStill));

// ---------------------------------------------------------------- 2. 잠금 해제(시간 경과)
const wait50 = lockedAt + 50000 - Date.now();
if (wait50 > 0) await sleep(wait50);
const at50 = await p1.pw(U.p.pw, newPw('b'));
check('T2-50s', `잠금 후 약 ${Math.round((at50.at - lockedAt) / 1000)}초: 올바른 비밀번호 여전히 429, Retry-After 감소(${at50.retryAfter})`, isLocked(at50) && Number(at50.retryAfter) <= 11, { code: code(at50), ra: at50.retryAfter });
const wait62 = lockedAt + 62000 - Date.now();
if (wait62 > 0) await sleep(wait62);
const at62 = await p1.pw(U.p.pw, newPw('b'));
check('T2-62s', `잠금 후 약 ${Math.round((at62.at - lockedAt) / 1000)}초: 올바른 비밀번호 204(해제)`, at62.status === 204, code(at62));
U.p.pw = newPw('b');
const meAfter = await p1.me();
check('T2-after', '해제 후 변경 성공: mustChangePassword=false, 다른 세션(p-s2) 401', meAfter.body?.mustChangePassword === false && (await p2.me()).status === 401, [meAfter.status, meAfter.body?.mustChangePassword]);
const pPost = await p1.pw(wrongPw('post'), newPw('c'));
check('T2-post', '해제·성공 뒤 첫 틀림은 422(429 아님)', isWrong(pPost), code(pPost));

// ---------------------------------------------------------------- 5. 로그인 잠금이 비밀번호 변경에 영향 없음(l)
const l = await must('l-s1', U.l.email, U.l.pw);
const lFails = [];
for (let i = 0; i < 20; i++) { const c = client('l-wrong'); lFails.push(await c.login(U.l.email, `Qa2-login-wrong-${i}`)); }
const lLocked = await client('l-try').login(U.l.email, U.l.pw);
check('T5-login-lock', 'l: 로그인 20회 실패(401) 뒤 올바른 로그인 429 ACCOUNT_LOCKED', lFails.every((x) => x.status === 401) && lLocked.status === 429 && lLocked.body?.code === 'ACCOUNT_LOCKED', { fails: lFails.map(code), then: code(lLocked) });
const lChange = await l.pw(U.l.pw, newPw('l1'));
check('T5-change-during-login-lock', 'l: 로그인 잠금 중 기존 세션의 비밀번호 변경 204(별개 카운터)', lChange.status === 204, code(lChange));

note('ids', { p: U.p.id, q: U.q.id, l: U.l.id, r: U.r.id, lockedAt: new Date(lockedAt).toISOString() });
console.log(JSON.stringify({ ids: { p: U.p.id, q: U.q.id, l: U.l.id, r: U.r.id } }));
summary();
