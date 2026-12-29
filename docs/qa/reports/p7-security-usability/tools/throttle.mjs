// 잠금 시나리오(06·07) 공통: 시도 기록과 login_throttle 조회. 키 해시는 앞 8자만 남긴다.
import { createHmac, randomBytes } from 'node:crypto';
import { Api, env, lit, mode, sql } from './lib.mjs';
/** 5·10·15회의 잠금 초. L은 qa2-L.yaml과 같다. 그 밖은 기본값 */
export const locks = () => (mode() === 'L' ? [15, 25, 35] : [60, 300, 900]);
export const keyOf = (email) => createHmac('sha256', env.CRM_LOGIN_THROTTLE_KEY).update(email.trim().toLowerCase()).digest('hex');
export const throttle = (email) => {
  const x = sql(`SELECT failed_count, coalesce(extract(epoch FROM locked_until - clock_timestamp())::text, ''), coalesce(locked_until::text, '') FROM login_throttle WHERE key_hash = '${keyOf(email)}'`)[0];
  return x ? { n: Number(x[0]), 남은초: x[1] === '' ? null : Number(x[1]), until: x[2] } : { n: 0, 남은초: null, until: '' };
};
export const WRONG = process.env.QA_WRONG_PASSWORD ?? `QA7-틀린-${randomBytes(12).toString('hex')}`; // 일부러 틀린 값. 실행마다 새로 만든다
export class Attempts {
  constructor(r) { this.r = r; this.rows = []; }
  /** 로그인 한 번. db: 시도 뒤 failed_count도 읽는다 */
  async try(email, password, { db = false, who = email.split('@')[0] } = {}) {
    const x = await new Api(this.r, who).login(email, password);
    const t = db ? throttle(email) : undefined;
    this.rows.push({ 순번: this.rows.length + 1, 시각: new Date().toISOString(), 계정: who, 비밀번호: password === WRONG ? '틀림' : '맞음', 상태: x.status, code: x.code, 'Retry-After': x.headers['retry-after'], failed_count: t?.n });
    return x;
  }
  async fail(email, n, o) { const out = []; for (let i = 0; i < n; i++) out.push(await this.try(email, WRONG, o)); return out; }
  save() { this.r.file('attempts.json', this.rows); }
}
export const events = (userId, since) => Object.fromEntries(sql(`SELECT event_type, count(*) FROM security_event WHERE user_id = ${lit(userId)} AND occurred_at >= ${lit(since)} GROUP BY 1`).map(([k, v]) => [k, Number(v)]));
