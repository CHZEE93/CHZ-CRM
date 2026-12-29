// @vitest-environment node
/**
 * HTML 응답은 `Cache-Control: no-store` — 뒤로 가기 캐시에 A의 화면이 남지 않게 한다(QA2-P6-06).
 * vite.config.ts 그대로 개발 서버와 preview를 띄워 실제 응답 헤더를 본다.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, preview } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const PAGES = ['/', '/opportunities', '/opportunities/op-1?tab=x', '/index.html'];
const open: (() => Promise<unknown>)[] = [];
const bases: Record<string, string> = {};
let dist = '';

// `localhost`가 아니라 서버가 실제로 붙은 주소로 접속한다. 한쪽(`::1`)에만 붙는데 `localhost`로 접속하면, 부하로 그 시도가
// 자동 선택 시간(250ms)을 넘길 때 다른 쪽(`127.0.0.1`)으로 넘어가 거절된다
const at = (address: unknown) => {
  const { address: host, family, port } = address as AddressInfo;
  return `http://${family === 'IPv6' ? `[${host}]` : host}:${port}`;
};

beforeAll(async () => {
  dist = mkdtempSync(path.join(tmpdir(), 'chz-no-store-'));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(path.join(dist, 'assets/a.js'), 'export {};');

  const dev = await createServer({ root, logLevel: 'silent', server: { port: 0, host: 'localhost', watch: null }, optimizeDeps: { noDiscovery: true } });
  await dev.listen();
  open.push(() => dev.close());
  bases.dev = at(dev.httpServer!.address());

  const built = await preview({ root, logLevel: 'silent', build: { outDir: dist }, preview: { port: 0, host: 'localhost', open: false } });
  open.push(() => built.close());
  bases.preview = at(built.httpServer.address());
}, 60_000);

afterAll(async () => {
  await Promise.all(open.map((close) => close()));
  rmSync(dist, { recursive: true, force: true });
});

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers: { accept: 'text/html', ...headers } });

describe.each(['dev', 'preview'])('%s 서버', (name) => {
  it.each(PAGES)('%s의 HTML은 no-store다', async (page) => {
    const res = await get(bases[name] + page);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('전에 받아 둔 사본이 있어도 304로 옛 헤더를 이어 쓰지 않는다', async () => {
    const etag = (await get(`${bases[name]}/`)).headers.get('etag');
    const res = await get(`${bases[name]}/`, etag ? { 'if-none-match': etag } : {});
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

it('HTML이 아닌 응답의 캐시 설정은 바꾸지 않는다', async () => {
  const res = await fetch(`${bases.preview}/assets/a.js`);
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).not.toBe('no-store');
});
