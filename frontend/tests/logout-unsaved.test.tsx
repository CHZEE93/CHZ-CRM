// @vitest-environment jsdom
/**
 * 저장하지 않은 입력이 있을 때의 로그아웃 — 화면 이탈과 같은 확인 창(screen-spec §10 `저장되지 않은 변경`).
 * 확인하기 전에는 서버 세션을 끝내지 않는다. 실제 셸·인증(AuthProvider)으로 돌린다.
 * 확인은 `LeaveGuard` 한 곳이 맡는다. 마지막 시험이 소스를 훑어 이 파일의 화면 목록(`GUARDS`)에 없는 편집 화면이 생기면 실패한다.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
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
import { SESSION } from './helpers/session';
import { grantsFor } from './helpers/permissionTable';
import { QID, cleanupAll, createQuotationServer, setupDom } from './helpers/quotationEnv';

const LEAVE = '이 화면을 떠나면 입력한 내용이 사라집니다.';

const me = (role: 'SALES_REP' | 'ADMIN'): MeOut => ({
  user: { id: 'u-eunsol', email: 'rep@example.invalid', displayName: '지은솔' },
  company: { id: '0192a8f0-0000-7000-8000-000000000001', name: '테스트 기업' },
  roles: [role],
  roleRefs: [{ code: role, name: role }],
  permissions: grantsFor(role),
  session: SESSION,
  companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
  stages: [],
  csrfToken: 'csrf-1',
  mustChangePassword: false,
});

type User = ReturnType<typeof userEvent.setup>;
type Fetch = typeof globalThis.fetch;

const company: Fetch = async () =>
  json({ id: 'c1', name: '데모 기업', baseCurrency: 'KRW', baseCurrencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR', settings: {}, version: 1, availableActions: [{ action: 'update', enabled: true, reasonCode: null }] });

const ROLE = {
  id: 'r-custom', code: 'CUSTOM_1', name: '지원 담당', isSystem: false, isActive: true, assignedCount: 1, version: 1,
  permissions: [{ permission: 'lead.read', grants: [], allowedScopes: ['OWN', 'COMPANY'], editable: true, lockedReason: null, lockedMessage: null, scopeBoundBy: [], scopeBoundMode: null, defaultGrants: null, notice: null }],
  availableActions: [{ action: 'update-permissions', enabled: true, reasonCode: null }],
};
const roles: Fetch = async (input) => json(new URL(String(input), 'http://x').pathname.endsWith('/admin/roles') ? { items: [ROLE] } : ROLE);

const empty: Fetch = async () => json({ items: [], page: 1, pageSize: 50, total: 0 });

interface Screen {
  name: string;
  /** `LeaveGuard`를 그리는 소스 파일 */
  source: string;
  role: 'SALES_REP' | 'ADMIN';
  path: string;
  server: () => Fetch;
  /** 저장하지 않은 입력을 만들고, 지금 입력값을 읽는 함수를 돌려준다 */
  edit: (user: User) => Promise<() => string>;
}

const found = <T extends Element>(selector: string) =>
  waitFor(() => {
    const el = document.querySelector<T>(selector);
    expect(el).toBeTruthy();
    return el!;
  });

const typeInto = async (user: User, el: HTMLInputElement, text: string) => {
  await user.clear(el);
  await user.type(el, text);
  return () => el.value;
};

const GUARDS: Screen[] = [
  {
    name: '견적 품목', source: 'quotation/LineEditor.tsx', role: 'SALES_REP', path: `/quotes/${QID}`, server: () => createQuotationServer().fetch,
    edit: async (user) => typeInto(user, await found<HTMLInputElement>('input[aria-label="1행 수량"]'), '12'),
  },
  {
    name: '기업 설정', source: 'admin/CompanyPage.tsx', role: 'ADMIN', path: '/admin/company', server: () => company,
    edit: async (user) => typeInto(user, (await screen.findByDisplayValue('데모 기업')) as HTMLInputElement, '바꾼 이름'),
  },
  {
    name: '역할 권한 편집표', source: 'admin/RolesPage.tsx', role: 'ADMIN', path: '/admin/roles?role=r-custom', server: () => roles,
    edit: async (user) => {
      const select = await found<HTMLSelectElement>('tr[data-permission="lead.read"] select');
      await user.selectOptions(select, 'OWN');
      return () => select.value;
    },
  },
  {
    // 입력 모달(`ModalForm`·`InlineForm`)은 모두 같은 장치다 — 하나로 확인한다
    name: '입력 모달(고객사 등록)', source: 'forms/modal.tsx', role: 'SALES_REP', path: '/accounts', server: () => empty,
    edit: async (user) => {
      await user.click((await screen.findAllByRole('button', { name: /＋ 신규 고객사/ }))[0]!);
      return typeInto(user, await found<HTMLInputElement>('[data-slot="modal-form"] input[type="text"]'), '새 고객');
    },
  },
];

afterEach(() => {
  cleanupAll();
  setCsrfToken(null);
});

async function open(s: Screen) {
  const inner = s.server();
  const loggedOut = { count: 0 };
  setupDom();
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://x');
    if (url.pathname === '/api/v1/auth/me') return json(me(s.role));
    if (url.pathname === '/api/v1/auth/logout') {
      loggedOut.count += 1;
      return new Response(null, { status: 204 });
    }
    return inner(input, init);
  }) as typeof fetch);
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [s.path] });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('navigation', { name: '주 메뉴', hidden: true });
  return { user, router, loggedOut };
}

// jsdom은 모달의 딤이 클릭을 막지 않는다. 모달이 열린 동안에도 장치가 묻는지까지 본다
const fromNav = async (user: User) => {
  await user.click(within(screen.getByRole('navigation', { name: '주 메뉴', hidden: true })).getByRole('button', { name: '로그아웃', hidden: true }));
};
const fromAvatar = async (user: User) => {
  await user.click(screen.getByRole('button', { name: /사용자 메뉴/, hidden: true }));
  await user.click(within(screen.getByRole('dialog', { name: '사용자 메뉴', hidden: true })).getByRole('button', { name: '로그아웃', hidden: true }));
};

describe.each(GUARDS)('$name: 입력 중 로그아웃', (s) => {
  it.each([
    { from: '내비', logout: fromNav },
    { from: '아바타 메뉴', logout: fromAvatar },
  ])('$from — 확인 창을 띄우고, `계속 입력`이면 세션도 입력도 그대로다', async ({ logout }) => {
    const { user, router, loggedOut } = await open(s);
    const value = await s.edit(user);
    const before = value();
    await logout(user);
    const dialog = await screen.findByRole('dialog', { name: LEAVE });
    expect(loggedOut.count).toBe(0);
    await user.click(within(dialog).getByRole('button', { name: '계속 입력' }));
    expect(screen.queryByRole('dialog', { name: LEAVE })).toBeNull();
    expect(value()).toBe(before);
    expect(router.state.location.pathname).toBe(s.path.split('?')[0]);
    expect(loggedOut.count).toBe(0);
  });

  it('`나가기`면 로그아웃하고 로그인 화면으로 간다', async () => {
    const { user, router, loggedOut } = await open(s);
    await s.edit(user);
    await fromNav(user);
    await user.click(within(await screen.findByRole('dialog', { name: LEAVE })).getByRole('button', { name: '나가기' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(loggedOut.count).toBe(1);
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('dialog', { name: LEAVE })).toBeNull();
  });
});

describe('바꾼 것이 없으면', () => {
  it('바로 로그아웃한다', async () => {
    const { user, loggedOut } = await open(GUARDS[1]!);
    await screen.findByDisplayValue('데모 기업');
    await fromNav(user);
    await screen.findByRole('heading', { name: '로그인' });
    expect(loggedOut.count).toBe(1);
  });
});

describe('편집 화면 목록', () => {
  const src = path.resolve(import.meta.dirname, '../src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.tsx') && !f.startsWith('dev/'));
  const read = (f: string) => readFileSync(path.join(src, f), 'utf8');

  it('`LeaveGuard`를 그리는 파일은 위 목록이 전부다', () => {
    expect(files.filter((f) => /<LeaveGuard\b/.test(read(f))).sort()).toEqual(GUARDS.map((g) => g.source).sort());
  });

  it('폼(`useAppForm`)을 쓰는 화면은 모두 이탈 확인이 있는 틀을 쓴다(로그인·비밀번호 화면 제외)', () => {
    const forms = files.filter((f) => !f.startsWith('auth/') && !f.startsWith('forms/') && /useAppForm(<|\()/.test(read(f)));
    expect(forms.length).toBeGreaterThan(10);
    expect(forms.filter((f) => !/<(ModalForm|InlineForm|LeaveGuard)\b/.test(read(f)))).toEqual([]);
  });
});
