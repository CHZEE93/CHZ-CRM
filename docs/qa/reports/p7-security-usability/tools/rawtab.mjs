// 실제로 숨는 탭(P7-QA-03 2단계). Playwright가 연 탭은 뒤에 두어도 document.hidden이 바뀌지 않아(포커스 흉내를 켠다)
// 같은 Chromium을 직접 띄우고 CDP로만 조작한다. 창 하나에 앞 탭(빈 화면)과 시험 탭들을 두고 탭을 바꿔 숨기고 보인다.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pw, sleep } from './lib.mjs';

export async function rawBrowser() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'qa7-raw-'));
  // 다른 창에 덮이는 것은 숨김으로 치지 않게 하고(탭 전환만 본다), 숨은 탭의 타이머 늦춤은 브라우저 기본값 그대로 둔다
  const ch = spawn(pw().chromium.executablePath(), ['--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-features=CalculateNativeWinOcclusion', '--lang=ko-KR', '--window-size=1300,900', 'about:blank'], { stdio: 'ignore' });
  let at;
  for (let i = 0; i < 80 && !at; i++) { await sleep(250); try { at = readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').trim().split('\n'); } catch { /* 아직 */ } }
  if (!at) { ch.kill(); throw new Error('브라우저가 뜨지 않음'); }
  const ws = new WebSocket(`ws://127.0.0.1:${at[0]}${at[1]}`), wait = new Map(), on = new Map();
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0;
  ws.onmessage = (m) => {
    const j = JSON.parse(m.data);
    if (!j.id) return on.get(j.sessionId)?.(j.method, j.params);
    const [ok, no] = wait.get(j.id);
    wait.delete(j.id);
    if (j.error) no(new Error(j.error.message)); else ok(j.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++n, [ok, no]); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  const front = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'page').targetId;
  return {
    /** init: 문서마다 먼저 돌 [함수, 인자]. cookie: { name, value, url } */
    async tab(init, cookie) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const t = { frames: [], shots: [], cdp: (m, p) => send(m, p, sessionId) };
      on.set(sessionId, (m, p) => {
        if (m === 'Runtime.consoleAPICalled') { const s = p.args[0]?.value; if (typeof s === 'string' && s.startsWith('QAF')) t.frames.push(JSON.parse(s.slice(3))); }
        if (m === 'Page.screencastFrame') { t.shots.push({ at: p.metadata.timestamp * 1000, data: p.data }); t.cdp('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); }
      });
      for (const d of ['Page', 'Runtime', 'Network']) await t.cdp(`${d}.enable`);
      await t.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${init[0]})(${JSON.stringify(init[1])})` });
      await t.cdp('Network.setCookie', { ...cookie, httpOnly: true, secure: true });
      t.eval = async (fn, a) => {
        const x = await t.cdp('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(a) ?? ''})`, awaitPromise: true, returnByValue: true });
        if (x.exceptionDetails) throw new Error(x.exceptionDetails.exception?.description ?? x.exceptionDetails.text);
        return x.result.value;
      };
      t.until = async (fn, a, ms = 15000) => { for (const s = Date.now(); Date.now() - s < ms; await sleep(100)) { const v = await t.eval(fn, a).catch(() => null); if (v) return v; } throw new Error('화면을 기다리다 시간 초과'); };
      t.goto = (url) => t.cdp('Page.navigate', { url });
      t.show = () => send('Target.activateTarget', { targetId });
      return t;
    },
    hideAll: () => send('Target.activateTarget', { targetId: front }),
    async close() {
      await send('Browser.close').catch(() => {});
      ws.close();
      for (let i = 0; i < 40 && ch.exitCode === null; i++) await sleep(100);
      if (ch.exitCode === null) ch.kill();
      await sleep(500);
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* 잠긴 파일은 임시 폴더에 남는다 */ }
    },
  };
}
