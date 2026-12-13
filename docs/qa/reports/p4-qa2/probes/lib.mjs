// QA2 직접 API 호출 도구 (검수 증거용, 제품·테스트 코드 아님).
// 세션 쿠키 + X-CSRF-Token + Origin. 모든 호출을 JSONL로 남기되 비밀번호·쿠키·CSRF 토큰은 기록하지 않는다.
import { appendFileSync, readFileSync } from 'node:fs';

export const API = process.env.QA2_API ?? 'http://127.0.0.1:18727';
const LOG = process.env.QA2_LOG;
let seq = 0;

export function secrets() {
  const f = process.env.QA2_SECRETS;
  const o = {};
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) o[m[1]] = m[2];
  }
  return o;
}

function redact(v) {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = /password|csrf/i.test(k) ? '<redacted>' : redact(x);
    return o;
  }
  return v;
}

export function note(tag, data) {
  if (LOG) appendFileSync(LOG, JSON.stringify({ n: ++seq, at: new Date().toISOString(), note: tag, data }) + '\n');
}

export function client(label) {
  let cookie = '';
  let csrf = null;
  const c = {
    label,
    async req(method, path, body, opts = {}) {
      const headers = { Origin: opts.origin ?? API, Accept: 'application/json' };
      if (cookie && !opts.noCookie) headers.Cookie = cookie;
      if (csrf && method !== 'GET' && !opts.noCsrf) headers['X-CSRF-Token'] = csrf;
      if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;
      if (opts.idem) headers['Idempotency-Key'] = opts.idem;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${API}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const [pair] = sc.split(';');
        const i = pair.indexOf('=');
        const value = pair.slice(i + 1);
        cookie = /max-age=0|expires=thu, 01 jan 1970/i.test(sc) || !value ? '' : pair;
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = text; }
      const out = { status: res.status, etag: res.headers.get('etag'), body: json };
      if (LOG) appendFileSync(LOG, JSON.stringify({ n: ++seq, at: new Date().toISOString(), who: label, method, path, reqBody: redact(body), ifMatch: opts.ifMatch ?? null, status: res.status, etag: out.etag, traceId: res.headers.get('x-trace-id'), body: redact(json) }) + '\n');
      return out;
    },
    async login(email, password) {
      const r = await c.req('POST', '/auth/login', { email, password });
      if (r.status === 200) csrf = r.body.csrfToken;
      return r;
    },
    setCookie(v) { cookie = v; },
    getCookie() { return cookie; },
    get: (p, o) => c.req('GET', p, undefined, o),
    post: (p, b, o) => c.req('POST', p, b ?? {}, o),
    patch: (p, b, o) => c.req('PATCH', p, b, o),
    put: (p, b, o) => c.req('PUT', p, b, o),
    del: (p, o) => c.req('DELETE', p, undefined, o),
  };
  return c;
}

const results = [];
export function check(id, desc, ok, detail) {
  results.push({ id, desc, ok: !!ok, detail });
  note('check', { id, desc, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${ok ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 400)}`);
}
export function summary() {
  const f = results.filter((r) => !r.ok);
  console.log(`\n[probe] 확인 ${results.length} · 실패 ${f.length}`);
  return results;
}
export const keys = (o) => (o && typeof o === 'object' ? Object.keys(o).sort() : o);
export const rnd = () => String(Math.floor(Math.random() * 9e8) + 1e8);
export const brn = (n) => `${n.slice(0, 3)}-${n.slice(3, 5)}-${n.slice(5, 9)}0`;
