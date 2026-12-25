import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// jsdom은 배치를 계산하지 않아 규칙 자체를 확인한다. 실제 넘침은 scripts/live-pipeline-flow.mjs의 가로 넘침 점검이 잰다.
describe('실서버 화면 점검에서 고친 배치 규칙', () => {
  it('숨김 글자(.c-sr, absolute)를 가두는 기준 상자다 — 아니면 넓은 표에서 화면 전체가 옆으로 밀린다', () => {
    const css = readFileSync('src/styles/crm-ext.css', 'utf8');
    expect(css).toMatch(/\.c-tablewrap \{[^}]*position: relative/);
  });

  it('긴 단계명은 칸 안에서 끊고, 토스트는 여러 줄이면 높이가 늘어난다', () => {
    const css = readFileSync('src/styles/crm-ext.css', 'utf8');
    expect(css).toMatch(/\.c-stage-actions \{ flex-wrap: nowrap; \}/);
    expect(css).toMatch(/\.c-stage-name \{ overflow-wrap: anywhere; \}/);
    expect(css).toMatch(/\.p-toast \{ width: max-content; height: auto; min-height: 44px;/);
  });
});
