// 판정용 정적 서버: 운영 빌드($QA_DIST)를 http://localhost:5861(qa2b는 5871)로 내고 /api 를 그 환경의 api로 넘긴다. HTML은 no-store(시나리오 §2.4-3).
// 손잡이(모두 GET, JSON 응답)
//   /__qa?delay=ms&cache=값            HTML 지연·Cache-Control
//   /__qa/hold?tab=&m=&p=정규식&when=req|res&n=1   API 요청(req: 보내기 전) 또는 응답(res: 받은 뒤)을 붙잡는다 → {id}
//   /__qa/holds                        붙잡은 수   /__qa/release?id=  풀기(규칙도 지움)   /__qa/reset
// 탭 구분은 화면이 붙인 x-qa-tab 머리글로 한다(제품에는 넘기지 않는다).
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { I, ROOT } from './inst.mjs';

const DIST = path.resolve(process.env.QA_DIST ?? path.join(process.env.QA_SRC ?? ROOT, 'frontend/dist'));
const API_PORT = Number(process.env.QA_API_PORT ?? I.api);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
const html = { delay: 0, cache: process.env.QA_HTML_CACHE ?? 'no-store', dist: DIST };
let rules = [], seq = 0;
const agent = new http.Agent({ keepAlive: false, maxSockets: 64 }); // 끊긴 유휴 연결을 다시 쓰면 502가 나 판정이 틀어진다

/** 규칙에 걸리면 풀릴 때까지 기다린다 */
const gate = (when, tab, method, url) => {
  const r = rules.find((x) => x.when === when && x.left > 0 && (!x.tab || x.tab === tab) && (!x.m || x.m === method) && x.p.test(url));
  if (!r) return null;
  r.left -= 1;
  r.held += 1;
  return new Promise((go) => r.go.push(go));
};
const release = (r) => {
  r.left = 0;
  for (const f of r.go.splice(0)) f();
};
function knob(req, res) {
  const u = new URL(req.url, 'http://x'), q = u.searchParams;
  let out = html;
  if (u.pathname === '/__qa/hold') {
    const r = { id: String(++seq), when: q.get('when') ?? 'res', tab: q.get('tab'), m: q.get('m'), p: new RegExp(q.get('p') ?? '.'), left: Number(q.get('n') ?? 1), held: 0, go: [] };
    rules.push(r);
    out = { id: r.id };
  } else if (u.pathname === '/__qa/holds') out = rules.map((r) => ({ id: r.id, held: r.held, waiting: r.go.length, left: r.left }));
  else if (u.pathname === '/__qa/release') {
    const r = rules.find((x) => x.id === q.get('id'));
    out = { released: r?.go.length ?? 0 };
    if (r) release(r);
    rules = rules.filter((x) => x !== r);
  } else if (u.pathname === '/__qa/reset') {
    rules.forEach(release);
    rules = [];
    html.delay = 0;
  } else {
    if (q.has('delay')) html.delay = Number(q.get('delay'));
    if (q.has('cache')) html.cache = q.get('cache');
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(out));
}
http.createServer(async (req, res) => {
  if (req.url.startsWith('/__qa')) return knob(req, res);
  if (req.url.startsWith('/api/')) {
    const { 'x-qa-tab': tab, ...headers } = req.headers;
    const body = [];
    for await (const c of req) body.push(c);
    await gate('req', tab, req.method, req.url);
    const up = http.request({ host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers, agent }, (r) => {
      const got = [];
      r.on('data', (c) => got.push(c));
      r.on('end', async () => {
        await gate('res', tab, req.method, req.url);
        res.writeHead(r.statusCode, r.headers);
        res.end(Buffer.concat(got));
      });
    });
    up.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(e.message));
    });
    up.end(Buffer.concat(body));
    return;
  }
  const p = path.join(DIST, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = p.startsWith(DIST) && existsSync(p) && statSync(p).isFile() ? p : path.join(DIST, 'index.html');
  const page = file.endsWith('.html');
  const send = () => {
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': page ? html.cache : 'no-store' });
    createReadStream(file).pipe(res);
  };
  if (page && html.delay) setTimeout(send, html.delay);
  else send();
}).listen(Number(I.web), 'localhost', () => console.log(`serve pid=${process.pid} dist=${DIST}`));
