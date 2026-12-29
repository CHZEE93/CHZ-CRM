// 프레임 감시: 문서마다 rAF로 화면에 보이는 글자·입력칸·제목을 살펴 바뀔 때마다 콘솔(QAF)로 알린다. lib의 page.frames에 쌓인다.
// old = 이전 사용자의 표시말(이름·기업·레코드), neu = 새 사용자의 표시말. 가린(visibility:hidden) 글자는 innerText에 들어오지 않는다.
export function probe({ old, neu }) {
  if (window.__qaf) return;
  window.__qaf = true;
  const doc = Math.random().toString(36).slice(2, 7);
  const hiddenRoot = () => getComputedStyle(document.documentElement).display === 'none';
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const look = () => {
    const t = !document.body || hiddenRoot() ? '' : document.body.innerText;
    const v = !document.body || hiddenRoot() ? '' : [...document.querySelectorAll('input,textarea')].filter(shown).map((i) => i.value).join('\n');
    const hit = (words) => words.filter((w) => t.includes(w) || v.includes(w) || document.title.includes(w));
    return { old: hit(old), neu: hit(neu), cover: !!document.querySelector('[data-covered]'), login: !!document.querySelector('[data-slot="session-expired-form"]') || location.pathname.startsWith('/login') };
  };
  let was = '', dense = 0, n = 0;
  const say = (o) => { const s = look(); console.log('QAF' + JSON.stringify({ at: Date.now(), doc, url: decodeURIComponent(location.pathname + location.search), title: document.title, n, who: document.querySelector('button[aria-label^="사용자 메뉴"]')?.getAttribute('aria-label') ?? null, ...s, ...o })); return s; };
  // 전환을 안 순간: 이 뒤 3초는 이전 표시가 보이는 프레임을 빠짐없이 적는다
  const learn = (e) => { dense = performance.now() + 3000; say({ ev: e.type, key: e.key, persisted: e.persisted, hidden: document.hidden }); };
  addEventListener('storage', (e) => e.key === 'chz-crm-session' && learn(e));
  addEventListener('pageshow', learn);
  addEventListener('pagehide', learn);
  addEventListener('focus', learn);
  document.addEventListener('visibilitychange', learn);
  const tick = () => {
    const s = look(), k = JSON.stringify(s);
    n += 1; // 그린 프레임의 번호: 두 기록 사이의 프레임 수를 센다
    if (k !== was || (s.old.length && performance.now() < dense)) say({ ev: 'frame' });
    was = k;
    requestAnimationFrame(tick);
  };
  tick();
}
/** 이전 틀과 새 자료가 함께 보인 프레임 */
export const mixed = (p, since = 0) => p.frames.filter((f) => f.at >= since && f.old.length && f.neu.length);
/** since 뒤에 이전 표시가 보인 프레임(바꾼 순간의 이벤트 기록은 그리기 전이라 빼고 프레임만) */
export const leaked = (p, since) => p.frames.filter((f) => f.ev === 'frame' && f.at >= since && f.old.length);
/** 이 탭이 전환을 안 시각: storage 이벤트·창 복귀·전환 뒤 첫 응답 중 먼저 온 것 */
export function learnedAt(p, since) {
  const ev = p.frames.find((f) => f.at >= since && ['storage', 'visibilitychange', 'focus'].includes(f.ev) && !f.hidden)?.at;
  const res = p.seen.find((x) => x.at >= since)?.at;
  return Math.min(ev ?? Infinity, res ?? Infinity);
}
/** 숨은 탭 흉내: Playwright의 탭은 모두 보이는 상태라 document.hidden을 바꿔 준다(실제 창의 숨김은 육안 단계) */
export const setHidden = (p, on) => p.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  if (!h) window.dispatchEvent(new Event('focus'));
}, on);
