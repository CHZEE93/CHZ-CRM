// @vitest-environment jsdom
/**
 * 다른 탭의 사용자 전환 (P7 §1, C-1). 다른 탭은 localStorage 표시를 바꾸는 것으로 흉내 낸다. 다시 열기(`page.reopen`)는 대역이다.
 * 가짜 응답 기준(계약 v1.0.36).
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, setCsrfToken } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { page } from '../src/auth/owner';
import { MIN, advance, coverDialog, expiryServer, fakeClock, nameInput, openCompany, renderCompany, type ExpiryServer } from './helpers/expiryEnv';

const KEY = 'chz-crm-session';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? 'null') as { userId: string; companyId: string; mark: string } | null;
const reopened = vi.fn();
const originalReopen = page.reopen;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  reopened.mockClear();
  page.reopen = reopened;
  fakeClock();
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  page.reopen = originalReopen;
  setCsrfToken(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 다른 탭이 저장한 것. `silent`면 storage 이벤트가 아직 오지 않았다 */
function otherTab(value: object | null, silent = false) {
  if (value === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(value));
  if (!silent) window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
}
const OTHER = { userId: 'user-b', companyId: 'c-1', mark: 'm-b' };
const hidden = () => document.documentElement.style.display === 'none';

async function typed() {
  const srv = expiryServer();
  const utils = await openCompany(srv);
  await utils.user.clear(nameInput());
  await utils.user.type(nameInput(), '바꾼 이름');
  return { srv, ...utils };
}
const save = async (user: Awaited<ReturnType<typeof typed>>['user']) => user.click(screen.getByRole('button', { name: '변경사항 저장' }));
const sent = (srv: ExpiryServer, method: string, path: string) => srv.state.calls.filter((c) => c.method === method && c.path === path);

describe('표시', () => {
  it('로그인돼 있으면 표시가 있고 사용자·기업·임의 값뿐이다(토큰·이메일 없음)', async () => {
    await typed();
    expect(Object.keys(stored()!).sort()).toEqual(['companyId', 'mark', 'userId']);
    expect(localStorage.getItem(KEY)).not.toMatch(/csrf|@|서하린/);
  });

  it('로그아웃하면 지운다', async () => {
    const srv = expiryServer();
    const { user } = await openCompany(srv);
    await user.click(screen.getAllByRole('button', { name: '로그아웃' })[0]!);
    await waitFor(() => expect(stored()).toBeNull());
    expect(reopened).not.toHaveBeenCalled();
  });
});

describe('다른 탭에서 바뀌면', () => {
  it.each([
    ['다른 사용자 로그인', OTHER],
    ['다른 기업 로그인', { userId: 'u-admin', companyId: 'c-2', mark: 'm-2' }],
    ['로그아웃', null],
  ])('%s: 바로 가리고 첫 화면으로 다시 연다 — 입력이 있어도 묻지 않는다', async (_name, value) => {
    await typed();
    sessionStorage.setItem('chz-crm-list', 'x');
    otherTab(value);
    expect(hidden()).toBe(true);
    expect(reopened).toHaveBeenCalledTimes(1);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it('같은 사용자가 다시 로그인: 다시 열지 않고 /auth/me로 CSRF 토큰을 바꾼다 — 입력 유지·저장 성공', async () => {
    const { srv, user } = await typed();
    srv.state.csrf = 7;
    otherTab({ ...stored()!, mark: 'm-new' });
    await waitFor(() => expect(sent(srv, 'GET', '/auth/me').length).toBeGreaterThan(1));
    await save(user);
    await waitFor(() => expect(sent(srv, 'PATCH', '/admin/company').at(-1)?.csrf).toBe('csrf-7'));
    expect(reopened).not.toHaveBeenCalled();
    expect(hidden()).toBe(false);
  });

  it('같은 사용자가 다시 로그인하면 떠 있던 만료 창을 닫는다', async () => {
    const { srv } = await typed();
    srv.state.expired = true;
    await advance(31 * MIN);
    await waitFor(() => expect(coverDialog()).toBeTruthy());
    srv.state.expired = false;
    otherTab({ ...stored()!, mark: 'm-new' });
    await waitFor(() => expect(coverDialog()).toBeNull());
    expect(nameInput().value).toBe('바꾼 이름');
  });

  it('창이 다시 보일 때도 확인한다(storage 이벤트를 놓쳐도)', async () => {
    await typed();
    otherTab(OTHER, true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reopened).toHaveBeenCalledTimes(1);
  });
});

describe('이벤트보다 요청이 먼저면', () => {
  it('옛 탭의 저장은 보내지 않고 다시 연다', async () => {
    const { srv, user } = await typed();
    otherTab(OTHER, true);
    await save(user);
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
    expect(sent(srv, 'PATCH', '/admin/company')).toEqual([]);
  });

  it('만료 확인의 /auth/me도 보내지 않고 다시 연다(새 사용자를 옛 화면에 받아들이지 않는다)', async () => {
    const { srv } = await typed();
    const before = sent(srv, 'GET', '/auth/me').length;
    otherTab(OTHER, true);
    await advance(31 * MIN);
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
    expect(sent(srv, 'GET', '/auth/me')).toHaveLength(before);
    expect(stored()).toEqual(OTHER);
  });

  it('옛 탭의 로그아웃도 보내지 않고 다시 연다(새 사용자의 세션을 끊지 않는다)', async () => {
    const srv = expiryServer();
    const { user } = await openCompany(srv);
    otherTab(OTHER, true);
    await user.click(screen.getAllByRole('button', { name: '로그아웃' })[0]!);
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
    expect(sent(srv, 'POST', '/auth/logout')).toEqual([]);
    expect(stored()).toEqual(OTHER);
  });

  it('붙들린 조회 응답은 전환 뒤에 풀려도 화면·캐시에 남지 않는다', async () => {
    const srv = expiryServer();
    const { qc } = await openCompany(srv);
    let release!: () => void;
    srv.state.hold = { path: '/admin/company', release: new Promise<void>((r) => (release = r)) };
    void qc.refetchQueries();
    await advance(10);
    const before = qc.getQueryCache().getAll().map((q) => q.state.dataUpdatedAt);
    otherTab(OTHER, true);
    release();
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
    await advance(100);
    expect(qc.getQueryCache().getAll().map((q) => q.state.dataUpdatedAt)).toEqual(before);
  });
});

describe('시작할 때 (P7 §1-5)', () => {
  function start(onMe: () => void) {
    const srv = expiryServer();
    const inner = srv.fetch;
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await inner(input, init);
      if (String(input instanceof Request ? input.url : input).endsWith('/auth/me')) onMe();
      return res;
    }) as typeof fetch);
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={createMemoryRouter(buildRoutes(), { initialEntries: ['/admin/company'] })} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    return srv;
  }

  it('/auth/me 사이에 표시가 바뀌면 그 응답은 버리고 다시 읽는다', async () => {
    let n = 0;
    const srv = start(() => {
      if ((n += 1) === 1) otherTab({ userId: 'u-admin', companyId: 'c-1', mark: 'm-1' }, true);
    });
    await screen.findByDisplayValue('데모 기업');
    expect(sent(srv, 'GET', '/auth/me')).toHaveLength(2);
    expect(stored()!.mark).toBe('m-1');
  });

  it('계속 바뀌면 3번에서 멈추고 가린 채 새로 고침을 안내한다', async () => {
    let n = 0;
    const srv = start(() => otherTab({ userId: 'u-admin', companyId: 'c-1', mark: `m-${(n += 1)}` }, true));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: '새로 고침' })).toBeTruthy();
    expect(sent(srv, 'GET', '/auth/me')).toHaveLength(3);
    expect(sent(srv, 'GET', '/admin/company')).toHaveLength(0);
  });

  it('localStorage를 쓸 수 없으면 지금 동작을 유지한다', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage) {
      if (this === window.localStorage) throw new Error('blocked');
      return null;
    });
    const { srv, user } = await typed();
    await save(user);
    await waitFor(() => expect(sent(srv, 'PATCH', '/admin/company')).toHaveLength(1));
    expect(reopened).not.toHaveBeenCalled();
  });
});

describe('로그인 화면이 된 탭도 다른 탭의 새 로그인을 따라간다 (QA2-P7-01)', () => {
  const me = (srv: ExpiryServer) => sent(srv, 'GET', '/auth/me').length;
  const visible = () => document.dispatchEvent(new Event('visibilitychange'));

  async function loginScreen(srv = expiryServer()) {
    srv.state.expired = true;
    const utils = renderCompany(srv);
    await screen.findByRole('button', { name: '로그인' });
    return { srv, ...utils };
  }
  /** 다른 탭에서 로그인했다: 쿠키(가짜 서버)와 표시가 함께 바뀐다 */
  function signedInElsewhere(srv: ExpiryServer, userId: string, companyId: string, silent = false, mark = 'm-new') {
    Object.assign(srv.state, { expired: false, userId, companyId });
    otherTab({ userId, companyId, mark }, silent);
  }

  it.each([
    ['같은 사용자', 'u-admin', 'c-1'],
    ['같은 기업의 다른 사용자', 'user-b', 'c-1'],
    ['다른 기업', 'user-c', 'c-2'],
  ])('%s: /auth/me로 확인하고 한 번만 다시 연다 — 입력하던 값이 있어도, 표시는 다시 쓰지 않는다', async (_name, userId, companyId) => {
    const { srv, user } = await loginScreen();
    await user.type(screen.getByLabelText(/이메일/), 'a@example.invalid');
    const before = me(srv);
    signedInElsewhere(srv, userId, companyId);
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
    expect(me(srv)).toBe(before + 1);
    expect(stored()).toEqual({ userId, companyId, mark: 'm-new' });
    visible();
    otherTab({ userId, companyId, mark: 'm-newer' });
    await advance(100);
    expect(reopened).toHaveBeenCalledTimes(1);

    // 다시 연 문서: 저장된 표시를 그대로 받아들인다 — 새로 쓰면 저쪽 탭이 다시 열려 서로 번갈아 연다
    cleanup();
    renderCompany(srv);
    await screen.findByDisplayValue('데모 기업');
    expect(stored()!.mark).toBe('m-newer');
    expect(reopened).toHaveBeenCalledTimes(1);
  });

  it('storage 이벤트를 놓쳐도 창이 다시 보일 때 따라간다', async () => {
    const { srv } = await loginScreen();
    signedInElsewhere(srv, 'user-b', 'c-1', true);
    visible();
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
  });

  it('사용자는 표시가 아니라 /auth/me가 정한다: 401이면 그대로 있고 같은 표시로 다시 묻지 않는다', async () => {
    const { srv } = await loginScreen();
    const before = me(srv);
    otherTab(OTHER);
    await advance(100);
    visible();
    await advance(100);
    expect(me(srv)).toBe(before + 1);
    expect(reopened).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '로그인' })).toBeTruthy();
  });

  it('표시가 없으면(로그아웃) 묻지 않는다', async () => {
    const { srv } = await loginScreen();
    const before = me(srv);
    otherTab(null);
    visible();
    await advance(100);
    expect(me(srv)).toBe(before);
    expect(reopened).not.toHaveBeenCalled();
  });

  it('확인이 늦는 동안 또 전환돼도 한 번만 다시 연다', async () => {
    const { srv } = await loginScreen();
    srv.state.delayMe = 3000;
    signedInElsewhere(srv, 'user-b', 'c-1');
    await advance(500);
    signedInElsewhere(srv, 'user-c', 'c-2', false, 'm-c');
    visible();
    await advance(5000);
    expect(reopened).toHaveBeenCalledTimes(1);
    expect(stored()!.userId).toBe('user-c');
  });

  it('확인이 늦는 동안 로그아웃되면 다시 열지 않는다', async () => {
    const { srv } = await loginScreen();
    srv.state.delayMe = 3000;
    signedInElsewhere(srv, 'user-b', 'c-1');
    await advance(500);
    otherTab(null);
    await advance(5000);
    expect(reopened).not.toHaveBeenCalled();
  });

  /** 첫 번째 `/auth/me`(또는 `nth`번째)의 401을 붙든다 */
  function heldUnauthorized(srv: ExpiryServer, nth: number) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = srv.fetch;
    let n = 0;
    srv.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const held = String(input instanceof Request ? input.url : input).endsWith('/auth/me') && (n += 1) === nth;
      const res = await inner(input, init);
      if (held) await gate;
      return res;
    }) as typeof fetch;
    return release;
  }

  it('시작할 때의 확인이 늦게 401로 오는 사이에 다른 탭이 로그인해도 따라간다', async () => {
    const srv = expiryServer();
    srv.state.expired = true;
    const release = heldUnauthorized(srv, 1);
    renderCompany(srv);
    await advance(100);
    signedInElsewhere(srv, 'user-b', 'c-1');
    release();
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
  });

  it('따라가는 확인이 늦게 401로 오는 사이에 새로 로그인하면 다시 묻고 따라간다', async () => {
    const srv = expiryServer();
    const release = heldUnauthorized(srv, 2);
    await loginScreen(srv);
    otherTab(OTHER);
    await advance(100);
    signedInElsewhere(srv, 'user-c', 'c-2', false, 'm-c');
    release();
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
  });

  it('비밀번호를 바꿔야 하는 계정이면 다시 연 문서가 변경 화면이 되고, 그 화면도 다음 전환에 다시 연다', async () => {
    const { srv } = await loginScreen();
    srv.state.mustChange = true;
    signedInElsewhere(srv, 'user-b', 'c-1');
    await waitFor(() => expect(reopened).toHaveBeenCalledTimes(1));
    cleanup();
    renderCompany(srv);
    await screen.findByLabelText(/현재 비밀번호/);
    otherTab({ userId: 'user-c', companyId: 'c-2', mark: 'm-c' });
    expect(reopened).toHaveBeenCalledTimes(2);
  });
});
