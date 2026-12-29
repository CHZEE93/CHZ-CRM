// @vitest-environment jsdom
/**
 * 만료 시점의 확인이 200에 남은 0·1초를 주면 가림을 풀지 않는다(QA2-P7-03) — 유휴·절대 만료, 창이 없는 화면·수정 창이 열린 화면.
 * 가짜 서버로만 본 것이다.
 */
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '../src/api';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { MIN, advance, coverDialog, covered, expiryServer, fakeClock, renderCompany } from './helpers/expiryEnv';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fakeClock();
});
afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 화면 갱신이 요청 사이에 그려지도록 잘게 흘린다 */
const run = async (ms: number) => {
  for (let i = 0; i < ms; i += 10) await advance(10);
};

const SCREENS = [
  { name: '창 없음(기업 설정)', path: '/admin/company', opp: false, open: null, ready: () => screen.findByDisplayValue('데모 기업') },
  { name: '창 없음(영업기회 상세)', path: '/opportunities/op-0412', opp: true, open: null, ready: () => screen.findByRole('button', { name: '수정' }) },
  { name: '수정 창 열림(영업기회 수정)', path: '/opportunities/op-0412', opp: true, open: '수정', ready: () => screen.findByRole('button', { name: '수정' }) },
];

describe.each(SCREENS)('$name', ({ path, opp, open, ready }) => {
  describe.each(['idle', 'absolute'] as const)('%s 만료', (kind) => {
    it.each([
      { seconds: 0, delayMe: 20 },
      { seconds: 1, delayMe: 20 },
      { seconds: 0, delayMe: 600 },
      { seconds: 1, delayMe: 600 },
    ])('/auth/me의 남은 초·지연 %o: 가림이 한 번도 풀리지 않고, 401이 오면 로그인 창', async ({ seconds, delayMe }) => {
      const srv = expiryServer(opp ? createFakeOpportunityServer().fetch : undefined);
      if (opp) srv.state.role = 'SALES_MANAGER';
      // 유휴 만료 시각은 성공한 요청마다 30분 뒤로 밀린다 — 유휴는 30분, 절대는 10분을 흘린다
      const lifetime = kind === 'idle' ? 30 * MIN : 10 * MIN;
      srv.state[kind] = lifetime / 1000;
      const { user } = renderCompany(srv, path);
      await ready();
      if (open) {
        await user.click(screen.getByRole('button', { name: open }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeTruthy());
      } else expect(screen.queryByRole('dialog')).toBeNull();
      srv.state[kind] = seconds;
      srv.state.delayMe = delayMe;
      let uncovered = 0;
      const seen = new MutationObserver((list) => {
        for (const m of list) if (!(m.target as Element).hasAttribute('data-covered')) uncovered += 1;
      });
      seen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-covered'] });
      await advance(lifetime - 2000);
      await run(3000);
      expect(covered()).toBe(true);
      await run(4000);
      expect(uncovered).toBe(0);
      expect(covered()).toBe(true);
      srv.state.expired = true;
      await run(2000);
      await waitFor(() => expect(coverDialog()?.querySelector('input[type="password"]')).toBeTruthy());
      expect(uncovered).toBe(0);
      seen.disconnect();
    });
  });
});
