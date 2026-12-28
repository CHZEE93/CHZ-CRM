// 실제 셸·인증(AuthProvider)으로 도는 만료·탭 전환 시험 환경 — 화면은 기업 설정(입력이 있는 폼), 서버는 시험이 상태를 바꾸는 가짜 응답.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { vi } from 'vitest';
import { createQueryClient } from '../../src/api';
import type { MeOut } from '../../src/api/generated';
import { buildRoutes } from '../../src/app/routes';
import { AuthProvider } from '../../src/auth/AuthProvider';
import { json, problem } from './fakeFetch';
import { grantsFor } from './permissionTable';

export const COVER_TEXT = '보안을 위해 화면을 가렸습니다. 다시 로그인하면 이어서 할 수 있습니다.';
export const MIN = 60_000;

export interface Call {
  method: string;
  path: string;
  background: boolean;
  csrf: string | null;
}

/** `inner`를 주면 로그인·세션 밖의 요청은 그 가짜 서버가 답한다(다른 화면을 열 때) */
export function expiryServer(inner?: typeof globalThis.fetch) {
  const state = {
    userId: 'u-admin',
    companyId: 'c-1',
    expired: false,
    offline: false,
    forbidSave: false,
    idle: 1800,
    absolute: 43_200,
    csrf: 1,
    mustChange: false,
    role: 'ADMIN' as 'ADMIN' | 'SALES_MANAGER',
    /** `/auth/me`의 응답 지연(ms) — 남은 초는 요청을 받은 때의 값이다 */
    delayMe: 0,
    calls: [] as Call[],
    /** 이 경로의 응답을 붙든다 */
    hold: null as null | { path: string; release: Promise<void> },
  };
  const me = (): MeOut => ({
    user: { id: state.userId, email: `${state.userId}@example.invalid`, displayName: state.userId === 'u-admin' ? '서하린' : '나새로' },
    company: { id: state.companyId, name: '테스트 기업' },
    roles: [state.role],
    roleRefs: [{ code: state.role, name: state.role === 'ADMIN' ? '운영 관리자' : '영업 관리자' }],
    permissions: grantsFor(state.role),
    session: { idleRemainingSeconds: state.idle, absoluteRemainingSeconds: state.absolute, idleTimeoutSeconds: 1800 },
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [],
    csrfToken: `csrf-${state.csrf}`,
    mustChangePassword: state.mustChange,
  });
  const company = { id: 'c1', name: '데모 기업', baseCurrency: 'KRW', baseCurrencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR', settings: {}, version: 1, availableActions: [{ action: 'update', enabled: true, reasonCode: null }] };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://x');
    const path = url.pathname.replace('/api/v1', '');
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    state.calls.push({ method, path, background: headers.get('X-Background-Request') === '1', csrf: headers.get('X-CSRF-Token') });
    if (state.offline) throw new TypeError('Failed to fetch');
    if (path === '/auth/login') {
      state.expired = false;
      state.csrf += 1;
      return json(me());
    }
    if (path === '/auth/logout') return new Response(null, { status: 204 });
    if (state.expired) return problem(401, 'SESSION_EXPIRED');
    if (state.hold?.path === path) await state.hold.release;
    if (path === '/auth/me') {
      const body = me();
      if (state.delayMe) await new Promise((r) => setTimeout(r, state.delayMe));
      return json(body);
    }
    if (inner) return inner(input, init);
    if (path === '/admin/company') {
      if (method === 'GET') return json(company);
      if (state.forbidSave) return problem(403, 'FORBIDDEN');
      return json({ ...company, version: 2 });
    }
    return json({ items: [], page: 1, pageSize: 50, total: 0 });
  }) as typeof globalThis.fetch;
  return { fetch, state, me };
}
export type ExpiryServer = ReturnType<typeof expiryServer>;

export function fakeClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
}

export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** 화면이 뜨기를 기다리지 않고 연다 */
export function renderCompany(srv: ExpiryServer, at = '/admin/company') {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('fetch', srv.fetch);
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [at] });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  const qc = createQueryClient();
  const utils = render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { user, router, qc, ...utils };
}

export async function openCompany(srv: ExpiryServer) {
  const opened = renderCompany(srv);
  await screen.findByDisplayValue('데모 기업');
  return opened;
}

export const nameInput = () => document.querySelector<HTMLInputElement>('.p-app input[name="name"]')!;
export const covered = () => document.querySelector('[data-covered]') !== null;
export const coverDialog = () => document.querySelector<HTMLElement>('[data-over-cover] [role="dialog"]');
export const waitCovered = () => waitFor(() => expect(covered()).toBe(true));
