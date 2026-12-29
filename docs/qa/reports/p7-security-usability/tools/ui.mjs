// 화면 시나리오(01~05, 15)가 함께 쓰는 동작
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BASE, D, ENGINE, INST, fillLogin, go, loginSlot, sleep, sql, wsl, wslPath } from './lib.mjs';
import { probe } from './probe.mjs';
import { S, dialog, userButton } from './selectors.mjs';

/** 이전·새 사용자 표시말. 같은 기업이면 기업 이름을 쓸 수 없어 서로 볼 수 없는 레코드와 사용자 이름으로 가른다 */
export const WORDS = {
  company: { old: ['QA7A'], neu: ['QA7B'] },
  sameCompany: { old: ['엠기회', '엠고객', 'QA7A 매니저'], neu: ['하나기회', '하나고객', 'QA7A 담당하나'] },
};
export const watch = (w) => [probe, w];
/** storage 이벤트가 앱에 가지 않게 막는다(P7-QA-01 4단계). probe 뒤에 등록해야 관찰은 남는다 */
export const muteStorage = [() => addEventListener('storage', (e) => e.stopImmediatePropagation(), true)];

export const editOpp = async (p, id, value) => {
  await go(p, `/opportunities/${id}`);
  await p.locator(S.update).first().click();
  await dialog(p).getByLabel('기회명').fill(value);
};
/** 입력이 없던 화면으로 연다: 유휴를 가득 채운 뒤, 제품이 "스스로 다시 연 문서"에 쓰는 표시를 두고 연다(문서를 여는 것도 입력으로 치므로).
 *  유휴 2분에서는 최근 5분 안의 입력이 있으면 세션이 계속 늘어난다(설계 §2-9). 연장 규칙 자체는 05의 3·4가 실제 입력으로 본다 */
export async function quietGo(p, to) {
  if (p.url() === 'about:blank') await go(p, '/'); // 빈 탭에서는 상대 주소 요청이 안 된다
  await p.evaluate(async () => { await fetch('/api/v1/auth/me'); try { sessionStorage.setItem('chz-crm-reopened', '1'); } catch { /* 저장소가 막힘 */ } });
  await go(p, to);
}
/** 칸의 값을 바꾸되 input·누르기·키 이벤트를 내지 않는다(React는 change로도 받는다) */
export const quietSet = (loc, value) => loc.evaluate((el, v) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); }, value);
export const quietEdit = async (p, id, value, { visit = true } = {}) => {
  if (visit) await quietGo(p, `/opportunities/${id}`);
  await p.locator(S.update).first().evaluate((b) => b.click());
  await quietSet(dialog(p).getByLabel('기회명'), value);
};
/** Ctrl+F 대신: 문서 처음부터 문자열을 찾는다 */
export const FIND = `(w) => { getSelection().removeAllRanges(); const y = window.find(w, true, false, true); getSelection().removeAllRanges(); return y; }`;
export const findText = (p, w) => p.evaluate(`(${FIND})(${JSON.stringify(w)})`);
/** 화면 낭독기 대신: 접근성 트리의 글자. Playwright의 ariaSnapshot과, Chromium이면 브라우저가 낭독기에 주는 트리(CDP)까지 */
export async function axText(p) {
  const out = { aria: await p.locator('body').ariaSnapshot() };
  if (ENGINE === 'chromium') {
    const c = await p.context().newCDPSession(p);
    const { nodes } = await c.send('Accessibility.getFullAXTree');
    await c.detach();
    out.cdp = nodes.filter((n) => !n.ignored).map((n) => [n.role?.value, n.name?.value, n.value?.value].filter((x) => x !== undefined && x !== '').join(' ')).join('\n');
  }
  return out;
}
/** 화면 그림들이 기준 그림과 얼마나 다른가(0 = 같음). jpeg base64 */
export async function compare(browser, ref, list) {
  const c = await browser.newContext(), t = await c.newPage();
  const out = await t.evaluate(async ({ ref, list }) => {
    const px = async (b) => { const i = new Image(); i.src = `data:image/jpeg;base64,${b}`; await i.decode(); const v = document.createElement('canvas'); v.width = 288; v.height = 190; const g = v.getContext('2d', { willReadFrequently: true }); g.drawImage(i, 0, 0, 288, 190); return g.getImageData(0, 0, 288, 190).data; };
    const a = await px(ref), out = [];
    for (const b of list) { const d = await px(b); let s = 0; for (let i = 0; i < d.length; i += 4) s += Math.abs(d[i] - a[i]); out.push(+(s / (d.length / 4)).toFixed(2)); }
    return out;
  }, { ref, list });
  await c.close();
  return out;
}
export const saveDialog = (p, o) => dialog(p).locator('button[type="submit"]').first().click(o);
/** 화면이 말하는 사용자: 사용자 메뉴의 이름, 없으면 로그인 화면 */
export async function shownUser(p) {
  if (new URL(p.url()).pathname.startsWith('/login')) return '(로그인 화면)';
  if (await p.locator(S.expiredForm).count()) return '(가림+로그인 창)';
  const a = await userButton(p).getAttribute('aria-label', { timeout: 3000 }).catch(() => null);
  return a?.replace(/^사용자 메뉴:?\s*/, '').replace(/\s*\(.*$/, '') ?? '(없음)';
}
/** 서버가 말하는 사용자(유휴를 늘리지 않는다) */
export const serverUser = (p) => p.evaluate(async () => { const x = await fetch('/api/v1/auth/me', { headers: { 'X-Background-Request': '1' } }); return x.ok ? (await x.json()).user.displayName ?? '?' : `(${x.status})`; });
export async function waitFor(fn, ms = 15000, step = 100) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(step)) { const v = await fn(); if (v) return v; }
  return null;
}
/** 가려진 로그인 창에서 로그인 */
export async function loginInForm(p, who, password) {
  const f = p.locator(S.expiredForm);
  await fillLogin(f, who, password);
  await loginSlot();
  p.who = who;
  await f.locator('[data-action="submit"]').click();
}
/** 이 브라우저 저장소의 세션 행을 찾는 해시(쿠키 값은 밖으로 내지 않는다) */
const hashOf = async (p) => { const c = (await p.context().cookies()).find((x) => x.name === 'crm_session'); return c && createHash('sha256').update(c.value).digest('hex'); };
export const cookieMark = async (p) => (await hashOf(p))?.slice(0, 8) ?? '(없음)';
/** 세션의 만료 시각(ms, DB 시계)과 남은 초 */
export const sess = async (p) => sessBy(await hashOf(p));
/** 지금 세션을 만료 뒤에도 읽는 함수(만료되면 화면이 쿠키를 지워 sess로는 못 찾는다) */
export const track = async (p) => { const h = await hashOf(p); return () => sessBy(h); };
/** 쿠키 값("이름=값")으로 찾는 세션 */
export const sessOf = (cookie) => sessBy(createHash('sha256').update(cookie.slice(cookie.indexOf('=') + 1)).digest('hex'));
function sessBy(h) {
  const [idle, abs, left, absLeft, revoked, id, created, span, createdText, absText, idleText] = sql(`SELECT round(extract(epoch FROM idle_expires_at)*1000), round(extract(epoch FROM absolute_expires_at)*1000), extract(epoch FROM idle_expires_at - clock_timestamp()), extract(epoch FROM absolute_expires_at - clock_timestamp()), revoked_at IS NOT NULL, id, extract(epoch FROM created_at)*1000, extract(epoch FROM absolute_expires_at - created_at), created_at, absolute_expires_at, idle_expires_at FROM user_session WHERE token_hash = '${h}'`)[0] ?? [];
  return { idle: Number(idle), abs: Number(abs), left: Number(left), absLeft: Number(absLeft), revoked, id, created: Number(created), span, createdText, absText, idleText };
}
/** DB 시계 - PC 시계(ms). psql 하나를 띄워 두고 왕복이 가장 짧은 측정값과 그 오차를 쓴다 */
export async function clockOffset() {
  const c = spawn('wsl', ['-u', 'root', '--', 'env', `QA_INST=${INST}`, 'bash', wslPath(fileURLToPath(new URL('./sql.sh', import.meta.url))), 'ro'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  let got, best = { err: Infinity };
  c.stdout.on('data', (d) => got?.(Number(String(d).trim())));
  try {
    for (let i = 0; i < 8; i++) {
      const a = Date.now();
      const t = await Promise.race([new Promise((ok) => { got = ok; c.stdin.write('SELECT round(extract(epoch FROM clock_timestamp())*1000);\n'); }), sleep(15000).then(() => { throw new Error('DB 시계를 읽지 못함'); })]);
      const b = Date.now();
      if ((b - a) / 2 < best.err) best = { offset: Math.round(t - (a + b) / 2), err: (b - a) / 2 };
    }
  } finally { c.stdin.end(); }
  return best;
}
/** 서버(DB)에서만 그 사용자의 세션을 끝낸다 — 브라우저 쿠키는 그대로(02·04가 허용된 곳) */
export const endSession = (r, who) => r.sqlw(`UPDATE user_session SET last_seen_at = last_seen_at - interval '1 day', idle_expires_at = clock_timestamp() - interval '1 minute' WHERE revoked_at IS NULL AND user_id = ${`'${D[`u:${who}`]}'`}`);
/** 문서(새로 읽기)마다 /auth/me를 몇 번 읽었나 */
export const mePerDoc = (p, since) => {
  const d = p.docs.filter((x) => x >= since);
  return [since, ...d].map((t, i, a) => p.sent.filter((s) => s.p === '/auth/me' && s.at >= t && s.at < (a[i + 1] ?? Infinity)).length);
};
/** QA2-P7-02: 화면 하나가 /auth/me를 몰아 보낸 묶음(0.4초 안에 이어진 5번 이상). from~to(PC 시계 ms) 사이만 */
export function meBursts(p, from = 0, to = Infinity) {
  const out = [];
  let run = [];
  const end = () => { if (run.length >= 5) out.push({ 횟수: run.length, ms: run.at(-1) - run[0], 시작: new Date(run[0]).toISOString() }); run = []; };
  for (const x of p.sent.filter((y) => y.p === '/auth/me' && y.at >= from && y.at <= to)) { if (run.length && x.at - run.at(-1) > 400) end(); run.push(x.at); }
  end();
  return out;
}
/** 접힌 메뉴 묶음을 모두 편다(누를 때마다 목록이 줄어드므로 첫 항목부터) */
export async function openMenus(p) {
  const g = p.locator('nav button[aria-expanded="false"]');
  for (let i = 0; i < 8 && (await g.count()); i++) await g.first().click();
}
export const writes = (p, since) => p.sent.filter((x) => x.at >= since && x.m !== 'GET' && !x.p.startsWith('/auth/')).map((x) => `${x.m} ${x.p}`);
export { BASE, wsl };
