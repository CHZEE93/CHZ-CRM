// @vitest-environment jsdom
/**
 * 다른 사용자로 다시 로그인할 때 이전 사용자의 화면이 남지 않는다 (screen-spec §10 세션 만료).
 *
 * 이전 사용자(A)에게 주는 응답의 이름류 값에는 `ZZA`를 붙이고 새 사용자(B)의 응답에는 붙이지 않는다.
 * 로그인 응답 뒤 **모든 DOM 변경**을 기록해, 로그인 창이 없는 화면에 `ZZA`(글자·입력값)가 한 번도 나타나지 않는지 본다.
 * 네트워크는 fetch 대역(백엔드 없음).
 */
import { readFileSync } from 'node:fs';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserRouter, createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { api, createQueryClient, setCsrfToken } from '../src/api';
import type { MeOut } from '../src/api/generated';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import * as entries from '../src/auth/owner';
import { ROLE_LABEL, type RoleKey } from '../src/auth/user';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { json, problem } from './helpers/fakeFetch';
import { SESSION } from './helpers/session';
import { grantsFor } from './helpers/permissionTable';

const MARK = 'ZZA';
const KEYS = /^(name|title|label|displayName|quoteNumber|accountName|customerName|phone|accountNumber|externalOrderRef|note|description)$/;
const tagA = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(tagA);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' && KEYS.test(k) ? MARK + x : tagA(x)]));
  return v;
};

interface Opts {
  role?: RoleKey;
  /** 재로그인하는 사람의 역할(기본 = A와 같음) */
  otherRole?: RoleKey;
  otherMustChange?: boolean;
  mustChange?: boolean;
}

/** A로 시작하는 서버. `expire()` 뒤의 로그인은 `next`가 정한 사람(기본 B) */
function server({ role = 'SALES_REP', otherRole, otherMustChange = false, mustChange = false }: Opts = {}) {
  const customers = createFakeCustomerServer({ role: 'rep' });
  const tasks = createFakeTaskServer({ role: 'rep' });
  const integration = createIntegrationFake();
  const state = { who: 'A' as 'A' | 'B', expired: false, next: 'B' as 'A' | 'B', meGone: false, passwordRequired: false };
  /** 로그인 응답 뒤의 업무 요청 */
  const afterLogin: string[] = [];
  let logins = 0;
  const me = (who: 'A' | 'B'): MeOut => {
    const r = who === 'A' ? role : (otherRole ?? role);
    return {
      user: { id: who === 'A' ? 'u-eunsol' : 'user-b', email: `${who.toLowerCase()}@example.invalid`, displayName: who === 'A' ? `${MARK}사용자` : '나새로' },
      company: { id: 'c-1', name: '테스트 기업' },
      roles: [r],
      roleRefs: [{ code: r, name: ROLE_LABEL[r] }],
      permissions: grantsFor(r),
      session: SESSION,
      companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
      stages: [{ stageKey: 'PROPOSAL', label: '제안', category: 'OPEN', allowsQuoteSend: true, sortOrder: 20 }],
      csrfToken: `csrf-${who}`,
      mustChangePassword: who === 'B' ? otherMustChange : mustChange,
    };
  };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    const p = url.pathname.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    if (p === '/auth/login') {
      state.who = state.next;
      state.expired = false;
      state.meGone = false;
      logins += 1;
      return json(me(state.who));
    }
    if (p === '/auth/logout') {
      state.expired = true;
      return new Response(null, { status: 204 });
    }
    if (state.expired || (p === '/auth/me' && state.meGone)) return problem(401, 'SESSION_EXPIRED');
    const who = state.who;
    const reply = (body: unknown, status = 200) => json(who === 'A' && status < 400 ? tagA(body) : body, status);
    if (p === '/auth/me') return reply(me(who));
    if (p === '/probe') return state.passwordRequired ? problem(403, 'PASSWORD_CHANGE_REQUIRED') : reply({});
    // 쿼리까지 적는다 — 검색어는 `?q=`로 나간다
    if (logins) afterLogin.push(`${who} ${method} ${p}${decodeURIComponent(url.search)}`);
    if (p === '/home/summary') {
      const area = { available: false, count: null, items: null };
      return reply({ asOf: '2026-12-25T03:00:00Z', asOfDate: '2026-12-25', timezone: 'Asia/Seoul', limit: 5, today: { available: true, count: 0, items: [] }, overdue: area, pendingApproval: area, actionRequired: area });
    }
    if (p === '/admin/pipeline') {
      const stage = { id: 's1', stageKey: 'PROPOSAL', label: '제안', category: 'OPEN', sortOrder: 10, allowsQuoteSend: true, isActive: true, openOpportunityCount: 0, availableActions: [{ action: 'update', enabled: true, reasonCode: null }] };
      return reply({ id: 'pl-1', name: '기본', version: 1, stages: [stage] });
    }
    if (p === '/admin/roles') return reply({ items: [{ id: 'r-1', code: 'CUSTOM_1', name: '지원', isSystem: false, isActive: true, assignedCount: 1, version: 1 }] });
    if (p === '/admin/roles/r-1') {
      const permission = { permission: 'lead.read', label: 'Lead 조회', grants: [], allowedScopes: ['OWN'], editable: true, lockedReason: null, lockedMessage: null, scopeBoundBy: [], scopeBoundMode: null, defaultGrants: null, notice: null };
      return reply({ id: 'r-1', code: 'CUSTOM_1', name: '지원', isSystem: false, isActive: true, assignedCount: 1, version: 1, permissions: [permission], availableActions: [{ action: 'update-permissions', enabled: true, reasonCode: null }] });
    }
    if (p.startsWith('/integration/')) {
      const res = integration.handle({ method, url: url.href, headers: {}, body: undefined });
      return reply(JSON.parse(res.body), res.status);
    }
    const fake = p.startsWith('/tasks') ? tasks : customers;
    const res = await fake.fetch(url.href, init);
    const text = await res.text();
    return text ? reply(JSON.parse(text), res.status) : new Response(null, { status: res.status });
  }) as typeof globalThis.fetch;
  return { fetch, state, afterLogin };
}

let qc: QueryClient;

/** `browser`: 뒤로 가기·방문 기록 순번을 보려면 실제 기록(window.history)을 쓰는 라우터가 필요하다 */
function open(path: string, srv: ReturnType<typeof server>, browser = false) {
  vi.stubGlobal('fetch', srv.fetch);
  qc = createQueryClient();
  if (browser) window.history.replaceState(null, '', path);
  const router = browser ? createBrowserRouter(buildRoutes([], [])) : createMemoryRouter(buildRoutes([], []), { initialEntries: [path] });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return router;
}

const has = (needle: string) => () => expect(document.body.textContent).toContain(needle);
const MODAL = '[data-slot="session-expired-form"]';

/** 지금부터의 모든 DOM 변경에서 로그인 창 없는 화면에 A의 값이 보이면 적는다 */
function watch() {
  const exposed: string[] = [];
  const look = () => {
    if (document.querySelector(MODAL) || document.querySelector('[data-slot="login-form"]')) return;
    const text = document.body.textContent?.match(/ZZA.{0,12}/)?.[0];
    const value = [...document.querySelectorAll<HTMLInputElement>('input,textarea')].find((i) => i.value.includes(MARK))?.value;
    if (text ?? value) exposed.push(`${window.location.pathname} ${text ?? `입력:${value}`}`);
  };
  const mo = new MutationObserver(look);
  mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  return { exposed, stop: () => (look(), mo.disconnect()) };
}

async function expire(srv: ReturnType<typeof server>) {
  srv.state.expired = true;
  void api.get('/probe').catch(() => {});
  await waitFor(() => expect(document.querySelector(MODAL)).toBeTruthy());
}

async function signIn(user: ReturnType<typeof userEvent.setup>, form: HTMLElement) {
  const email = within(form).getByLabelText(/이메일/);
  await user.clear(email);
  await user.type(email, 'someone@example.invalid');
  await user.type(within(form).getByLabelText(/비밀번호/), 'pw-for-test-1');
  await user.click(within(form).getByRole('button', { name: '로그인' }));
}
const modal = () => document.querySelector<HTMLElement>(MODAL)!;
const loginForm = () => document.querySelector<HTMLElement>('[data-slot="login-form"]');
/** 새 사용자가 `/`의 셸에 닿았다(그 화면이 무엇인지는 보지 않는다) */
const landed = (router: ReturnType<typeof open>) =>
  waitFor(() => {
    expect(router.state.location.pathname).toBe('/');
    expect(document.querySelector(MODAL)).toBeNull();
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
  });
const storageKeys = () => Object.keys(sessionStorage).sort();
const carriesA = (requests: string[]) => requests.filter((r) => /a-1001|t-1|ZZA|q=/.test(r));
const rows = () => document.querySelectorAll('tr[data-row-id]').length;

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.unstubAllGlobals();
});

describe('다른 사용자로 다시 로그인: 이전 사용자의 화면이 남지 않는다', () => {
  const SCREENS: { name: string; path: string; role?: RoleKey; otherRole?: RoleKey; ready: () => Promise<unknown> }[] = [
    { name: '고객사 목록', path: '/accounts', ready: () => waitFor(() => expect(rows()).toBeGreaterThan(0)) },
    { name: '고객사 상세', path: '/accounts/a-1001', ready: () => waitFor(has('ZZA샘플고객 001')) },
    { name: 'Task 서랍', path: '/tasks?task=t-1', ready: () => waitFor(() => expect(document.querySelector('.c-layer')?.textContent).toContain(MARK)) },
    // 상태별 건수가 직전 결과를 유지한다(keepPreviousData)
    { name: '연동 요청 목록', path: '/admin/integrations', role: 'INTEGRATION_OPERATOR', ready: () => waitFor(() => expect(rows()).toBeGreaterThan(0)) },
    { name: '권한이 더 적은 새 사용자(연동 담당 → 영업)', path: '/admin/integrations', role: 'INTEGRATION_OPERATOR', otherRole: 'SALES_REP', ready: () => waitFor(() => expect(rows()).toBeGreaterThan(0)) },
  ];

  it.each(SCREENS)('$name: 로그인 뒤 어느 순간에도 이전 사용자의 값이 없고, 옛 화면의 조회가 새 사용자로 나가지 않는다', async ({ path, role, otherRole, ready }) => {
    const user = userEvent.setup();
    const srv = server({ role, otherRole });
    const router = open(path, srv);
    await ready();
    await expire(srv);
    const w = watch();
    await signIn(user, modal());
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(srv.afterLogin.filter((r) => !/\/home\/summary(\?|$)/.test(r))).toEqual([]);
  });

  it('입력 중인 창이 있어도 이탈 확인 없이 옛 화면을 내린다', async () => {
    const user = userEvent.setup();
    const srv = server();
    const router = open('/accounts', srv);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await user.click(screen.getByRole('button', { name: /신규 고객사/ }));
    await user.type(await screen.findByLabelText(/표시명/), 'ZZA입력중');
    await expire(srv);
    const w = watch();
    await signIn(user, modal());
    await waitFor(() => expect(document.querySelector(MODAL)).toBeNull());
    await waitFor(() => expect(router.state.location.pathname === '/' || screen.queryByText(/입력한 내용이 사라집니다/)).toBeTruthy());
    expect(screen.queryByText(/입력한 내용이 사라집니다/)).toBeNull();
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(carriesA(srv.afterLogin)).toEqual([]);
  });

  it('단계 관리의 수정 창에 입력 중이어도 옛 화면을 내리고, 입력이 새 사용자로 나가지 않는다', async () => {
    const user = userEvent.setup();
    const srv = server({ role: 'ADMIN' });
    const router = open('/admin/pipeline', srv);
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const input = await screen.findByLabelText<HTMLInputElement>(/표시명/);
    await user.clear(input);
    await user.type(input, 'ZZA입력중');
    await expire(srv);
    const w = watch();
    await signIn(user, modal());
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(srv.afterLogin.filter((r) => r.includes('/admin/pipeline'))).toEqual([]);
  });

  it('역할 권한을 고치던 중이어도 옛 화면을 내리고, 고친 값이 새 사용자로 나가지 않는다', async () => {
    const user = userEvent.setup();
    const srv = server({ role: 'ADMIN' });
    const router = open('/admin/roles', srv);
    await user.selectOptions(await screen.findByRole('combobox', { name: `${MARK}Lead 조회 범위` }), 'OWN');
    await expire(srv);
    const w = watch();
    await signIn(user, modal());
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(srv.afterLogin.filter((r) => r.includes('/admin/roles'))).toEqual([]);
  });

  it('`로그인 화면으로`를 거쳐 로그인해도 이전 사용자의 값이 없다', async () => {
    const user = userEvent.setup();
    const srv = server();
    const router = open('/accounts', srv);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await expire(srv);
    await user.click(within(modal()).getByRole('button', { name: '로그인 화면으로' }));
    await screen.findByRole('heading', { name: '로그인' });
    const w = watch();
    await signIn(user, loginForm()!);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(srv.afterLogin.filter((r) => /\/accounts(\?|$)/.test(r))).toEqual([]);
  });

  it('로그아웃: 목록 복귀 위치를 지우고, 다른 사용자가 로그인해도 이전 사용자의 값이 없다', async () => {
    const user = userEvent.setup();
    const srv = server();
    const router = open('/accounts', srv);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    sessionStorage.setItem('chz-crm-list-return:/accounts', JSON.stringify({ search: '?q=ZZA', scrollTop: 10, id: 'a-1001' }));
    await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(storageKeys()).toEqual(['chz-crm-owner']);
    const w = watch();
    await signIn(user, loginForm()!);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
  });

  it('비밀번호 변경 확인 중 세션이 끝나 로그인 화면으로 간 뒤에도 캐시를 비운다', async () => {
    const user = userEvent.setup();
    const srv = server();
    const router = open('/accounts', srv);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    // 403 PASSWORD_CHANGE_REQUIRED → /auth/me 재조회 → 401 → 미인증(로그아웃 절차를 거치지 않는다)
    srv.state.passwordRequired = true;
    srv.state.meGone = true;
    void api.get('/probe').catch(() => {});
    await screen.findByRole('heading', { name: '로그인' });
    srv.state.passwordRequired = false;
    const w = watch();
    await signIn(user, loginForm()!);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
  });

  it('새 사용자가 비밀번호를 바꿔야 하면 변경 화면으로 가고, 돌아갈 경로에 이전 사용자의 주소를 남기지 않는다', async () => {
    const user = userEvent.setup();
    const srv = server({ otherMustChange: true });
    const router = open('/accounts/a-1001', srv);
    await waitFor(has('ZZA샘플고객 001'));
    await expire(srv);
    const w = watch();
    await signIn(user, modal());
    await waitFor(() => expect(router.state.location.pathname).toBe('/password-change'));
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(router.state.location.state).toEqual({ from: '/' });
  });

  it('만료 창에서 다른 사용자: 목록 복귀 위치를 지우고, 탭에는 사용자 id만 남긴다', async () => {
    const user = userEvent.setup();
    const srv = server();
    const router = open('/accounts', srv);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    sessionStorage.setItem('chz-crm-list-return:/accounts', JSON.stringify({ search: '?q=ZZA', scrollTop: 10, id: 'a-1001' }));
    await expire(srv);
    await signIn(user, modal());
    await landed(router);
    expect(storageKeys()).toEqual(['chz-crm-owner']);
    expect(JSON.parse(sessionStorage.getItem('chz-crm-owner')!)).toEqual({ id: 'user-b' });
  });

  // 새로 고침·주소 다시 열기: 메모리는 사라지고 탭의 sessionStorage와 주소만 남는다
  it.each([
    { path: '/accounts?q=%EC%83%98%ED%94%8C', name: '검색한 목록' },
    { path: '/accounts/a-1001', name: '상세' },
  ])('새로 고침 뒤 다른 사용자($name): 돌아갈 주소를 버리고, 이전 사용자의 검색어·id로 조회하지 않는다', async ({ path }) => {
    const user = userEvent.setup();
    const srv = server();
    srv.state.expired = true;
    sessionStorage.setItem('chz-crm-owner', JSON.stringify({ id: 'u-eunsol' }));
    const router = open(path, srv);
    await screen.findByRole('heading', { name: '로그인' });
    const w = watch();
    await signIn(user, loginForm()!);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(router.state.location.search).toBe('');
    expect(carriesA(srv.afterLogin)).toEqual([]);
  });

  it.each([1, 2])('사용자 전환 뒤 뒤로 가기 %d번: 이전 사용자의 주소를 그리지도 조회하지도 않고 되돌린다', async (times) => {
    const user = userEvent.setup();
    const srv = server();
    const router = open('/accounts?q=%EC%83%98%ED%94%8C', srv, true);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await router.navigate('/accounts/a-1001');
    await waitFor(has('ZZA샘플고객 001'));
    await expire(srv);
    await signIn(user, modal());
    await landed(router);
    const floor = window.history.state.idx as number;
    const w = watch();
    for (let i = 0; i < times; i += 1) {
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      window.history.back();
      await popped;
      // 되돌아오는 이동까지 끝난다
      await waitFor(() => expect(window.history.state.idx).toBe(floor));
      await landed(router);
    }
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(carriesA(srv.afterLogin)).toEqual([]);
  });
});

describe('다른 사용자의 첫 화면', () => {
  it('만료 창에서 로그인한 새 사용자에게 홈에 볼 영역이 없으면 첫 메뉴로 간다', async () => {
    const user = userEvent.setup();
    const srv = server({ otherRole: 'ADMIN' });
    const router = open('/tasks?task=t-1', srv);
    await waitFor(() => expect(document.querySelector('.c-layer')?.textContent).toContain(MARK));
    await expire(srv);
    const w = watch();
    await signIn(user, modal());
    await waitFor(() => expect(router.state.location.pathname).toBe('/accounts'));
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(carriesA(srv.afterLogin)).toEqual([]);
  });
});

describe('같은 사용자로 다시 로그인: 화면과 입력값 유지', () => {
  it('새로 고침 뒤 같은 사용자면 보던 주소(검색어 포함)로 돌아간다', async () => {
    const user = userEvent.setup();
    const srv = server();
    srv.state.next = 'A';
    srv.state.expired = true;
    sessionStorage.setItem('chz-crm-owner', JSON.stringify({ id: 'u-eunsol' }));
    const router = open('/accounts?q=%EC%83%98%ED%94%8C', srv);
    await screen.findByRole('heading', { name: '로그인' });
    await signIn(user, loginForm()!);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    expect(router.state.location.pathname).toBe('/accounts');
    expect(router.state.location.search).toBe('?q=%EC%83%98%ED%94%8C');
  });

  it('Task 서랍의 입력 중인 값이 남는다', async () => {
    const user = userEvent.setup();
    const srv = server();
    srv.state.next = 'A';
    const router = open('/tasks?task=t-1', srv);
    await waitFor(() => expect(document.querySelector('.c-layer')?.textContent).toContain(MARK));
    await user.click(screen.getByRole('button', { name: '기한 변경' }));
    const input = document.querySelector<HTMLInputElement>('input[type="date"]')!;
    await user.clear(input);
    await user.type(input, '2027-03-04');
    await expire(srv);
    await signIn(user, modal());
    await waitFor(() => expect(document.querySelector(MODAL)).toBeNull());
    expect(document.querySelector<HTMLInputElement>('input[type="date"]')).toBe(input);
    expect(input.value).toBe('2027-03-04');
    expect(router.state.location.search).toBe('?task=t-1');
  });
});

/**
 * QA2-P6-01: 사용자가 바뀐 탭에서 주소를 직접 열면(주소 창 입력·붙여넣기·바깥 링크 = 새 문서 + 새 방문 기록 항목) 화면이 떠야 한다.
 * 직접 연 항목은 `history.state`가 비어 있어 라우터가 순번을 0부터 다시 매긴다.
 */
describe('사용자 전환 뒤 주소 직접 열기·새로 고침·링크·뒤로 가기', () => {
  /** 지금 window 주소·방문 기록 그대로 앱을 새로 띄운다(sessionStorage는 남는다) */
  function load(srv: ReturnType<typeof server>) {
    vi.stubGlobal('fetch', srv.fetch);
    qc = createQueryClient();
    const router = createBrowserRouter(buildRoutes([], []));
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    return router;
  }
  function typeAddress(srv: ReturnType<typeof server>, path: string) {
    cleanup();
    window.history.pushState(null, '', path);
    return load(srv);
  }
  function reload(srv: ReturnType<typeof server>) {
    cleanup();
    return load(srv);
  }
  const shows = (router: ReturnType<typeof open>, path: string) =>
    waitFor(() => {
      expect(router.state.location.pathname).toBe(path);
      expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
      expect(rows()).toBeGreaterThan(0);
    });
  async function go(delta: number) {
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.go(delta);
    await popped;
  }

  async function switchByLogout(srv: ReturnType<typeof server>) {
    const user = userEvent.setup();
    const router = open('/accounts', srv, true);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    await signIn(user, loginForm()!);
    await landed(router);
    return router;
  }
  async function switchByExpiry(srv: ReturnType<typeof server>) {
    const user = userEvent.setup();
    const router = open('/accounts?q=%EC%83%98%ED%94%8C', srv, true);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await router.navigate('/accounts/a-1001');
    await waitFor(has('ZZA샘플고객 001'));
    await expire(srv);
    await signIn(user, modal());
    await landed(router);
    return router;
  }

  it.each([
    { name: '로그아웃 뒤 전환', change: switchByLogout },
    { name: '만료 창에서 전환', change: switchByExpiry },
  ])('$name: 직접 연 주소와 새로 고침이 새 사용자의 화면을 연다', async ({ change }) => {
    const srv = server();
    await change(srv);
    const w = watch();
    let router = typeAddress(srv, '/accounts');
    await shows(router, '/accounts');
    router = reload(srv);
    await shows(router, '/accounts');
    // 첫 주소와 상세 주소(링크로 연 것과 같다)
    router = typeAddress(srv, '/');
    await landed(router);
    router = typeAddress(srv, '/accounts/a-1001');
    await waitFor(has('샘플고객 001'));
    expect(router.state.location.pathname).toBe('/accounts/a-1001');
    w.stop();
    expect(w.exposed).toEqual([]);
  });

  it('직접 연 주소에서 앱 안 링크로 옮기고 뒤로 가면 새 사용자의 앞 화면이 보인다', async () => {
    const srv = server();
    await switchByExpiry(srv);
    const router = typeAddress(srv, '/accounts');
    await shows(router, '/accounts');
    await router.navigate('/accounts/a-1001');
    await waitFor(has('샘플고객 001'));
    await go(-1);
    await shows(router, '/accounts');
  });

  it.each([1, 2])('직접 연 뒤에도 이전 사용자의 기록(%d번째 앞)은 그리지 않고 앞으로 되돌린다', async (depth) => {
    const srv = server();
    await switchByExpiry(srv);
    const router = typeAddress(srv, '/accounts');
    await shows(router, '/accounts');
    const w = watch();
    const before = srv.afterLogin.length;
    // 직접 연 항목(0) ← 전환 뒤 홈 ← 이전 사용자의 상세(1) ← 이전 사용자의 검색 목록(2)
    await go(-1 - depth);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });

  it('이전 사용자의 기록에서 새로 고침해도 멈추지 않는다', async () => {
    const srv = server();
    await switchByExpiry(srv);
    const router = typeAddress(srv, '/accounts');
    await shows(router, '/accounts');
    cleanup();
    await go(-2);
    const w = watch();
    const again = load(srv);
    await landed(again);
    w.stop();
    expect(w.exposed).toEqual([]);
  });

  it('이전 사용자의 항목 앞에 갈 곳이 없으면(브라우저가 알려 줄 때) 첫 화면으로 바꾼다', async () => {
    const srv = server();
    srv.state.who = 'B';
    sessionStorage.setItem('chz-crm-owner', JSON.stringify({ id: 'user-b' }));
    vi.stubGlobal('navigation', { canGoForward: false });
    window.history.pushState({ idx: 0, crmOwner: 'u-eunsol' }, '', '/accounts/a-1001');
    const w = watch();
    const router = load(srv);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(srv.afterLogin.filter((r) => r.includes('a-1001'))).toEqual([]);
  });

  /** 앞선 시험이 남긴 앞쪽 기록을 잘라, `history.length`가 지금 위치를 가리키게 한다 */
  const trimHistory = () => window.history.pushState(null, '', '/');

  /** 로그인·비밀번호 변경 화면의 항목에는 표시가 없고 돌아갈 주소(state.from)만 있다 */
  async function returnToEntry(length: number) {
    await go(length - window.history.length);
  }

  it('이전 사용자가 남긴 로그인 화면 항목으로 돌아가도 그 사용자의 주소·검색어로 옮기지 않는다', async () => {
    const user = userEvent.setup();
    const srv = server();
    trimHistory();
    open('/accounts?q=%EC%83%98%ED%94%8C', srv, true);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await expire(srv);
    await user.click(within(modal()).getByRole('button', { name: '로그인 화면으로' }));
    await screen.findByRole('heading', { name: '로그인' });
    const entry = window.history.length;
    const router = typeAddress(srv, '/login');
    await screen.findByRole('heading', { name: '로그인' });
    await signIn(user, loginForm()!);
    await landed(router);
    const before = srv.afterLogin.length;
    const w = watch();
    await returnToEntry(entry);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(router.state.location.search).toBe('');
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });

  it('그 항목에서 지금 사용자의 세션이 끝나 다시 로그인해도 이전 사용자의 주소로 가지 않는다', async () => {
    const user = userEvent.setup();
    const srv = server();
    trimHistory();
    open('/accounts?q=%EC%83%98%ED%94%8C', srv, true);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    await expire(srv);
    await user.click(within(modal()).getByRole('button', { name: '로그인 화면으로' }));
    await screen.findByRole('heading', { name: '로그인' });
    const entry = window.history.length;
    let router = typeAddress(srv, '/login');
    await screen.findByRole('heading', { name: '로그인' });
    await signIn(user, loginForm()!);
    await landed(router);
    cleanup();
    srv.state.expired = true;
    await returnToEntry(entry);
    const before = srv.afterLogin.length;
    router = load(srv);
    await screen.findByRole('heading', { name: '로그인' });
    const w = watch();
    await signIn(user, loginForm()!);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(router.state.location.search).toBe('');
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });

  it('이전 사용자가 남긴 비밀번호 변경 화면 항목으로 돌아가도 그 사용자의 주소·검색어로 옮기지 않는다', async () => {
    const user = userEvent.setup();
    const srv = server({ mustChange: true });
    trimHistory();
    open('/accounts?q=%EC%83%98%ED%94%8C', srv, true);
    await waitFor(() => expect(window.location.pathname).toBe('/password-change'));
    const entry = window.history.length;
    srv.state.expired = true;
    const router = typeAddress(srv, '/login');
    await screen.findByRole('heading', { name: '로그인' });
    await signIn(user, loginForm()!);
    await landed(router);
    const before = srv.afterLogin.length;
    const w = watch();
    await returnToEntry(entry);
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(router.state.location.search).toBe('');
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });
});

/**
 * QA2-P6-04: 화면이 그려지기 전에 다음 메뉴로 가도 방문 기록에 사용자 표시가 남고, 표시 없는 항목에 뒤로 가기로 닿으면
 * 첫 화면 주소로 바꾼다. 검색어 `ZZA`는 이전 사용자(A)가 친 값이다.
 */
describe('방문 기록의 사용자 표시: 빠른 이동·표시 없는 항목', () => {
  const Q = '/accounts?q=ZZA';
  /** 라우터·앱을 거치지 않고 브라우저 기록을 직접 바꾼다(표시 없이) */
  const rawReplace = (state: object, url: string) => History.prototype.replaceState.call(window.history, state, '', url);
  const unmark = () => {
    const state = { ...(window.history.state as Record<string, unknown>) };
    delete state.crmOwner;
    delete state.crmOpenedBy;
    rawReplace(state, window.location.pathname + window.location.search);
  };
  const address = () => decodeURIComponent(window.location.pathname + window.location.search);
  async function back(delta: number) {
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.go(-delta);
    await popped;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  /**
   * 뒤로 간 항목이 남의 것이면 브라우저가 주소를 먼저 바꾸고, 앱(RequireAuth)이 다음 그리기에서 자기 기록으로 되돌린다.
   * 그 끝을 본다: 지금 항목이 B의 것이고, 라우터가 그 주소에 있고, 셸이 있다. 한도(기본 1초) 안에 되돌아가지 않으면 실패다.
   * 되돌아가기 전 구간의 화면은 `watch`가, 요청은 끝의 `afterLogin` 단언이 본다
   */
  const returnedToOwn = (router: ReturnType<typeof open>) =>
    waitFor(() => {
      expect((window.history.state as { crmOwner?: unknown }).crmOwner, '지금 사용자의 항목').toBe('user-b');
      expect(router.state.location.pathname + router.state.location.search).toBe(window.location.pathname + window.location.search);
      expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
    });
  async function openAsA(srv: ReturnType<typeof server>) {
    window.history.pushState(null, '', '/'); // 앞선 시험이 남긴 앞쪽 기록을 자른다
    const router = open('/accounts', srv, true);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    return { router, first: window.history.length };
  }
  async function logoutAndSignIn(srv: ReturnType<typeof server>, router: ReturnType<typeof open>, next: 'A' | 'B') {
    const user = userEvent.setup();
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeTruthy());
    await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    srv.state.next = next;
    await signIn(user, loginForm()!);
    await landed(router);
  }
  /** 검색 확정 직후(화면이 그려지기 전) 다른 메뉴 두 곳으로 */
  function quickly(router: ReturnType<typeof open>) {
    void router.navigate(Q);
    void router.navigate('/contacts');
    void router.navigate('/');
  }

  it('검색 직후 바로 옮겨도, 다른 사용자가 뒤로 가기로 닿는 어떤 항목에서도 검색어가 보이거나 조회되지 않는다', async () => {
    const srv = server();
    const { router, first } = await openAsA(srv);
    quickly(router);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    await logoutAndSignIn(srv, router, 'B');
    const before = srv.afterLogin.length;
    const w = watch();
    for (let delta = 1; delta <= window.history.length - first; delta += 1) {
      const top = window.history.state.idx as number;
      await back(delta);
      await returnedToOwn(router);
      expect(address()).not.toContain('ZZA');
      const moved = top - (window.history.state.idx as number);
      if (moved) await back(-moved);
      await landed(router);
    }
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });

  it('표시가 없는 항목에 뒤로 가기로 닿으면 첫 화면으로 바꾸고 그 주소로 조회하지 않는다', async () => {
    const srv = server();
    const { router } = await openAsA(srv);
    await router.navigate(Q);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    unmark();
    await router.navigate('/contacts');
    await logoutAndSignIn(srv, router, 'B');
    const length = window.history.length;
    const before = srv.afterLogin.length;
    const w = watch();
    // 지금 ← 로그인 ← 담당자 ← 표시 뺀 검색 목록. 사이 항목은 지금 사용자의 것이 아니어서 앞으로 되돌아올 수 있으므로 한 번에 간다
    let delta = 1;
    for (; delta < length; delta += 1) {
      await back(delta);
      const at = address();
      expect(at).not.toContain('ZZA');
      await waitFor(() => expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeTruthy());
      if (delta === 3) break;
      await landed(router);
    }
    await landed(router);
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(router.state.location.search).toBe('');
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });

  it('해시 링크(본문 바로가기)로 생긴 항목도 다른 사용자에게 검색어를 보이지 않는다', async () => {
    const srv = server();
    const { router, first } = await openAsA(srv);
    await router.navigate(Q);
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.location.hash = 'main';
    await popped;
    await router.navigate('/contacts');
    await logoutAndSignIn(srv, router, 'B');
    const before = srv.afterLogin.length;
    const w = watch();
    for (let delta = 1; delta <= window.history.length - first; delta += 1) {
      const top = window.history.state.idx as number;
      await back(delta);
      await returnedToOwn(router);
      expect(address()).not.toContain('ZZA');
      const moved = top - (window.history.state.idx as number);
      if (moved) await back(-moved);
      await landed(router);
    }
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(carriesA(srv.afterLogin.slice(before))).toEqual([]);
  });

  /** 주소가 `match`인 항목이 만들어진 그 순간(React가 다시 그리기 전) 다른 메뉴로 간다 */
  afterEach(() => vi.restoreAllMocks());
  function leaveAsSoonAs(router: ReturnType<typeof open>, match: RegExp) {
    let left = false;
    /** 그 항목이 만들어진 순간의 사용자 표시 */
    const marks: unknown[] = [];
    for (const name of ['pushState', 'replaceState'] as const) {
      const original = window.history[name];
      vi.spyOn(window.history, name).mockImplementation((data, unused, url) => {
        original.call(window.history, data, unused, url);
        if (!match.test(String(url))) return;
        marks.push((window.history.state as { crmOwner?: unknown }).crmOwner);
        if (left) return;
        left = true;
        queueMicrotask(() => void router.navigate('/contacts'));
      });
    }
    return marks;
  }

  it.each([
    {
      name: '자동 검색 확정(입력 멈춤)과 겹친 이동',
      match: /q=ZZA/,
      act: () => void fireEvent.change(screen.getByLabelText('고객사 검색'), { target: { value: 'ZZA' } }),
    },
    { name: '행 클릭 직후 이동', match: /\/accounts\/a-/, act: () => void fireEvent.click(document.querySelector('tr[data-row-id] a')!) },
  ])('$name: 다른 사용자가 뒤로 가기로 닿아도 이전 사용자의 검색어·id가 없다', async ({ match, act }) => {
    const srv = server();
    const { router, first } = await openAsA(srv);
    const marks = leaveAsSoonAs(router, match);
    act();
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
    vi.restoreAllMocks();
    // 화면이 그려지기를 기다리지 않고, 이동하는 순간에 표시가 있다. jsdom은 그려지기 전의 틈을 만들지 못해 이 값을 직접 본다(틈 자체의 재현은 login-check)
    expect(marks[0]).toBe('u-eunsol');
    // 그 항목이 실제로 만들어졌는지
    await back(1);
    await waitFor(() => expect(address()).toMatch(match));
    await back(-1);
    await router.navigate('/');
    await logoutAndSignIn(srv, router, 'B');
    const before = srv.afterLogin.length;
    const w = watch();
    for (let delta = 1; delta <= window.history.length - first; delta += 1) {
      const top = window.history.state.idx as number;
      await back(delta);
      await returnedToOwn(router);
      expect(address()).not.toMatch(match);
      const moved = top - (window.history.state.idx as number);
      if (moved) await back(-moved);
      await landed(router);
    }
    w.stop();
    expect(w.exposed).toEqual([]);
    expect(srv.afterLogin.slice(before).filter((r) => /ZZA|a-\d|q=/.test(r))).toEqual([]);
  });

  it.each([
    { name: '전환 없는 탭', relogin: false },
    { name: '같은 사용자 재로그인 뒤', relogin: true },
  ])('$name: 빠르게 옮긴 항목으로 뒤로 가면 첫 화면이 아니라 보던 검색 목록이 열린다', async ({ relogin }) => {
    const srv = server();
    const { router } = await openAsA(srv);
    quickly(router);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    let extra = 0;
    if (relogin) {
      const length = window.history.length;
      await logoutAndSignIn(srv, router, 'A');
      extra = window.history.length - length;
    }
    // 홈 ← 담당자 ← 검색 목록. 재로그인이 쌓은 항목만큼 더 뒤로
    await back(2 + extra);
    await waitFor(() => expect(address()).toBe(Q));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeTruthy());
  });

  describe('새 문서가 뒤로·앞으로 가기로 열린 경우', () => {
    function arrive(type: 'back_forward' | 'reload' | 'navigate', state: object) {
      sessionStorage.setItem('chz-crm-owner', JSON.stringify({ id: 'user-b' }));
      rawReplace({ usr: null, key: 'k', idx: 0, ...state }, Q);
      vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as never]);
      (entries as { checkLoadedEntry?: () => void }).checkLoadedEntry?.();
      vi.restoreAllMocks();
      return address();
    }

    it('표시 없는 항목은 첫 화면 주소로 바꾼다', () => {
      expect(arrive('back_forward', {})).toBe('/');
    });

    it.each(['reload', 'navigate'] as const)('새로 고침·주소 열기(%s)는 그대로 둔다', (type) => {
      expect(arrive(type, {})).toBe(Q);
    });

    it('로그인 확인 전에 그 사용자가 열어 둔 항목은 그대로 둔다', () => {
      expect(arrive('back_forward', { crmOpenedBy: 'user-b' })).toBe(Q);
    });
  });
});

describe('라우터보다 먼저 방문 기록을 받는다', () => {
  it('main.tsx의 첫 import는 ./auth/owner다', () => {
    const source = readFileSync('src/main.tsx', 'utf8');
    expect(source.match(/^import\b.*$/m)?.[0]).toMatch(/^import '\.\/auth\/owner';/);
  });
});

describe('뒤로 가기 캐시(bfcache)에서 되살아난 문서', () => {
  const show = (persisted: boolean) => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
  const leave = (persisted: boolean) => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
  const store = (owner: object) => sessionStorage.setItem('chz-crm-owner', JSON.stringify(owner));
  const uncover = () => document.documentElement.style.removeProperty('display');
  afterEach(() => {
    uncover();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  /** A의 문서를 띄우고, 새로 읽기를 부르는 순간의 화면·제목을 적는다 */
  async function opened() {
    const seen: { display: string; title: string }[] = [];
    vi.spyOn(entries.page, 'reload').mockImplementation(() => {
      seen.push({ display: document.documentElement.style.display, title: document.title });
    });
    open('/tasks', server());
    await screen.findByRole('navigation', { name: '주 메뉴' });
    document.title = 'ZZA거래 · CHZ CRM';
    return seen;
  }
  const covered = { display: 'none', title: 'CHZ CRM' };

  it.each([
    ['같은 사용자', () => {}],
    ['다른 사용자', () => store({ id: 'user-b' })],
    ['저장값이 옛 값(A의 것 그대로)', () => store({ id: 'u-eunsol' })],
    ['저장값이 없다', () => sessionStorage.removeItem('chz-crm-owner')],
  ])('복원이면 비교 없이 가린 다음에 새로 읽는다: %s', async (_, change) => {
    const seen = await opened();
    change();
    show(true);
    expect(seen).toEqual([covered]);
  });

  it('로그아웃 상태의 문서도 복원이면 가린 다음에 새로 읽는다', async () => {
    const user = userEvent.setup();
    const seen = await opened();
    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    await screen.findByLabelText('비밀번호');
    show(true);
    expect(seen).toEqual([{ display: 'none', title: 'CHZ CRM' }]);
  });

  it('복원이 아닌 pageshow에서는 아무것도 하지 않는다', async () => {
    const seen = await opened();
    show(false);
    expect(seen).toEqual([]);
    expect(document.documentElement.style.display).toBe('');
    expect(document.title).toBe('ZZA거래 · CHZ CRM');
  });

  it.each([true, false])('떠날 때(pagehide, persisted=%s) 미리 가리고 제목을 중립 문구로 바꾼다', async (persisted) => {
    await opened();
    leave(persisted);
    expect(document.documentElement.style.display).toBe('none');
    expect(document.title).toBe('CHZ CRM');
  });

  it('새로 읽은 뒤 저장값이 A여도 서버가 B면 A의 기록·주소를 쓰지 않고 저장값을 덮어쓴다', async () => {
    const srv = server();
    srv.state.who = 'B';
    store({ id: 'u-eunsol' });
    window.history.replaceState({ idx: 0, key: 'a', usr: null, crmOwner: 'u-eunsol' }, '', '/accounts?q=ZZA');
    vi.stubGlobal('fetch', srv.fetch);
    qc = createQueryClient();
    const requested: string[] = [];
    vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
      requested.push(decodeURIComponent(String(input)));
      return srv.fetch(input, init);
    }) as typeof fetch);
    const router = createBrowserRouter(buildRoutes([], []));
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('navigation', { name: '주 메뉴' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(window.location.search).toBe('');
    expect(requested.filter((u) => u.includes('ZZA'))).toEqual([]);
    expect(JSON.parse(sessionStorage.getItem('chz-crm-owner')!)).toMatchObject({ id: 'user-b' });
  });
});
