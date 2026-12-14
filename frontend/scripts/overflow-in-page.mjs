/* global document, getComputedStyle */
// 좁은 폭 본문 넘침 측정 도우미 (P5-01) — page.evaluate(overflowInPage)로 쓴다.
// 문서 전체(documentElement)와 본문(main.p-body) 둘 다 scrollWidth > clientWidth인지 재고,
// 표 스크롤 영역(overflow-x auto/scroll/hidden) 밖에서 본문 오른쪽 끝을 넘는 요소를 최대 5개 돌려준다.
export function overflowInPage() {
  const de = document.documentElement;
  const main = document.querySelector('main.p-body');
  const out = { doc: de.scrollWidth - de.clientWidth, body: 0, offenders: [] };
  if (!main) return out;
  out.body = main.scrollWidth - main.clientWidth;
  const limit = main.getBoundingClientRect().right + 1;
  const clips = (el) => {
    for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true;
    }
    return false;
  };
  for (const el of main.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.right <= limit || clips(el)) continue;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    out.offenders.push(`${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} w${Math.round(r.width)} +${Math.round(r.right - limit + 1)}`);
    if (out.offenders.length >= 5) break;
  }
  return out;
}

/** page 한 장의 넘침 여부(문서 또는 본문). 넘치면 요소 목록을 표준 오류로 남겨 점검 실패 때 바로 보인다 */
export async function hasOverflow(page) {
  const o = await page.evaluate(overflowInPage);
  const h = o.doc > 0 || o.body > 0;
  if (h) console.error(`[overflow] ${page.url()} 문서 +${o.doc}px, 본문 +${o.body}px — ${o.offenders.join(', ')}`);
  return h;
}
