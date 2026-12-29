// WebKit용 https 앞단: https://localhost:5862 → 5861 (자체 서명, Origin만 바꾼다). 인자: key.pem·cert.pem 폴더
import https from 'node:https';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { I } from './inst.mjs';
const D = process.argv[2];
https.createServer({ key: readFileSync(`${D}/key.pem`), cert: readFileSync(`${D}/cert.pem`) }, (q, s) => {
  const headers = { ...q.headers };
  if (headers.origin) headers.origin = `http://localhost:${I.web}`;
  delete headers.referer;
  const up = http.request({ host: 'localhost', port: I.web, method: q.method, path: q.url, headers }, (r) => {
    s.writeHead(r.statusCode, r.headers);
    r.pipe(s);
  });
  up.on('error', () => {
    s.writeHead(502);
    s.end();
  });
  q.pipe(up);
}).listen(I.tls, 'localhost', () => console.log(`tls pid=${process.pid} https://localhost:${I.tls}`));
