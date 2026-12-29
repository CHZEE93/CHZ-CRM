// 절대 만료(P7-QA-03 5단계): 만료 시각의 계산 확인과, 시험 세션 한 건을 3분 뒤로 당기기(PM 승인 2026-12-28, 문서 §3-5)
import { Api, INST, cred, lit, sleep, sql } from './lib.mjs';
import { clockOffset, sessOf } from './ui.mjs';

export const PULL_MIN = 3;
const HOURS = 12, SLACK = 50; // SLACK: 시계 측정 오차에 더하는 여유(ms)

/** 새 세션의 만료 시각 계산. ok(cond, text, observed) = 판정 또는 점검 기록 */
export async function checkCalc(run, ok) {
  const clock = await clockOffset(), pad = clock.err + SLACK;
  const db = (perf) => performance.timeOrigin + perf + clock.offset; // 요청 시각을 DB 시계로
  const c = new Api(run, 'A-REP1'), { email, pw } = cred('A-REP1');
  const x = await c.login(email, pw);
  if (x.status !== 200) throw new Error(`로그인 ${x.status} ${x.code}`);
  const s0 = sessOf(c.cookie);
  ok(s0.created >= db(x.start) - pad && s0.created <= db(x.end) + pad, 'created_at이 실제 로그인 요청의 시작과 끝 사이', { '시작부터 ms': Math.round(s0.created - db(x.start)), '끝까지 ms': Math.round(db(x.end) - s0.created), '허용 오차 ms': Math.round(pad) });
  ok(s0.span === `${HOURS * 3600}.000000`, '새 세션: absolute_expires_at - created_at = 12시간(오차 0)', { created_at: s0.createdText, absolute_expires_at: s0.absText, 차이초: s0.span });
  /** 남은 초 = 내림(만료 - 요청 시각). 요청이 걸린 동안과 시계 오차만큼만 허용한다(보통 값 하나나 둘) */
  const me = async (when) => {
    const y = await c.get('/auth/me'), v = y.body.session.absoluteRemainingSeconds, abs = sessOf(c.cookie).abs;
    const [lo, hi] = [Math.floor((abs - db(y.end) - pad) / 1000), Math.floor((abs - db(y.start) + pad) / 1000)];
    ok(v >= lo && v <= hi, `${when}: /auth/me의 absoluteRemainingSeconds가 DB 값과 맞음`, { 응답: v, 허용: [lo, hi] });
  };
  await me('로그인 직후');
  const rows = [];
  let b = sessOf(c.cookie);
  for (let i = 1; i <= 3; i++) {
    await sleep(2000);
    const y = await c.get('/opportunities'), a = sessOf(c.cookie);
    rows.push({ 활동: i, 상태: y.status, '유휴 만료 늘어난 ms': a.idle - b.idle, '절대 만료 전': b.absText, '절대 만료 후': a.absText });
    b = a;
  }
  ok(rows.every((r) => r.상태 === 200 && r['유휴 만료 늘어난 ms'] >= 1900), '활동 3회마다 유휴 만료가 늘어남', rows.map((r) => r['유휴 만료 늘어난 ms']));
  ok(rows.every((r) => r['절대 만료 후'] === s0.absText), '활동 전후 absolute_expires_at이 마이크로초까지 같음', { 처음: s0.absText, 나중: b.absText });
  await me('활동 뒤');
  return rows;
}

/** 당기는 SQL. 기본 키 한 건을 고르고, 사용자·살아 있음·방금 읽은 값까지 맞을 때만 바꾼다 */
export const pullSql = (s, userId) => `UPDATE user_session SET absolute_expires_at = clock_timestamp() + interval '${PULL_MIN} minutes' WHERE id = ${lit(s.id)} AND user_id = ${lit(userId)} AND revoked_at IS NULL AND absolute_expires_at = ${lit(s.absText)}::timestamptz RETURNING id, absolute_expires_at`;
const all = () => Object.fromEntries(sql('SELECT id, absolute_expires_at FROM user_session').map(([id, at]) => [id, at]));

/** read: 이 화면의 세션을 읽는 함수(track). 전후 값과 다른 세션이 그대로인지를 absolute-pull.json에 남긴다 */
export function pull(r, read, userId) {
  if (INST !== 'qa2') throw new Error('절대 만료 당기기는 qa2에서만 승인됐다');
  const s = read(), before = all(), out = r.sqlw(pullSql(s, userId));
  if (!/^UPDATE 1$/m.test(out)) throw new Error(`한 건이 아니다: ${out}`);
  const n = read(), after = all();
  const changed = Object.keys(before).filter((id) => id in after && before[id] !== after[id]);
  r.file('absolute-pull.json', { 승인: 'PM 2026-12-28, 문서 §3-5', 대상세션: s.id, 전: { created_at: s.createdText, absolute_expires_at: s.absText, idle_expires_at: s.idleText }, 후: { absolute_expires_at: n.absText, idle_expires_at: n.idleText, 남은초: n.absLeft }, '바뀐 세션': changed, '비교한 세션 수': Object.keys(before).length });
  r.eq(changed, [s.id], '바뀐 세션은 대상 한 건뿐');
  r.ok(n.absLeft > PULL_MIN * 60 - 10 && n.absLeft <= PULL_MIN * 60 && n.idle === s.idle, `절대 만료만 ${PULL_MIN}분 뒤로 당겨짐`, { 전: s.absText, 후: n.absText });
}
