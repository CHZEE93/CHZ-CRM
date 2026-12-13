// MVP+2a 보조: 로그인 잠금이 비밀번호 변경에 영향 없는지(pw-throttle.mjs T5 재실행 — 1회차는 내 로그인 IP 창 계산 오류로 21번째가 IP 429).
// 로그인 IP 제한(60초 20회)을 넘지 않게 10 + 61초 + 10. 잠금(60초) 안에 올바른 로그인을 확인한다.
// 사용: QA2_SECRETS=… QA2_LOG=… QA2_ORIGIN=http://127.0.0.1:18727 node pw-throttle-login.mjs
import { client, secrets, check, summary, rnd } from './lib.mjs';

const s = secrets();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const n = rnd();
const code = (r) => `${r.status}${r.body?.code ? ' ' + r.body.code : ''}`;
await sleep(61000); // 앞 실행의 로그인 IP 창을 비운다
const admin = client('adminA');
await admin.login('qa2-admin-a@example.invalid', s.ADMIN_PW);
const email = `qa2-thr-l2-${n}@example.invalid`;
const cu = await admin.post('/admin/users', { email, displayName: 'QA2 THR l2', password: s.DEV_PW, roles: ['SALES_REP'] });
check('TL-setup', '사용자 l2 생성 201', cu.status === 201, cu.status);
const l = client('l2-s1');
const lr = await l.login(email, s.DEV_PW);
check('TL-login', 'l2 로그인 200(세션 확보)', lr.status === 200, code(lr));
await sleep(61000);
const fails = [];
for (let i = 0; i < 10; i++) fails.push(await client('l2-wrong').login(email, `Qa2-login-wrong-a${i}`));
await sleep(61000);
for (let i = 0; i < 10; i++) fails.push(await client('l2-wrong').login(email, `Qa2-login-wrong-b${i}`));
const locked = await client('l2-try').login(email, s.DEV_PW);
check('TL-login-lock', 'l2: 로그인 20회 실패(401) 뒤 올바른 로그인 429 ACCOUNT_LOCKED(IP 창 안 11회)', fails.every((x) => x.status === 401) && locked.status === 429 && locked.body?.code === 'ACCOUNT_LOCKED', { fails: fails.map(code), then: code(locked) });
const ch = await l.post('/auth/password', { currentPassword: s.DEV_PW, newPassword: `Qa2-New-l2-${n}-ok` });
check('TL-change', 'l2: 로그인 잠금 중 기존 세션의 비밀번호 변경 204(별개 카운터)', ch.status === 204, code(ch));
const wrongCh = await l.post('/auth/password', { currentPassword: 'Qa2-wrong-x-xx', newPassword: `Qa2-New-l2b-${n}-ok` });
check('TL-change-wrong', 'l2: 로그인 잠금 중 비밀번호 변경 틀림은 422(로그인 잠금이 변경 카운터로 번지지 않음)', wrongCh.status === 422, code(wrongCh));
summary();
