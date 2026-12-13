// 유휴 만료 실서버 확인: api를 CRM_SESSION_IDLE_TIMEOUT_MINUTES=1로 재기동한 상태에서 실행(기본 30분을 1분으로 축소해 같은 로직 확인).
// A 세션은 20초마다 요청(활동) → 100초 뒤에도 유효, B 세션은 무활동 70초 → 401.
import { client, secrets, check, summary } from './lib.mjs';

const s = secrets();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const a = client('idle-active');
const b = client('idle-idle');
const ra = await a.login('qa2-rep2@example.invalid', s.DEV_PW);
const rb = await b.login('sales-manager@example.invalid', s.DEV_PW);
check('I-setup', '두 세션 로그인', ra.status === 200 && rb.status === 200, [ra.status, rb.status]);
const t0 = Date.now();
const seq = [];
while (Date.now() - t0 < 100000) {
  await sleep(20000);
  seq.push((await a.get('/auth/me')).status);
}
const bIdle = await b.get('/auth/me');
check('I-active', '20초 간격 활동 세션은 100초 뒤에도 200(유휴 1분 미도달)', seq.every((x) => x === 200), seq);
check('I-idle', '무활동 100초 세션은 401', bIdle.status === 401, [bIdle.status, bIdle.body?.code]);
summary();
