// @vitest-environment jsdom
/**
 * 저장하지 않은 입력이 있을 때의 로그아웃 — 화면 이탈과 같은 확인 창(screen-spec §10 `저장되지 않은 변경`).
 * 확인하기 전에는 서버 세션을 끝내지 않는다. 실제 셸·인증(AuthProvider)으로 돌린다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, setCsrfToken } from '../src/api';
import type { MeOut } from '../src/api/generated';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { json } from './helpers/fakeFetch';
import { grantsFor } from './helpers/permissionTable';
import { QID, cleanupAll, createQuotationServer, setupDom } from './helpers/quotationEnv';

const ME: MeOut = {
  user: { id: 'u-eunsol', email: 'rep@example.invalid', displayName: '지은솔' },
  company: { id: '0192a8f0-0000-7000-8000-000000000001', name: '테스트 기업' },
  roles: ['SALES_REP'],
  roleRefs: [{ code: 'SALES_REP', name: '영업 담당자' }],
  permissions: grantsFor('SALES_REP'),
  companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
  stages: [],
  csrfToken: 'csrf-1',
  mustChangePassword: false,
};

const LEAVE = '이 화면을 떠나면 입력한 내용이 사라집니다.';

afterEach(() => {
  cleanupAll();
  setCsrfToken(null);
});

async function open() {
  const quotes = createQuotationServer();
  const loggedOut = { count: 0 };
  setupDom();
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://x');
    if (url.pathname === '/api/v1/auth/me') return json(ME);
    if (url.pathname === '/api/v1/auth/logout') {
      loggedOut.count += 1;
      return new Response(null, { status: 204 });
    }
    return quotes.fetch(input, init);
  }) as typeof fetch);
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [`/quotes/${QID}`] });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('[data-slot="lines-edit"] tr[data-line-key]')).toBeTruthy());
  return { user, router, loggedOut };
}

type User = ReturnType<typeof userEvent.setup>;
const quantity = () => screen.getByLabelText('1행 수량') as HTMLInputElement;
async function edit(user: User) {
  await user.clear(quantity());
  await user.type(quantity(), '12');
  await screen.findByText(/저장되지 않은 변경 \d건/);
}

const fromNav = async (user: User) => {
  await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('button', { name: '로그아웃' }));
};
const fromAvatar = async (user: User) => {
  await user.click(screen.getByRole('button', { name: /사용자 메뉴/ }));
  await user.click(within(screen.getByRole('dialog', { name: '사용자 메뉴' })).getByRole('button', { name: '로그아웃' }));
};

describe.each([
  { from: '내비', logout: fromNav },
  { from: '아바타 메뉴', logout: fromAvatar },
])('견적 품목을 고치던 중 로그아웃($from)', ({ logout }) => {
  it('확인 창을 띄우고, `계속 입력`이면 세션도 입력도 그대로다', async () => {
    const { user, router, loggedOut } = await open();
    await edit(user);
    await logout(user);
    const dialog = await screen.findByRole('dialog', { name: LEAVE });
    expect(loggedOut.count).toBe(0);
    await user.click(within(dialog).getByRole('button', { name: '계속 입력' }));
    expect(screen.queryByRole('dialog', { name: LEAVE })).toBeNull();
    expect(quantity().value).toBe('12');
    expect(router.state.location.pathname).toBe(`/quotes/${QID}`);
    expect(loggedOut.count).toBe(0);
  });

  it('`나가기`면 로그아웃하고 로그인 화면으로 간다', async () => {
    const { user, router, loggedOut } = await open();
    await edit(user);
    await logout(user);
    await user.click(within(await screen.findByRole('dialog', { name: LEAVE })).getByRole('button', { name: '나가기' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(loggedOut.count).toBe(1);
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('dialog', { name: LEAVE })).toBeNull();
  });
});

describe('바꾼 것이 없으면', () => {
  it('바로 로그아웃한다', async () => {
    const { user, loggedOut } = await open();
    await fromNav(user);
    await screen.findByRole('heading', { name: '로그인' });
    expect(loggedOut.count).toBe(1);
  });
});
