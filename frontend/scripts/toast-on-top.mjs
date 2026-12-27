/* global document, getComputedStyle */
// 알림(토스트)이 화면 요소에 가려지지 않는지 — 720px 미만 두 폭에서 잰다(표의 고정 첫 열·고정 머리, 열린 창의 가림막 포함).
// 토스트의 라이브 영역(늘 DOM에 있음)에 점검용 토스트를 하나 넣고, 토스트 위의 점에서 맨 위 요소가 그 토스트인지 본다.
// 긴 문구라 화면 폭을 거의 채워 고정 첫 열과 겹친다. 넣은 요소는 재고 나서 지우고 폭은 원래대로 돌린다.

export const TOAST_PROBE_WIDTHS = [719, 390];
const PROBE_TEXT = '점검용 알림입니다. 표의 고정 열과 겹치도록 화면 폭을 채우는 긴 문구를 씁니다. 좁은 폭과 넓은 폭 모두에서 두 줄 이상이 되게 한 번 더 늘립니다. 저장했습니다.';

function probeInPage(text) {
  const live = document.querySelector('[data-state-region="toast"]');
  if (!live) return { error: '토스트 라이브 영역이 없음' };
  const toast = document.createElement('div');
  toast.className = 'p-toast';
  toast.textContent = text;
  live.append(toast);
  const box = toast.getBoundingClientRect();
  const y = box.top + box.height / 2;
  const points = [{ what: '가운데', x: box.left + box.width / 2, y }];
  // 고정 첫 열(머리 포함)과 겹치는 곳
  let sticky = false;
  // 스크롤 영역 밖으로 잘린 칸은 겹침이 아니다 — 토스트를 잠깐 숨겼을 때 그 점에 실제로 그 칸이 보여야 한다
  toast.style.visibility = 'hidden';
  for (const cell of document.querySelectorAll('.p-table td:first-child, .p-table th:first-child')) {
    if (getComputedStyle(cell).position !== 'sticky') continue;
    const r = cell.getBoundingClientRect();
    const left = Math.max(r.left, box.left + 8);
    const right = Math.min(r.right, box.right - 8);
    const top = Math.max(r.top, box.top + 4);
    const bottom = Math.min(r.bottom, box.bottom - 4);
    if (left >= right || top >= bottom) continue;
    const px = (left + right) / 2;
    const py = (top + bottom) / 2;
    if (!cell.contains(document.elementFromPoint(px, py))) continue;
    points.push({ what: '고정 첫 열 위', x: px, y: py });
    sticky = true;
    break;
  }
  toast.style.visibility = '';
  const covered = points
    .map((p) => ({ ...p, top: document.elementFromPoint(p.x, p.y) }))
    .filter((p) => !toast.contains(p.top))
    .map((p) => `${p.what}(${Math.round(p.x)},${Math.round(p.y)})의 맨 위 요소가 ${p.top ? `${p.top.tagName.toLowerCase()}.${String(p.top.className).split(' ')[0]}` : '없음'}`);
  toast.remove();
  return { covered, sticky };
}

/**
 * `sticky: true`면 고정 첫 열과 겹치는 자리가 실제로 있어야 한다(겹침이 없으면 확인이 비어 있는 것).
 * `height`: 행이 적은 표는 창 높이를 줄여 토스트 자리(아래쪽)까지 표가 오게 한다.
 */
export async function checkToastOnTop(page, label, fail, { sticky = false, height } = {}) {
  const size = page.viewportSize();
  for (const width of TOAST_PROBE_WIDTHS) {
    await page.setViewportSize({ width, height: height ?? size.height });
    const r = await page.evaluate(probeInPage, PROBE_TEXT);
    if (r.error) fail(`알림 가림 ${label} ${width}: ${r.error}`);
    else {
      for (const c of r.covered) fail(`알림 가림 ${label} ${width}: ${c}`);
      if (sticky && !r.sticky) fail(`알림 가림 ${label} ${width}: 고정 첫 열과 겹치는 자리가 없어 확인하지 못함`);
    }
  }
  await page.setViewportSize(size);
}
