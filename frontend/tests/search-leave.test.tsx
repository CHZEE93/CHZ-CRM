// @vitest-environment jsdom
/**
 * 검색어를 친 직후(자동 확정 300ms 전) 다른 화면으로 가면, 지난 화면의 지연된 확정이 새 주소를 바꾸지 않는다(screen-spec §1).
 * 겹치는 순간 = 라우터는 이미 새 주소인데 옛 화면이 아직 내려가지 않은 때. 시간 간격을 맞추지 않고 그 순서를 그대로 만든다:
 * `act` 밖에서 이동(마이크로태스크만 진행, React는 아직 그리지 않음) → 가짜 타이머를 바로 흘린다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { createQueryClient } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { UserProvider } from '../src/auth/UserContext';
import { SEARCH_DELAY_MS } from '../src/list/ListParts';
import { json } from './helpers/fakeFetch';

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const integration = createIntegrationFake();
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    if (!url.pathname.includes('/integration/')) return json({ items: [], page: 1, pageSize: 50, total: 0 });
    const res = integration.handle({ method: init?.method ?? 'GET', url: url.href, headers: {}, body: undefined });
    return json(JSON.parse(res.body), res.status);
  }) as typeof fetch);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(path: string, user: keyof typeof FAKE_USERS) {
  const router = createMemoryRouter(buildRoutes([], [], { auth: false }), { initialEntries: [path] });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <UserProvider initialUser={FAKE_USERS[user]}>
        <RouterProvider router={router} />
      </UserProvider>
    </QueryClientProvider>,
  );
  return router;
}

const LISTS = [
  { path: '/opportunities', label: '영업기회 검색', user: 'SALES_REP' },
  { path: '/leads', label: 'Lead 검색', user: 'SALES_REP' },
  { path: '/accounts', label: '고객사 검색', user: 'SALES_REP' },
  { path: '/activities', label: '활동 검색', user: 'SALES_REP' },
  { path: '/admin/integrations', label: '연동 요청 검색', user: 'INTEGRATION_OPERATOR' },
] as const;

describe.each(LISTS)('$path', ({ path, label, user }) => {
  async function type() {
    const router = open(path, user);
    const box = await screen.findByRole('textbox', { name: label });
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: '남는검색어' } });
    return router;
  }

  it('자동 확정 전에 다른 화면으로 가면 그 주소에 검색어가 붙지 않는다', async () => {
    const router = await type();
    await router.navigate('/settings');
    vi.advanceTimersByTime(SEARCH_DELAY_MS); // 화면이 내려가기 전에 확정 시각이 된다
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS));
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/settings');
  });

  it('머물러 있으면 300ms 뒤 확정된다', async () => {
    const router = await type();
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS));
    expect(new URLSearchParams(router.state.location.search).get('q')).toBe('남는검색어');
  });
});

describe('같은 화면 안의 주소 변경', () => {
  it('확정 전에 같은 목록의 다른 조건으로 바뀌어도 검색어는 확정되고 그 조건은 남는다', async () => {
    const router = open('/opportunities', 'SALES_REP');
    const box = await screen.findByRole('textbox', { name: '영업기회 검색' });
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: '모터' } });
    await act(() => router.navigate('/opportunities?sort=-expectedAmount'));
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS));
    const sp = new URLSearchParams(router.state.location.search);
    expect(sp.get('q')).toBe('모터');
  });
});

// PM 결정: 확정 전에 떠난 검색어는 버린다. 확정된 검색어는 남는다(screen-spec §1 검색 확정)
describe.each([
  { to: '/settings', name: '다른 메뉴' },
  { to: '/contacts', name: '같은 검색 칸이 있는 다른 목록' },
])('고객사 목록에서 $name로 갔다가 뒤로', ({ to }) => {
  async function leaveAfter(ms: number) {
    const router = open('/accounts', 'SALES_REP');
    const box = await screen.findByRole('textbox', { name: '고객사 검색' });
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: '세림' } });
    if (ms > 0) await act(() => vi.advanceTimersByTimeAsync(ms));
    await router.navigate(to);
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS));
    expect(router.state.location.pathname).toBe(to);
    expect(router.state.location.search).toBe('');
    await act(() => router.navigate(-1));
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS));
    return { router, box: () => screen.getByRole<HTMLInputElement>('textbox', { name: '고객사 검색' }) };
  }

  it('확정 전에 떠난 검색어는 남지 않는다', async () => {
    const { router, box } = await leaveAfter(0);
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/accounts');
    expect(box().value).toBe('');
  });

  it('확정된 검색어는 주소와 검색 칸에 남는다', async () => {
    const { router, box } = await leaveAfter(SEARCH_DELAY_MS);
    expect(new URLSearchParams(router.state.location.search).get('q')).toBe('세림');
    expect(box().value).toBe('세림');
  });
});
