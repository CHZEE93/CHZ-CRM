// @vitest-environment jsdom
/**
 * QA2-P6-02: 열어 본 상세를 다시 조회해 404·403이 오면 캐시에 남은 옛 내용을 내리고 없음·권한 없음 안내를 보인다(screen-spec §10).
 * 500·네트워크 오류에는 보던 내용을 유지한다. 처리 자리는 QueryClient 하나(api/query.ts) — 화면마다 따로 두지 않는다.
 *
 * 다시 조회하는 길: ① 다른 화면에 갔다가 staleTime(15초) 뒤 뒤로 가기(또는 서랍 다시 열기) ② 창 포커스.
 * 시간은 `Date.now`만 앞당긴다(대기 없음). 네트워크는 개발용 가짜 응답 계층(fetch 대역).
 */
import { QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { createQueryClient } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { UserProvider } from '../src/auth/UserContext';
import type { CurrentUser } from '../src/auth/user';
import { createFakeActivityServer } from '../src/dev/activity/fakeActivityServer';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { createFakeQuotationServer } from '../src/dev/quotation/fakeQuotationServer';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { json, problem } from './helpers/fakeFetch';

type Fetch = typeof globalThis.fetch;
type Failure = 404 | 403 | 500 | 'network';

const PRODUCT_ID = '00000000-0000-4000-8000-000000000001';
const productFetch: Fetch = async (input) => {
  const url = new URL(String(input), 'http://x');
  if (url.pathname.endsWith(`/products/${PRODUCT_ID}`)) {
    return json({
      version: 3, id: PRODUCT_ID, code: 'P-001', name: '남의상품', type: 'GOODS', uomId: PRODUCT_ID, uomCode: 'EA', uomName: '개', basePrice: '1000.0000',
      defaultTaxRateId: null, defaultTaxRateCode: null, defaultTaxRate: null, isActive: true, isSellable: true, masterSource: 'CRM',
      availableActions: [{ action: 'update', enabled: true, reasonCode: null }],
    });
  }
  return json({ items: [] });
};

const integrationFetch = (): Fetch => {
  const fake = createIntegrationFake();
  return async (input, init) => {
    const res = fake.handle({ method: init?.method ?? 'GET', url: new URL(String(input), 'http://x').href, headers: {}, body: undefined });
    return json(JSON.parse(res.body), res.status);
  };
};

interface Case {
  name: string;
  /** 안내의 대상 이름 */
  noun: string;
  user?: keyof typeof FAKE_USERS;
  server: () => Fetch;
  path: string;
  /** 단건 조회 경로 */
  single: RegExp;
  /** 단건 응답에서 화면에 남으면 안 되는 값 */
  secret: 'name' | 'companyName' | 'title' | 'subject' | 'quoteNumber' | 'body';
  /** 서랍이면 여는 동작(목록에서 누르기) */
  openDrawer?: () => Promise<HTMLElement>;
  drawer?: boolean;
}

const clickFirst = (selector: string) => async () => {
  const el = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(selector);
    expect(found).toBeTruthy();
    return found!;
  });
  await userEvent.click(el);
  return el;
};

const CASES: Case[] = [
  { name: '고객사', noun: '고객사를', server: () => createFakeCustomerServer({ role: 'rep' }).fetch, path: '/accounts/a-1001', single: /\/accounts\/a-1001$/, secret: 'name' },
  { name: '담당자', noun: '담당자를', server: () => createFakeCustomerServer({ role: 'rep' }).fetch, path: '/contacts/c-0001', single: /\/contacts\/c-0001$/, secret: 'name' },
  { name: 'Lead', noun: 'Lead를', server: () => createFakeLeadServer().fetch, path: '/leads/l-0233', single: /\/leads\/l-0233$/, secret: 'companyName' },
  { name: '영업기회', noun: '영업기회를', server: () => createFakeOpportunityServer().fetch, path: '/opportunities/op-0412', single: /\/opportunities\/op-0412$/, secret: 'name' },
  { name: '견적', noun: '견적을', server: () => createFakeQuotationServer().fetch, path: '/quotes/q-1', single: /\/quotations\/[^/]+$/, secret: 'quoteNumber' },
  { name: '상품', noun: '상품을', user: 'ADMIN', server: () => productFetch, path: `/products/${PRODUCT_ID}`, single: /\/products\/[^/]+$/, secret: 'name' },
  { name: 'Task 서랍', noun: 'Task를', server: () => createFakeTaskServer().fetch, path: '/tasks?task=t-1', single: /\/tasks\/t-1$/, secret: 'title', drawer: true },
  {
    name: '활동 서랍', noun: '활동을', server: () => createFakeActivityServer(createFakeCustomerServer({ role: 'rep' })).fetch, path: '/activities', single: /\/activities\/[^/]+$/, secret: 'subject', drawer: true,
    openDrawer: clickFirst('[data-activity-open]'),
  },
  {
    name: '연동 요청 서랍', noun: '연동 요청을', user: 'INTEGRATION_OPERATOR', server: integrationFetch, path: '/admin/integrations', single: /\/integration\/requests\/(?!summary)[^/]+$/, secret: 'quoteNumber', drawer: true,
    openDrawer: clickFirst('tr[data-row-id] [data-row-link]'),
  },
];

/** 단건 조회만 바꿔 끼운다. `fail`이 정해지기 전에는 그대로 통과하고, 지나간 응답 본문을 기억한다 */
function wrap(c: Case) {
  const inner = c.server();
  const state: { fail: Failure | null; seen: Record<string, unknown> | null; singles: number } = { fail: null, seen: null, singles: 0 };
  const fetch: Fetch = async (input, init) => {
    const path = new URL(String(input), 'http://x').pathname;
    if ((init?.method ?? 'GET') === 'GET' && c.single.test(path)) {
      state.singles += 1;
      if (state.fail === 'network') throw new TypeError('network');
      if (state.fail) return problem(state.fail, state.fail === 404 ? 'NOT_FOUND' : state.fail === 403 ? 'FORBIDDEN' : 'INTERNAL_ERROR');
      const res = await inner(input, init);
      const body = (await res.clone().json()) as Record<string, unknown>;
      state.seen = body;
      return res;
    }
    return inner(input, init);
  };
  return { fetch, state };
}

let offset = 0;
const realNow = Date.now.bind(Date);

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  offset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(c: Case) {
  const srv = wrap(c);
  vi.stubGlobal('fetch', srv.fetch);
  const user: CurrentUser = FAKE_USERS[c.user ?? 'SALES_REP'];
  const router = createMemoryRouter(buildRoutes([], [], { auth: false }), { initialEntries: [c.path] });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <UserProvider initialUser={user}>
        <RouterProvider router={router} />
      </UserProvider>
    </QueryClientProvider>,
  );
  if (c.openDrawer) await c.openDrawer();
  const area = () => (c.drawer ? document.querySelector<HTMLElement>('.c-layer')! : document.getElementById('main')!);
  let secret = '';
  await waitFor(() => {
    const v = srv.state.seen;
    const raw = c.secret === 'quoteNumber' ? ((v?.quoteNumber ?? (v?.quotation as { quoteNumber?: string } | undefined)?.quoteNumber) as string | undefined) : (v?.[c.secret] as string | undefined);
    expect(raw).toBeTruthy();
    secret = raw!;
    expect(area().textContent).toContain(secret);
  });
  return { srv, router, area, secret: () => secret };
}

const focusAgain = () =>
  act(() => {
    offset += 16_000;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

const gone = (c: Case, status: 404 | 403) => (status === 403 ? '이 화면을 볼 권한이 없습니다.' : `${c.noun} 찾을 수 없습니다.`);

async function expectGone(c: Case, env: Awaited<ReturnType<typeof open>>, status: 404 | 403) {
  await waitFor(() => expect(env.area().textContent).toContain(gone(c, status)));
  expect(env.area().textContent).not.toContain(env.secret());
  expect(document.title).not.toContain(env.secret());
  expect(within(env.area()).queryByRole('button', { name: /^(수정|재시도)$/ })).toBeNull();
}

describe.each(CASES)('$name: 다시 조회가 404·403이면 옛 내용을 내린다', (c) => {
  it.each([404, 403] as const)('창 포커스 재조회 %i', async (status) => {
    const env = await open(c);
    env.srv.state.fail = status;
    await focusAgain();
    await expectGone(c, env, status);
  });

  it.each([404, 403] as const)('다른 화면에 갔다가 16초 뒤 돌아온 재조회 %i', async (status) => {
    const env = await open(c);
    if (c.openDrawer) {
      // 목록에서 연 서랍: 닫았다가 다시 연다
      await userEvent.click(env.area().querySelector<HTMLElement>('[data-action="drawer-dismiss"]')!);
      await waitFor(() => expect(document.querySelector('.c-layer')).toBeNull());
      env.srv.state.fail = status;
      offset += 16_000;
      await c.openDrawer();
    } else {
      await act(() => env.router.navigate('/settings'));
      env.srv.state.fail = status;
      offset += 16_000;
      await act(() => env.router.navigate(-1));
    }
    await expectGone(c, env, status);
  });

  it.each([500, 'network'] as const)('재조회 %s이면 보던 내용을 유지한다', async (failure) => {
    const env = await open(c);
    env.srv.state.fail = failure;
    const before = env.srv.state.singles;
    await focusAgain();
    // 일시 오류는 다시 시도한 뒤 실패로 끝난다(네트워크 2번) — 요청이 다 끝난 것을 본다
    await waitFor(() => expect(env.srv.state.singles).toBe(before + (failure === 'network' ? 3 : 1)), { timeout: 5000 });
    expect(env.area().textContent).toContain(env.secret());
  });
});

describe('수정 중에 404·403', () => {
  it.each([404, 403] as const)('고객사 수정 창에 입력 중이어도 창과 내용을 내린다(이탈 확인 없음) — %i', async (status) => {
    const c = CASES[0]!;
    const env = await open(c);
    await userEvent.click(within(env.area()).getByRole('button', { name: '수정' }));
    await userEvent.type(await screen.findByLabelText(/^전화/), '02-000-0000');
    env.srv.state.fail = status;
    await focusAgain();
    await expectGone(c, env, status);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// ---------------------------------------------------------------- QA2-P6-05: 입력하던 것이 사라졌음을 알린다

const LOST = '입력하던 내용은 저장되지 않았습니다.';
const EDITABLE = CASES.filter((c) => ['고객사', '담당자', 'Lead', '영업기회', '상품', 'Task 서랍'].includes(c.name));
const INPUT = 'QA-저장안된입력';

async function openEdit(env: Awaited<ReturnType<typeof open>>) {
  // Task 서랍의 `수정`은 `⋯` 안에 있다
  const more = within(env.area()).queryByRole('button', { name: '더보기' });
  if (!within(env.area()).queryByRole('button', { name: '수정' }) && more) await userEvent.click(more);
  await userEvent.click(within(document.body).getByRole(more && !within(env.area()).queryByRole('button', { name: '수정' }) ? 'menuitem' : 'button', { name: '수정' }));
  return waitFor(() => {
    // 첫 글자 칸(이름류) — 금액·날짜 칸은 글자를 받지 않아 바꾼 것이 생기지 않는다
    const box = [...document.querySelectorAll<HTMLInputElement>('[data-slot="modal-form"] input[type="text"]:not([role="combobox"]):not([inputmode]):not(:disabled)')].at(0);
    expect(box).toBeTruthy();
    return box!;
  });
}

describe.each(EDITABLE)('$name: 수정 중 대상이 사라지면 저장되지 않았다고 알린다', (c) => {
  it.each([404, 403] as const)('입력하던 창이 내려간 %i — 안내를 보이고 옛 내용·입력값은 다시 보이지 않는다', async (status) => {
    const env = await open(c);
    const box = await openEdit(env);
    await userEvent.type(box, INPUT);
    expect(box.value).toContain(INPUT); // 입력이 실제로 들어갔다
    env.srv.state.fail = status;
    await focusAgain();
    await expectGone(c, env, status);
    await waitFor(() => expect(env.area().textContent).toContain(LOST));
    expect(document.body.textContent).not.toContain(INPUT);
    expect([...document.querySelectorAll('input, textarea')].some((el) => (el as HTMLInputElement).value.includes(INPUT))).toBe(false);
  });

  it('바꾼 것 없이 열어 둔 창이 내려가면 알리지 않는다', async () => {
    const env = await open(c);
    await openEdit(env);
    env.srv.state.fail = 404;
    await focusAgain();
    await expectGone(c, env, 404);
    expect(env.area().textContent).not.toContain(LOST);
  });
});

describe('저장 안 됨 안내는 그 자리에서만', () => {
  const c = CASES.find((x) => x.name === '영업기회')!;

  it('다른 화면에 갔다가 돌아와 다시 본 없음 화면에는 남지 않는다', async () => {
    const env = await open(c);
    await userEvent.type(await openEdit(env), INPUT);
    env.srv.state.fail = 404;
    await focusAgain();
    await waitFor(() => expect(env.area().textContent).toContain(LOST));
    await act(() => env.router.navigate('/settings'));
    offset += 16_000;
    await act(() => env.router.navigate(-1));
    await expectGone(c, env, 404);
    expect(env.area().textContent).not.toContain(LOST);
  });
});
