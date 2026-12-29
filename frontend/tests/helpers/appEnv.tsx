// 셸 안의 실제 경로를 그리는 공통 시험 환경(P6-FE-b) — 응답은 호출부가 주는 가짜 응답 계층.
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { vi } from 'vitest';
import { createApiClient } from '../../src/api/client';
import { createQueryClient } from '../../src/api/query';
import { buildRoutes } from '../../src/app/routes';
import type { CurrentUser } from '../../src/auth/user';
import { UserProvider } from '../../src/auth/UserContext';
import { ApiProvider } from '../../src/customer/api';
import { ToastProvider } from '../../src/ui/toast';

export function setupDom() {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
}

export interface FakeRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}
export type Handler = (r: FakeRequest) => { status: number; headers: Record<string, string>; body: string } | Promise<{ status: number; headers: Record<string, string>; body: string }>;

export function fetchOf(handle: Handler): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const res = await handle({ method: init?.method ?? 'GET', url: String(input), headers, body: typeof init?.body === 'string' ? init.body : undefined });
    const type = res.status >= 400 ? 'application/problem+json' : 'application/json';
    return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: { 'Content-Type': type, ...res.headers } });
  }) as typeof fetch;
}

export function renderAppAt(entry: string, handle: Handler, user: CurrentUser) {
  const api = createApiClient({ fetch: fetchOf(handle), getCsrfToken: () => 'test-csrf' });
  const qc = createQueryClient();
  qc.setDefaultOptions({ queries: { retry: false, staleTime: 0 } });
  const router = createMemoryRouter(buildRoutes([], [], { auth: false }), { initialEntries: [entry] });
  const utils = render(
    <QueryClientProvider client={qc}>
      <ApiProvider value={api}>
        <UserProvider initialUser={user}>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </UserProvider>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { router, qc, api, ...utils };
}
