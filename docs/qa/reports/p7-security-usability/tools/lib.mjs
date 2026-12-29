// P7 검수 공통: API 클라이언트, 브라우저 하나, 증거 기록. P6 도구(retest-4b6a76e/tools/lib.mjs)를 P7에 맞게 고친 것.
// 비밀번호는 worktree 루트의 .env(커밋 안 됨)에서만 읽고, 비밀번호·쿠키·CSRF 토큰의 값은 어디에도 적지 않는다.
//
// 환경: QA_HEAD=판정 대상 커밋(필수) QA_SRC=그 커밋을 꺼낸 폴더 QA_BROWSER=chromium|webkit|firefox QA_BASE=화면 주소
//       QA_INST=qa2|qa2b(환경) QA_CORE=단계(쉼표, WebKit 핵심 경로만 볼 때 — 나머지는 대상 밖으로 적는다)
//       QA_TAG=증거 폴더 꼬리표 QA_HEADED=1(실제 창) QA_ONLY=단계(쉼표) — 단계를 골라 돌리면 시나리오 전체 PASS가 되지 않는다
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { ENVFILE, HERE, I, INST, ROOT, file } from './inst.mjs';
import { randomUUID } from 'node:crypto';
import http from 'node:http';

export const EVID = process.env.QA_EVID ? path.resolve(process.env.QA_EVID) : path.resolve(HERE, '..'); // QA_EVID: 도구 점검 때만 다른 곳에
export { I, INST, ROOT };
export const SRC = path.resolve(process.env.QA_SRC ?? ROOT);
export const ENGINE = process.env.QA_BROWSER ?? 'chromium';
export const WEB = `http://localhost:${I.web}`;
export const BASE = process.env.QA_BASE ?? (ENGINE === 'webkit' ? `https://localhost:${I.tls}` : WEB);
export const env = Object.fromEntries(
  readFileSync(ENVFILE, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
export const API = `http://127.0.0.1:${env.CRM_API_HOST_PORT}`;
let pwLib;
export const pw = () => (pwLib ??= createRequire(path.join(SRC, 'frontend/package.json'))('@playwright/test'));

const STATE = file('state.json');
export const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { cookies: {}, logins: [], d: {} };
export const save = () => writeFileSync(STATE, JSON.stringify(state));
export const D = state.d;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const mode = () => (existsSync(file('mode')) ? readFileSync(file('mode'), 'utf8').trim() : '없음');

const FIXED = {
  'A-ADM1': ['admin-a@example.invalid', 'CRM_SEED_ADMIN_PASSWORD'],
  'A-REP1': ['sales-rep@example.invalid', 'CRM_SEED_DEV_PASSWORD'],
  'A-MGR': ['sales-manager@example.invalid', 'CRM_SEED_DEV_PASSWORD'],
  'A-OPS': ['integration-operator@example.invalid', 'CRM_SEED_DEV_PASSWORD'],
  'B-ADM': ['admin-b@example.invalid', 'CRM_SEED_ADMIN_PASSWORD'],
};
export const cred = (who) => (FIXED[who] ? { email: FIXED[who][0], pw: env[FIXED[who][1]] } : { email: `${who.toLowerCase()}@example.invalid`, pw: env.QA_USER_PASSWORD });

/** 같은 IP 로그인 제한: D 설정은 기본값(분당 20)이라 분당 15회, 그 밖(300)은 250회로 스스로 늦춘다 */
export async function loginSlot() {
  const max = mode() === 'D' ? 15 : 250;
  for (;;) {
    state.logins = state.logins.filter((t) => Date.now() - t < 61000);
    if (state.logins.length < max) break;
    await sleep(1000);
  }
  state.logins.push(Date.now());
  save();
}

// ------------------------------------------------------------------ SQL (QA_INST의 DB만)
export const wslPath = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`);
/** compose를 내린 직후 등 Docker가 잠깐 응답하지 않으면 1분 간격으로 5번까지 다시 본다(PM 지시). 확인 시각은 runs.log에 남긴다 */
export const DOCKER_DOWN = /docker\.proxy\.sock|Cannot connect to the Docker|Bad response from Docker|error during connect/i;
export function wsl(script, args = [], input) {
  for (let i = 1; ; i++) {
    try { return wslOnce(script, args, input); } catch (e) {
      if (!DOCKER_DOWN.test(String(e.stderr)) || i > 5) throw e;
      appendFileSync(path.join(EVID, 'runs.log'), `${new Date().toISOString()} Docker 응답 없음(${INST}, ${script} ${args[0] ?? ''}) 확인 ${i}/5: ${String(e.stderr).trim().split('\n').pop().slice(0, 200)}\n`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
    }
  }
}
const wslOnce = (script, args, input) =>
  execFileSync('wsl', ['-u', 'root', '--', 'env', `QA_INST=${INST}`, `QA_SRC=${wslPath(SRC)}`, 'bash', wslPath(path.join(HERE, script)), ...args], { encoding: 'utf8', input: input ?? '', env: { ...process.env, MSYS_NO_PATHCONV: '1' }, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
/** 읽기 전용 조회 → 행 배열(칸은 | 구분) */
export const sql = (q) => wsl('sql.sh', ['ro'], q).split(/\r?\n/).filter(Boolean).map((l) => l.split('|'));
export const sql1 = (q) => sql(q)[0]?.[0];
export const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

// ------------------------------------------------------------------ 실행 기록
const SECRET = /"?(password|currentPassword|newPassword|csrfToken)"?\s*:\s*"[^"]*"/g;
const clean = (v) => (v === undefined ? undefined : JSON.parse((JSON.stringify(v) ?? 'null').replace(SECRET, (m) => m.replace(/:\s*"[^"]*"/, ':"(가림)"'))));
export class Run {
  constructor(id, title) {
    this.base = id;
    this.tags = [ENGINE === 'chromium' ? null : ENGINE, process.env.QA_TAG].filter(Boolean);
    this.id = [id, ...this.tags].join('-');
    this.dir = path.join(EVID, this.id);
    mkdirSync(this.dir, { recursive: true });
    this.stamp = new Date().toISOString();
    this.t0 = Date.now();
    this.title = title;
    this.steps = [];
    this.pages = [];
    this.every = []; // 닫은 화면까지 모두(요청 횟수를 끝에 센다)
    this.n = 0;
    this.http = path.join(this.dir, 'http.jsonl');
    writeFileSync(this.http, '');
  }
  /** 12초를 넘긴 요청: 그때의 api 로그를 저장한다(Frontend가 본 응답 지연) */
  slow(o) {
    if (!(o.ms > 12000)) return;
    const f = `slow-${Date.now()}.log`;
    let text;
    try { text = wsl('up.sh', ['logs', '3m']); } catch (e) { text = `로그를 읽지 못함: ${e.message}`; }
    writeFileSync(path.join(this.dir, f), text);
    this.note(`12초 넘게 걸린 요청(api 로그 ${f})`, o);
  }
  /** 응답이 아직 없는 요청이 문턱을 넘으면 DB의 잠금 대기를 바로 뜬다. 돌려주는 함수로 끝난 것을 알린다 */
  pending(o) {
    const t = setTimeout(() => {
      const f = path.join(this.dir, `locks-${Date.now()}.txt`), c = spawn('wsl', ['-u', 'root', '--', 'env', `QA_INST=${INST}`, 'bash', wslPath(path.join(HERE, 'sql.sh')), 'ro'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
      const got = [`${new Date().toISOString()} 응답 대기 중: ${JSON.stringify(o)}\n`];
      c.stdout.on('data', (d) => got.push(String(d)));
      c.stderr.on('data', (d) => got.push(String(d)));
      c.on('close', () => writeFileSync(f, got.join('')));
      c.stdin.end(readFileSync(path.join(HERE, 'locks.sql')));
      this.log({ 늦음: o, 잠금: path.basename(f) });
    }, /\/roles$|\/permissions$/.test(o.p) && o.m === 'PUT' ? 2000 : 5000);
    return () => clearTimeout(t);
  }
  log(o) {
    appendFileSync(this.http, JSON.stringify({ t: new Date().toISOString().slice(11, 23), ...clean(o) }) + '\n');
  }
  #add(r, text, observed) {
    const o = clean(observed);
    this.steps.push({ r, step: this.step, text, ...(o === undefined ? {} : { observed: o }) });
    console.log(`${r} ${text}${o === undefined ? '' : ` :: ${typeof o === 'string' ? o : JSON.stringify(o)}`.slice(0, 420)}`);
  }
  ok(cond, text, observed) {
    this.#add(cond ? 'PASS' : 'FAIL', text, observed);
    return !!cond;
  }
  eq(a, b, text) {
    const same = JSON.stringify(a) === JSON.stringify(b);
    return this.ok(same, text, same ? a : { 실제: a, 기대: b });
  }
  note(text, observed) { this.#add('NOTE', text, observed); }
  /** 자동으로 판정하지 않는다 — 증거만 남기고 사람이 본다 */
  eye(text, observed) { this.#add('EYE', text, observed); }
  blocked(text, why) { this.#add('BLOCKED', text, why); }
  /** 이 PC에서 확인할 수 없어 잔여 위험으로 남기는 것. 나머지가 모두 통과하면 조건부 PASS */
  unverified(text, why) { this.#add('NOT VERIFIED', text, why); }
  notrun(text, why) { this.#add('NOT RUN', text, why); }
  file(name, data) {
    writeFileSync(path.join(this.dir, name), typeof data === 'string' ? data : JSON.stringify(clean(data), null, 1));
    return name;
  }
  /** 시험 자료 변경 SQL — 실행한 문장과 결과를 증거로 남긴다(시나리오 §3-5) */
  sqlw(q) {
    const out = wsl('sql.sh', ['rw'], q);
    appendFileSync(path.join(this.dir, 'sql-executed.log'), `-- ${new Date().toISOString()}\n${q}\n-- 결과: ${out}\n\n`);
    return out;
  }
  /** 단계 하나. QA_ONLY로 고르지 않은 단계는 NOT RUN */
  async part(name, fn) {
    this.step = name;
    if (process.env.QA_ONLY && !process.env.QA_ONLY.split(',').includes(name)) return this.notrun(`단계 ${name}`, 'QA_ONLY로 제외');
    if (process.env.QA_CORE && !process.env.QA_CORE.split(',').includes(name)) return this.note(`단계 ${name}: 핵심 경로 밖(PM 결정: 판정은 Chromium)`);
    console.log(`-- 단계 ${name}`);
    try {
      await fn();
    } catch (e) {
      this.ok(false, `단계 ${name} 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0].slice(0, 300));
      this.aborted = `${this.aborted ? `${this.aborted},` : ''}${name}`;
      console.error(e.stack);
      for (const [i, p] of this.pages.entries()) if (!p.isClosed()) await this.shot(p, `abort-${name}-${i}`).catch(() => {});
    }
  }
  api(who, o) { return new Api(this, who).open(o); }
  async browser(opt = {}) {
    if (this.b?.isConnected()) return this.b;
    const headless = process.env.QA_HEADED !== '1';
    // 여러 폼을 함께 열 때도 브라우저는 하나만 켠다(겹쳐 켜지면 남은 것 때문에 스크립트가 끝나지 않는다)
    this.starting ??= pw()[ENGINE].launch(ENGINE === 'chromium' ? { headless, channel: 'chromium', ...opt } : { headless, ...opt }).finally(() => { this.starting = null; });
    this.b = await this.starting;
    return this.b;
  }
  /** 새 저장소(ctx 없음) 또는 같은 저장소의 새 탭. tab을 주면 프록시가 탭을 구분한다. init: 문서마다 먼저 돌 스크립트 [함수, 인자] */
  async page(who, { ctx, login = true, tab, init = [], video = false } = {}) {
    const b = await this.browser();
    if (!ctx) ctx = await b.newContext({ viewport: { width: 1440, height: 950 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul', ignoreHTTPSErrors: true, ...(video ? { recordVideo: { dir: path.join(this.dir, 'video'), size: { width: 960, height: 634 } } } : {}) });
    const page = await ctx.newPage();
    for (const [f, a] of init) await page.addInitScript(f, a);
    if (tab) await page.setExtraHTTPHeaders({ 'x-qa-tab': String(tab) });
    page.setDefaultTimeout(15000);
    Object.assign(page, { who, tab, seen: [], sent: [], frames: [], docs: [] });
    const isApi = (u) => u.includes('/api/v1/');
    page.on('request', (q) => q.isNavigationRequest() && q.frame() === page.mainFrame() && page.docs.push(Date.now()));
    page.on('request', (q) => isApi(q.url()) && page.sent.push({ at: Date.now(), m: q.method(), p: q.url().split('/api/v1')[1], bg: q.headers()['x-background-request'] === '1', q, end: this.pending({ ui: page.who, m: q.method(), p: q.url().split('/api/v1')[1] }) }));
    page.on('requestfinished', (q) => page.sent.find((y) => y.q === q)?.end());
    page.on('requestfailed', (q) => page.sent.find((y) => y.q === q)?.end());
    page.on('close', () => page.sent.forEach((y) => y.end()));
    page.on('response', async (x) => {
      if (!isApi(x.url())) return;
      const at = Date.now();
      const rec = { ui: page.who, tab, m: x.request().method(), p: x.url().split('/api/v1')[1], s: x.status(), at };
      const text = await x.text().catch(() => '');
      const w = page.sent.find((y) => y.q === x.request());
      if (w) { rec.ms = at - w.at; this.slow(rec); }
      if (x.status() >= 400) try { const j = JSON.parse(text); Object.assign(rec, { code: j.code, traceId: j.traceId }); } catch { /* 본문 없음 */ }
      page.seen.push({ ...rec, text });
      this.log(rec);
    });
    page.on('console', (m) => m.text().startsWith('QAF') && page.frames.push(JSON.parse(m.text().slice(3))));
    page.on('pageerror', (e) => this.log({ ui: page.who, pageerror: e.message }));
    page.on('dialog', (x) => x.accept().catch(() => {}));
    this.pages.push(page);
    this.every.push(page);
    if (login) await uiLogin(page, who);
    return page;
  }
  async shot(page, name) {
    const f = `${String(++this.n).padStart(2, '0')}-${name}.png`;
    await page.screenshot({ path: path.join(this.dir, f) });
    return f;
  }
  async closePages() {
    for (const c of new Set(this.pages.map((p) => p.context()))) await c.close().catch(() => {});
    this.pages = [];
  }
  async done() {
    await this.closePages();
    if (this.b) await this.b.close().catch(() => {});
    const n = (r) => this.steps.filter((s) => s.r === r).length;
    const c = { PASS: n('PASS'), FAIL: n('FAIL'), BLOCKED: n('BLOCKED'), 'NOT RUN': n('NOT RUN'), EYE: n('EYE'), 'NOT VERIFIED': n('NOT VERIFIED') };
    // 시나리오 §2.4-1: 모든 하위 확인이 PASS일 때만 PASS
    const verdict = c.FAIL ? 'FAIL' : c.BLOCKED ? 'BLOCKED' : c['NOT RUN'] ? 'NOT RUN(일부)' : c.EYE ? '육안 확인 대기' : c['NOT VERIFIED'] ? `조건부 PASS(NOT VERIFIED ${c['NOT VERIFIED']})` : c.PASS ? 'PASS' : 'NOT RUN';
    const meta = { id: this.id, title: this.title, head: process.env.QA_HEAD, inst: INST, mode: mode(), browser: ENGINE, started: this.stamp, seconds: Math.round((Date.now() - this.t0) / 1000), counts: c, verdict, aborted: this.aborted };
    writeFileSync(path.join(this.dir, 'result.json'), JSON.stringify({ ...meta, steps: this.steps }, null, 1));
    const cell = (v) => (v === undefined ? '' : (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 900));
    writeFileSync(path.join(this.dir, 'result.md'), `# ${this.id} ${this.title}\n\n대상 ${meta.head} · 설정 ${meta.mode} · ${ENGINE} · ${this.stamp} · ${meta.seconds}초\n\n**${verdict}** · PASS ${c.PASS} · FAIL ${c.FAIL} · BLOCKED ${c.BLOCKED} · NOT RUN ${c['NOT RUN']} · 육안 ${c.EYE} · NOT VERIFIED ${c['NOT VERIFIED']}\n\n| 결과 | 단계 | 확인 | 관찰값 |\n|---|---|---|---|\n${this.steps.map((s) => `| ${s.r} | ${s.step ?? ''} | ${cell(s.text)} | ${cell(s.observed)} |`).join('\n')}\n`);
    appendFileSync(path.join(EVID, 'runs.log'), `${this.stamp} ${this.id} head=${meta.head} inst=${INST} mode=${meta.mode} browser=${ENGINE} ${meta.seconds}s PASS=${c.PASS} FAIL=${c.FAIL} BLOCKED=${c.BLOCKED} NOTRUN=${c['NOT RUN']} EYE=${c.EYE} NV=${c['NOT VERIFIED']} => ${verdict}${this.aborted ? ` ABORT=${this.aborted}` : ''}\n`);
    save();
    console.log(`== ${this.id} ${verdict} ${JSON.stringify(c)}`);
    process.exitCode = c.FAIL ? 1 : 0;
  }
}

/** 판정 실행의 문: 대상 커밋·서버 설정·시드가 맞을 때만 시작한다 */
export async function scenario(id, title, modes, fn) {
  const head = process.env.QA_HEAD;
  const at = execFileSync('git', ['-C', SRC, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!head || head.length < 7 || !at.startsWith(head)) throw new Error(`QA_HEAD(${head ?? '없음'})가 QA_SRC의 HEAD(${at.slice(0, 7)})와 다르다 — 판정 대상 커밋을 정하고 실행한다`);
  if (!modes.includes(mode())) throw new Error(`${id}는 설정 ${modes.join('/')}에서 실행한다(지금 ${mode()}): up.sh mode ${modes[0]}`);
  if (!D.seeded) throw new Error('시드가 없다: node ../seed/seed.mjs');
  const r = new Run(id, title);
  try {
    await fn(r);
  } catch (e) {
    r.aborted = 'main';
    r.ok(false, '스크립트 중단(제품 결함인지 확인 필요)', String(e.message).split('\n')[0].slice(0, 300));
    console.error(e.stack);
  }
  await r.done();
}

// ------------------------------------------------------------------ API
export class Api {
  constructor(run, who) {
    this.run = run;
    this.who = who;
  }
  /** fresh: 저장된 세션을 쓰지 않고 새로 로그인. keep: 유휴가 짧은 설정에서 기다리는 동안 끊긴 준비용 세션을 다시 연다(판정 대상 세션에는 쓰지 않는다) */
  async open({ fresh = false, keep = !fresh } = {}) {
    this.keep = keep && ['E', 'L'].includes(mode());
    if (!fresh && state.cookies[this.who]) {
      this.cookie = state.cookies[this.who];
      const me = await this.get('/auth/me');
      if (me.status === 200) return (this.me = me.body, this);
    }
    const { email, pw } = cred(this.who);
    let r = await this.login(email, pw);
    if (r.status === 401 && !D[`changed:${this.who}`] && !FIXED[this.who]) {
      r = await this.login(email, env.QA_FIRST_PASSWORD); // 관리자가 만든 사용자: 첫 비밀번호 → 변경
      if (r.status !== 200) throw new Error(`${this.who} 로그인 ${r.status} ${r.code}`);
      this.me = (await this.get('/auth/me')).body;
      await this.must('POST', '/auth/password', { currentPassword: env.QA_FIRST_PASSWORD, newPassword: pw });
      if ((await this.get('/auth/me')).status !== 200) r = await this.login(email, pw);
    }
    if (r.status !== 200) throw new Error(`${this.who} 로그인 ${r.status} ${r.code}`);
    D[`changed:${this.who}`] = true;
    this.me = (await this.get('/auth/me')).body;
    if (!fresh) state.cookies[this.who] = this.cookie;
    save();
    return this;
  }
  async login(email, password) {
    await loginSlot();
    this.cookie = undefined;
    this.me = undefined;
    return this.req('POST', '/auth/login', { email, password });
  }
  get(p, o) { return this.req('GET', p, undefined, undefined, o); }
  post(p, body, v, o) { return this.req('POST', p, body, v, o); }
  put(p, body, v, o) { return this.req('PUT', p, body, v, o); }
  patch(p, body, v, o) { return this.req('PATCH', p, body, v, o); }
  /** 실패하면 멈추는 준비용 호출 */
  async must(m, p, body, v) {
    const r = await this.req(m, p, body, v);
    if (r.status >= 300) throw new Error(`${this.who} ${m} ${p} → ${r.status} ${r.code} ${JSON.stringify(r.body?.errors ?? r.body?.detail)?.slice(0, 300)}`);
    return r.body;
  }
  /** o: { key: 멱등 키, headers: 더할 머리글, csrf: 토큰 바꿔 넣기(null이면 뺌) } */
  async req(m, p, body, version, o = {}) {
    const headers = { Origin: WEB, Accept: 'application/json', ...o.headers };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = body === undefined ? 0 : Buffer.byteLength(JSON.stringify(body));
    if (m === 'GET') delete headers['Content-Length'];
    const csrf = 'csrf' in o ? o.csrf : this.me?.csrfToken;
    if (csrf && m !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (version !== undefined) headers['If-Match'] = `"${version}"`;
    if (m === 'POST' || o.key) headers['Idempotency-Key'] = o.key ?? randomUUID();
    const fin = this.run?.pending?.({ api: this.who, m, p });
    const start = performance.now();
    // 연결을 재사용하지 않는다: SQL을 기다리는 동안(동기 실행) 서버가 유휴 연결을 끊으면 다음 요청이 실패한다
    const { status, headers: hs, text } = await new Promise((ok, no) => {
      const q = http.request(`${API}/api/v1${p}`, { method: m, headers: { ...headers, 'Accept-Encoding': 'identity' }, agent: false }, (x) => {
        const got = [];
        x.on('data', (c) => got.push(c));
        x.on('end', () => ok({ status: x.statusCode, headers: x.headers, text: Buffer.concat(got).toString('utf8') }));
        x.on('error', no);
      });
      q.on('error', no);
      q.end(body === undefined ? undefined : JSON.stringify(body));
    }).finally(() => fin?.());
    const end = performance.now();
    const set = hs['set-cookie'] ?? [];
    if (set.length) this.cookie = /Max-Age=0/i.test(set[0]) ? undefined : set[0].split(';')[0];
    let j;
    try { j = JSON.parse(text); } catch { j = undefined; }
    const h = Object.fromEntries(Object.entries(hs).filter(([k]) => k !== 'set-cookie' && k !== 'connection'));
    if (set.length) h['set-cookie'] = set.map((c) => c.split('=')[0]).join(','); // 값은 남기지 않는다
    const out = { status, code: status >= 400 ? j?.code : undefined, body: j, text, headers: h, etag: h.etag, start, end };
    if (status === 401 && this.keep && !o.retried && !p.startsWith('/auth/')) {
      await this.open({ fresh: true, keep: true });
      return this.req(m, p, body, version, { ...o, retried: true });
    }
    if (this.run) {
      const rec = { api: this.who, m, p, s: status, ms: Math.round(end - start) };
      if (version !== undefined) rec.ifMatch = version;
      if (body !== undefined && !/auth|admin\/users$/.test(p)) rec.body = body;
      if (status >= 400 && j) rec.err = { code: j.code, detail: j.detail, errors: j.errors, traceId: j.traceId };
      if (h['retry-after']) rec.retryAfter = h['retry-after'];
      this.run.log(rec);
      this.run.slow?.(rec);
    }
    return out;
  }
}
/** 로그인하지 않은 호출 */
export const anon = (run) => new Api(run, '(없음)');

// ------------------------------------------------------------------ 판정 도구
/** 시나리오 §2.4-6: traceId·X-Trace-Id·Date를 빼고, Retry-After는 1초 차이까지 같다고 본다. 다른 점의 목록(빈 배열 = 같음) */
export function diff(a, b) {
  const out = [];
  if (a.status !== b.status) out.push(`상태 ${a.status}/${b.status}`);
  // JSON 필드의 순서는 뜻이 없다(저장했다가 돌려주는 응답은 순서가 바뀐다). 이름과 값, 배열의 순서는 모두 비교한다
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
  const body = (x) => { const c = x.body && typeof x.body === 'object' ? { ...x.body } : x.text; if (c && typeof c === 'object') delete c.traceId; return JSON.stringify(canon(c)); };
  if (body(a) !== body(b)) out.push(`본문 ${body(a)?.slice(0, 200)} / ${body(b)?.slice(0, 200)}`);
  for (const k of new Set([...Object.keys(a.headers), ...Object.keys(b.headers)])) {
    if (k === 'x-trace-id' || k === 'date') continue;
    if (k === 'retry-after' && Math.abs(Number(a.headers[k]) - Number(b.headers[k])) <= 1) continue;
    if (a.headers[k] !== b.headers[k]) out.push(`${k}: ${a.headers[k]} / ${b.headers[k]}`);
  }
  return out;
}
/** 시나리오 §2.4-5: 시작·끝이 실제로 겹친 회차만 센다. make(i) → { run:[함수…], check(results) } */
export async function races(r, n, label, make) {
  let got = 0, tried = 0;
  const rows = [];
  while (got < n && tried < n * 4) {
    tried += 1;
    const { run, check } = await make(tried);
    const res = await Promise.all(run.map((f) => f()));
    const over = Math.max(...res.map((x) => x.start)) < Math.min(...res.map((x) => x.end));
    const row = { 회차: tried, 겹침: over, 시각: res.map((x) => [Math.round(x.start), Math.round(x.end)]), 응답: res.map((x) => `${x.status}${x.code ? ` ${x.code}` : ''}`) };
    const five = res.some((x) => x.status >= 500); // 5xx는 겹치지 않은 회차라도 FAIL
    row.확인 = over ? await check(res) : (await check(res), '겹치지 않아 세지 않음');
    rows.push(row);
    if (five) r.ok(false, `${label} ${tried}회차: 5xx`, row);
    if (over) got += 1;
  }
  r.file(`races-${label.replace(/[^\w가-힣]+/g, '_')}.json`, rows);
  if (got < n) r.blocked(`${label}: 겹친 회차 ${got}/${n}`, `${tried}회 시도`);
  const bad = rows.filter((x) => x.겹침 && x.확인 !== true);
  r.ok(got > 0 && bad.length === 0, `${label}: 겹친 ${got}회차 모두 기대와 같음`, bad.length ? bad.slice(0, 3) : { 시도: tried, 겹침: got });
  return rows;
}

// ------------------------------------------------------------------ 업무 호출
export const FAR = '2099-12-31';
export const CLOSE = '2027-03-31';
export const role = async (adm, id) => (await adm.get(`/admin/roles/${id}`)).body;
export const roleByCode = async (adm, code) => (await adm.get('/admin/roles?includeInactive=true')).body.items.find((r) => r.code === code);
export const grantsOf = (r) => Object.fromEntries(r.permissions.filter((x) => x.editable && x.grants.length).map((x) => [x.permission, x.grants.at(-1).scope]));
export const toPerms = (g) => ({ permissions: Object.entries(g).filter(([, s]) => s).map(([permission, scope]) => ({ permission, scope })) });
export const putGrants = (adm, r, g) => adm.put(`/admin/roles/${r.id}/permissions`, toPerms(g), r.version);
export const setGrants = async (adm, id, g) => {
  const x = await putGrants(adm, await role(adm, id), g);
  if (x.status !== 200) throw new Error(`역할 권한 저장 ${x.status} ${JSON.stringify(x.body?.errors)?.slice(0, 300)}`);
  return x;
};
/** 조회 권한을 함께 빠지는 권한과 같이 뺀다: Lead → lead·task·activity, 영업기회 → opportunity·quotation·task·activity·report */
const DEP = { lead: ['lead.', 'task.', 'activity.'], opportunity: ['opportunity.', 'quotation.', 'task.', 'activity.', 'report.'] };
export const without = (g, ...kinds) => Object.fromEntries(Object.entries(g).filter(([p]) => !kinds.some((k) => (DEP[k] ?? [k]).some((d) => (d.endsWith('.') ? p.startsWith(d) : p === d)))));
/** 역할에서 뺀 권한을 읽기와 쓰기로 나눈다(범위를 줄인 것도 뺀 것이다). 15의 규칙: 쓰기만 빠졌으면 ③, 읽기가 하나라도 빠졌으면 내용이 비워지고 미저장 줄(PM 결정 2026-12-28) */
export const lost = (from, to) => { const k = Object.keys(from).filter((p) => from[p] && to[p] !== from[p]), read = (p) => /[.]read$/.test(p); return { 읽기: k.filter(read), 쓰기: k.filter((p) => !read(p)) }; };
export const setRoles = async (adm, id, roles) => adm.put(`/admin/users/${id}/roles`, { roles }, (await adm.get(`/admin/users/${id}`)).body.version);
export async function setActive(adm, id, on) {
  const u = (await adm.get(`/admin/users/${id}`)).body;
  if ((u.status === 'ACTIVE') === on) return { status: 200 };
  return adm.post(`/admin/users/${id}/actions/${on ? 'reactivate' : 'deactivate'}`, on ? undefined : {}, u.version);
}
export const mkOpp = (c, accountId, name, extra = {}) => c.must('POST', '/opportunities', { name, accountId, expectedAmount: { amount: '1000000', currency: 'KRW' }, expectedCloseDate: CLOSE, ...extra });
export const mkLead = (c, companyName, extra = {}) => c.must('POST', '/leads', { companyName, contactName: '송하준', ...extra });
export const mkTask = (c, title, extra) => c.must('POST', '/tasks', { title, dueDate: today(), ...extra });
export const mkNote = (c, body, extra) => c.must('POST', '/activities', { activityType: 'NOTE', body, ...extra });
/** 지금 version으로 행위를 보낸다 */
export async function act(c, p, verb, body, v) {
  return c.post(`${p}/actions/${verb}`, body, v ?? (await c.get(p)).body?.version ?? 1);
}
export const line = (productId, quantity = '2') => ({ productId, quantity, unitPrice: '1000', discountRate: '0' });
export const mkQuote = (c, oppId, productId, contactId, qty) => c.must('POST', '/quotations', { opportunityId: oppId, validUntil: FAR, contactId, lines: [line(productId, qty)] });
export const rev = async (c, qid, n = 1) => (await c.get(`/quotations/${qid}/revisions/${n}`)).body;
export const codeOf = async (c, set) => (await c.get(`/lookups/code-sets/${set}/values`)).body.items.find((x) => !x.requiresNote).id;
export async function closeLead(c, id) {
  const x = await act(c, `/leads/${id}`, 'disqualify', { reasonCode: await codeOf(c, 'DISQUALIFY_REASON') });
  if (x.status !== 200) throw new Error(`부적격 ${x.status} ${x.code}`);
}
export async function closeOpp(c, id) {
  const x = await act(c, `/opportunities/${id}`, 'lose', { lossReasonCode: await codeOf(c, 'LOSS_REASON') });
  if (x.status !== 200) throw new Error(`실패 처리 ${x.status} ${x.code}`);
}
/** 조치 필요로 멈춘 연동 요청 → { id, accountId }. customerErp를 주면 고객 매핑을 먼저 만든다(그때는 매핑이 없는 상품이라야 조치 필요로 남는다) */
export async function actionRequired(R, M, O, name, productId, customerErp) {
  const accountId = (await R.must('POST', '/accounts', { name: `${name} 고객` })).id, con = (await R.must('POST', '/contacts', { accountId, name: '담당' })).id;
  if (customerErp) await O.must('PUT', `/integration/mappings/CUSTOMER/${accountId}`, { erpId: customerErp }, 0);
  const q = await wonQuote(R, M, accountId, con, name, productId);
  for (let i = 0; i < 60; i++) { const it = (await R.get(`/quotations/${q}`)).body.integration; if (it?.status === 'ACTION_REQUIRED') return { id: it.requestId, accountId }; await sleep(500); }
  throw new Error('연동 요청이 조치 필요가 되지 않음');
}
/** 견적 수락까지 진행해 ERP 요청을 만든다 → 견적 id. R 담당, M 승인 */
export async function wonQuote(R, M, accountId, contactId, name, productId) {
  const o = await mkOpp(R, accountId, name, { primaryContactId: contactId });
  const st = (await R.get('/pipeline-stages')).body.items.find((s) => s.stageKey === 'NEGOTIATION').id;
  let x = await act(R, `/opportunities/${o.id}`, 'change-stage', { stageId: st });
  if (x.status !== 200) throw new Error(`단계 이동 ${x.status} ${x.code}`);
  const q = await mkQuote(R, o.id, productId, contactId);
  for (const [c, v] of [[R, 'submit'], [M, 'approve'], [R, 'send'], [R, 'accept']]) {
    const now = await rev(R, q.id);
    const b = v === 'send' ? {} : v === 'accept' ? { contactId, channel: 'EMAIL', customerAcceptedAt: new Date(Date.parse(now.sentAt) + 1).toISOString(), evidenceRef: 'QA7-EVID' } : undefined;
    if (v === 'accept') await sleep(50);
    x = await c.post(`/quotations/${q.id}/revisions/1/actions/${v}`, b, now.version);
    if (x.status !== 200) throw new Error(`${v} ${x.status} ${x.code} ${JSON.stringify(x.body?.errors)}`);
  }
  return q.id;
}
export const audits = async (adm, since, q = '') => {
  const out = [];
  let cur = '';
  do {
    const b = (await adm.get(`/audit-logs?limit=100&occurredAt[gte]=${encodeURIComponent(since)}${q}${cur && `&cursor=${encodeURIComponent(cur)}`}`)).body;
    out.push(...b.items);
    cur = b.nextCursor ?? '';
  } while (cur);
  return out;
};
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

// ------------------------------------------------------------------ 화면
/** 보이는 글(가린 화면은 visibility:hidden이라 들어오지 않는다) */
export const textOf = (p) => p.evaluate(() => (getComputedStyle(document.documentElement).display === 'none' ? '' : document.body.innerText));
export const inputsOf = (p) => p.evaluate(() => [...document.querySelectorAll('input,textarea')].map((i) => i.value));
export async function go(p, to) {
  await p.goto(`${BASE}${to}`);
  await p.waitForLoadState('networkidle');
}
/** 창 복귀만 했을 때 화면이 권한 변경을 알게 됐는가(내 정보를 다시 읽음, 또는 403), 상세를 새로 200으로 받았는가, 읽기 권한이 빠진 값(관련 건수)이 남았는가. PM 결정 2026-12-28: 모르고, 보이는 값의 읽기 권한이 모두 그대로면 입력이 남아도 관찰 */
export const aware = async (p, t, detail) => { const g = p.seen.filter((x) => x.at >= t); return { '권한 변경을 앎': g.some((x) => x.s === 403 || (x.p === '/auth/me' && x.s === 200)), '상세 200': g.some((x) => x.m === 'GET' && x.s === 200 && new RegExp(`^/${detail}/[0-9a-f-]+$`).test(x.p.split('?')[0])), '빠진 권한의 값(활동 건수)': /활동\s*\d+/.test(await textOf(p)) }; };
export const pathOf = (p) => { const u = new URL(p.url()); return decodeURIComponent(u.pathname + u.search); };
export const refocus = (p) => p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); window.dispatchEvent(new Event('focus')); });
export async function fillLogin(root, who, password) {
  const { email, pw: ok } = cred(who);
  await root.getByLabel('이메일').fill(email);
  await root.getByLabel('비밀번호').fill(password ?? ok);
}
export async function uiLogin(p, who, { goto = true } = {}) {
  p.who = who;
  if (goto) await p.goto(`${BASE}/login`);
  await p.getByLabel('이메일').waitFor();
  await fillLogin(p, who);
  await loginSlot();
  await p.getByRole('button', { name: '로그인', exact: true }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.waitForLoadState('networkidle');
}
/** 붙잡기 손잡이(serve.mjs) */
export const knob = async (q) => (await fetch(`${WEB}/__qa${q}`)).json();
export const hold = async (o) => {
  const { id } = await knob(`/hold?${new URLSearchParams(o)}`);
  return {
    async held(n = 1, ms = 15000) {
      for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) if ((await knob('/holds')).find((x) => x.id === id)?.held >= n) return true;
      return false;
    },
    release: () => knob(`/release?id=${id}`),
  };
};
