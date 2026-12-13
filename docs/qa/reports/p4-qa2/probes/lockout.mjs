// 로그인 잠금(계정 연속 실패 20회 → 60초)·IP 제한(같은 IP 60초 20회) 실서버 확인. 기본 설정값 그대로(.env 기본).
// 다른 로그인과 IP 창을 공유하므로 단독으로 돈다. 각 단계 사이에 61초를 비운다.
import { client, secrets, check, summary, rnd, note } from './lib.mjs';

const s = secrets();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const n = rnd();
const EMAIL = `qa2-lock-${n}@example.invalid`;
const admin = client('adminA');
await admin.login('qa2-admin-a@example.invalid', s.ADMIN_PW);
const cu = await admin.post('/admin/users', { email: EMAIL, displayName: 'QA2 잠금', password: s.DEV_PW, roles: ['SALES_REP'] });
check('L-setup', '잠금 시험 전용 사용자 생성', cu.status === 201, cu.status);
const tryLogin = async (pw, email = EMAIL) => { const c = client('locktest'); const r = await c.login(email, pw); return { status: r.status, code: r.body?.code ?? null, t: Date.now() }; };
await sleep(61000);

// 1) 19회 연속 실패 뒤 올바른 비밀번호 → 성공(잠금 아님), 성공이 실패 횟수를 초기화
const p1 = [];
for (let i = 0; i < 19; i++) p1.push(await tryLogin('wrong-password-' + i));
const ok19 = await tryLogin(s.DEV_PW);
check('L-19', '연속 19회 실패(모두 401) 뒤 올바른 비밀번호 200', p1.every((x) => x.status === 401) && ok19.status === 200, { fails: p1.map((x) => x.status), then: ok19 });
await sleep(61000);

// 2) 연속 20회 실패(IP 창을 넘기지 않게 10+10, 사이 61초) → 잠금. 잠금 중 올바른 비밀번호도 429 ACCOUNT_LOCKED. 60초 뒤 성공.
const p2 = [];
for (let i = 0; i < 10; i++) p2.push(await tryLogin('wrong-a-' + i));
await sleep(61000);
for (let i = 0; i < 10; i++) p2.push(await tryLogin('wrong-b-' + i));
const lockedAt = p2[19].t;
const during = await tryLogin(s.DEV_PW);
note('L-20-seq', p2.map((x) => `${x.status}${x.code ? ' ' + x.code : ''}`));
check('L-20', '20번째 연속 실패로 잠금 → 직후 올바른 비밀번호 429 ACCOUNT_LOCKED', p2.slice(0, 19).every((x) => x.status === 401) && during.status === 429 && during.code === 'ACCOUNT_LOCKED', { seq: p2.map((x) => x.status), during });
await sleep(Math.max(0, lockedAt + 50000 - Date.now()));
const at50 = await tryLogin(s.DEV_PW);
check('L-50s', '잠금 후 약 50초: 올바른 비밀번호 여전히 429', at50.status === 429 && at50.code === 'ACCOUNT_LOCKED', { at50, elapsed: at50.t - lockedAt });
await sleep(Math.max(0, lockedAt + 62000 - Date.now()));
const at62 = await tryLogin(s.DEV_PW);
check('L-62s', '잠금 후 약 62초: 올바른 비밀번호 200(잠금 해제)', at62.status === 200, { at62, elapsed: at62.t - lockedAt });
await sleep(61000);

// 3) IP 제한: 같은 IP에서 60초 안에 20회까지는 401(없는 계정·틀린 비밀번호), 21번째는 429 RATE_LIMITED
const p3 = [];
for (let i = 0; i < 21; i++) p3.push(await tryLogin('nope', `qa2-ip-${n}-${i}@example.invalid`));
check('L-ip', '같은 IP 20회까지 401, 21번째 429 RATE_LIMITED', p3.slice(0, 20).every((x) => x.status === 401) && p3[20].status === 429 && p3[20].code === 'RATE_LIMITED', p3.map((x) => `${x.status}${x.code ? ' ' + x.code : ''}`));
const ipOk = await tryLogin(s.DEV_PW);
check('L-ip-valid', 'IP 제한 중에는 올바른 계정도 429', ipOk.status === 429, ipOk);
await sleep(61000);
const after = await tryLogin(s.DEV_PW);
check('L-ip-reset', '창 경과 후 로그인 200', after.status === 200, after);
summary();
