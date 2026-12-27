/* global document, getComputedStyle */
// 비활성(`:disabled`·`aria-disabled`) 버튼·메뉴 항목·링크 버튼의 표시 확인 — 화면 점검 공통 도우미.
// 각 요소를 복제해 비활성 속성만 뗀 '같은 종류의 활성 상태'와 계산된 글자색·테두리색을 비교하고, 비활성 토큰 값과 같은지 본다.

export function disabledStylesInPage() {
  const out = { kinds: [], problems: [] };
  for (const el of document.querySelectorAll('.p-btn, .p-menu-item, button.p-link')) {
    if (!el.matches(':disabled, [aria-disabled="true"]') || el.getClientRects().length === 0) continue;
    const has = (c) => el.classList.contains(c);
    const base = has('p-btn') ? 'btn' : has('p-menu-item') ? 'menu' : 'link';
    const variant = ['primary', 'strong', 'outline', 'tint', 'ghost', 'danger'].find(has) ?? 'plain';
    const kind = `${base}.${variant}`;
    out.kinds.push(kind);

    const token = (name) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${name})`;
      el.parentElement.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const twin = el.cloneNode(true);
    twin.removeAttribute('disabled');
    twin.removeAttribute('aria-disabled');
    el.after(twin);
    const on = getComputedStyle(twin);
    const off = getComputedStyle(el);
    // 저장 중·미입력의 Primary(`:disabled`)는 스킬 원본의 전용 표현(흐린 Primary 바탕·테두리)
    const skillPrimary = el.matches(':disabled') && (has('primary') || has('strong'));
    const text = token(skillPrimary || base !== 'btn' ? '--p-text-2' : '--p-text-3');
    const name = `${kind} "${el.textContent.trim().slice(0, 20)}"`;
    const expect = (what, actual, wanted) => {
      if (actual !== wanted) out.problems.push(`${name} ${what} ${actual} (기대 ${wanted})`);
    };
    expect('글자색', off.color, text);
    if (on.color === off.color) out.problems.push(`${name} 글자색이 활성과 같음 ${off.color}`);
    if (base === 'btn') {
      const border = has('ghost') || has('tint') ? 'rgba(0, 0, 0, 0)' : token(skillPrimary ? '--p-primary-disabled' : '--p-line');
      expect('테두리색', off.borderTopColor, border);
    }
    if (base === 'menu' && has('danger')) expect('⚠ 색', getComputedStyle(el, '::before').color, text);
    twin.remove();
  }
  return out;
}

/** 화면의 비활성 요소를 확인한다. `required`의 종류(`btn.primary`·`menu.danger` …)가 화면에 없으면 그것도 실패다 */
export async function checkDisabled(page, label, fail, required = []) {
  const { kinds, problems } = await page.evaluate(disabledStylesInPage);
  for (const p of problems) fail(`비활성 표시 ${label}: ${p}`);
  for (const k of required) if (!kinds.includes(k)) fail(`비활성 표시 ${label}: ${k} 요소가 화면에 없음`);
  return kinds;
}
