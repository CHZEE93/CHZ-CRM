// @vitest-environment jsdom
/**
 * 저장이 거절된 창 붙들기(QA2-P7-09, screen-spec §10) — 거절 뒤에도 남고 닫을 때 내려간다 · 저장하지 않고 요약 보기로 읽히면
 * 창이 내려가고 미저장 줄 · 저장의 답보다 화면이 먼저 바뀌는 순서 · 수정할 수 없게 된 품목 편집 · 영업기회에서 연 수락 창.
 * 가짜 서버로만 본 것이다. 다시 읽은 응답·거절은 늦게 온다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { INPUT_LOST_TEXT } from '../src/forms/unsaved';
import { acceptServer } from './helpers/acceptFromOpportunity';
import { json, problem } from './helpers/fakeFetch';
import { reshape, type Shape } from './helpers/lostInput';
import { grantsFor } from './helpers/permissionTable';
import { createQuotationServer, QID } from './helpers/quotationEnv';
import { SESSION } from './helpers/session';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface World {
  /** 대상의 조회를 이 모양으로 바꾼다 */
  shape: Shape | null;
  /** 저장이 받을 답(없으면 가짜 서버) */
  write: { status: 403 | 404 | 500; ms: number } | null;
}

async function boot(path: string, inner: typeof fetch, target: RegExp, read: string, role: Parameters<typeof grantsFor>[0] = 'SALES_MANAGER') {
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const world: World = { shape: null, write: null };
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const get = (init?.method ?? 'GET') === 'GET';
    if (p.endsWith('/auth/me'))
      return json({ user: { id: 'u-manager', email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: [role], roleRefs: [], permissions: grantsFor(role), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
    if (!get && world.write && p !== '/api/v1/quotations/calculate' && !p.endsWith('/quotations/calculate')) {
      const { status, ms } = world.write;
      await wait(ms);
      return problem(status, status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : 'INTERNAL_ERROR');
    }
    const res = await inner(input, init);
    if (!get || !world.shape || !res.ok || !target.test(p)) return res;
    await wait(60);
    const next = reshape(await res.clone().json(), world.shape, read);
    return next ? new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } }) : res;
  }) as typeof fetch);
  const qc = createQueryClient();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={createMemoryRouter(buildRoutes(), { initialEntries: [path] })} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { world, qc, user, reread: () => act(async () => void qc.invalidateQueries()) };
}

const dialog = () => document.querySelector<HTMLElement>('.c-layer');
const el = async (selector: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(selector);
    expect(found, selector).toBeTruthy();
    return found!;
  });

const CASES = [
  { name: '고객사', path: '/accounts/a-0031', target: /\/accounts\/a-0031$/, read: 'account.read' },
  { name: '담당자', path: '/contacts/c-0001', target: /\/contacts\/c-0001$/, read: 'contact.read' },
] as const;

/** 수정 창을 열고 첫 글자 칸에 적는다 */
async function editing(c: (typeof CASES)[number]) {
  const app = await boot(c.path, createFakeCustomerServer({ role: 'manager' }).fetch, c.target, c.read);
  await app.user.click(await screen.findByRole('button', { name: '수정' }));
  const field = await el('.c-layer input[type="text"], .c-layer input:not([type])');
  await app.user.type(field, 'QAINPUT');
  await pause(30);
  return { ...app, field: field as HTMLInputElement, typed: (field as HTMLInputElement).value };
}

const fullHidden = () => {
  const full = document.querySelector<HTMLElement>('[data-access-level="FULL"]');
  return !full || full.parentElement!.style.display === 'none';
};

describe.each(CASES)('$name 수정 창과 요약 보기', (c) => {
  it('저장 404 뒤 창은 닫을 때까지 남는다 — 다시 읽혀도. 닫으면 요약 보기만 남고 미저장 줄은 없다', async () => {
    const { world, user, reread, field, typed } = await editing(c);
    world.shape = 'summary';
    world.write = { status: 404, ms: 80 };
    await user.click(await el('.c-layer [data-action="submit"]'));
    await pause(500);
    expect(field.isConnected && field.value).toBe(typed);
    expect(dialog()!.querySelector('[role="alert"]')).toBeTruthy();
    expect(document.querySelector('[data-access-level="SUMMARY"]'), '뒤 화면은 요약 보기').toBeTruthy();
    expect(fullHidden(), '전체 보기의 옛 내용은 보이지 않는다').toBe(true);
    await reread();
    await pause(400);
    expect(field.isConnected && field.value, '다시 읽혀도 남는다').toBe(typed);
    await user.click(await el('.c-layer [data-action="cancel"]'));
    await user.click(await el('[data-action="discard"]'));
    await pause(100);
    expect(dialog()).toBeNull();
    expect(document.querySelector('[data-access-level="FULL"]'), '전체 보기는 내려간다').toBeNull();
    expect(document.querySelector('[data-access-level="SUMMARY"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT);
  });

  it('저장하지 않고 요약 보기로 읽히면 창이 내려가고 미저장 줄이 뜬다', async () => {
    const { world, reread, field } = await editing(c);
    world.shape = 'summary';
    await reread();
    await waitFor(() => expect(field.isConnected).toBe(false));
    await waitFor(() => expect(document.body.textContent).toContain(INPUT_LOST_TEXT));
    expect(document.querySelector('[data-access-level="SUMMARY"]')).toBeTruthy();
  });

  it('적은 것이 없으면 요약 보기로 읽혀도 줄이 없다', async () => {
    const { world, user, reread } = await boot(c.path, createFakeCustomerServer({ role: 'manager' }).fetch, c.target, c.read);
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await el('.c-layer');
    world.shape = 'summary';
    await reread();
    await waitFor(() => expect(dialog()).toBeNull());
    await pause(100);
    expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT);
  });

  it.each([404, 403] as const)('저장의 답(%i)보다 요약 보기가 먼저 읽혀도 창이 남는다', async (status) => {
    const { world, user, reread, field, typed } = await editing(c);
    world.write = { status, ms: 500 };
    await user.click(await el('.c-layer [data-action="submit"]'));
    world.shape = 'summary';
    await reread();
    await pause(200);
    expect(field.isConnected && field.value, '답을 기다리는 동안').toBe(typed);
    await pause(700);
    expect(field.isConnected && field.value).toBe(typed);
    expect(dialog()!.querySelector('[role="alert"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT);
  });

  it('저장의 답을 기다리다 요약 보기로 읽히고 저장이 실패(500)하면 창이 내려가고 줄이 뜬다', async () => {
    const { world, user, reread, field } = await editing(c);
    world.write = { status: 500, ms: 400 };
    await user.click(await el('.c-layer [data-action="submit"]'));
    world.shape = 'summary';
    await reread();
    await waitFor(() => expect(field.isConnected).toBe(false), { timeout: 2000 });
    await waitFor(() => expect(document.body.textContent).toContain(INPUT_LOST_TEXT));
  });
});

describe('견적 품목 편집과 수정 권한', () => {
  const open = () => boot(`/quotes/${QID}`, createQuotationServer().fetch, new RegExp(`/quotations/${QID}$`), 'quotation.read', 'SALES_REP');
  const lineField = () => el('[data-slot="quotation-document"] input[inputmode]');

  it.each(['noActions', 'closed'] as const)('고친 표는 저장하지 않고 %s로 다시 읽혀도 남는다', async (shape) => {
    const { world, user, reread } = await open();
    const field = (await lineField()) as HTMLInputElement;
    await user.type(field, '7');
    const typed = field.value;
    world.shape = shape;
    await reread();
    await pause(500);
    expect(field.isConnected && field.value).toBe(typed);
    expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT);
  });

  it('고치지 않은 표는 읽기 전용이 된다', async () => {
    const { world, reread } = await open();
    const field = await lineField();
    world.shape = 'closed';
    await reread();
    await waitFor(() => expect(field.isConnected).toBe(false));
    await el('[data-slot="readonly-reason"]');
  });
});

describe('영업기회에서 연 고객 수락 창', () => {
  it('견적 목록을 다시 읽지 못하거나 비어 와도 창과 입력이 남는다', async () => {
    for (const list of ['gone', 'empty'] as const) {
      const state = { list: 'ok' as 'ok' | 'gone' | 'empty' };
      const app = await boot('/opportunities/op-0412', acceptServer(state), /\/opportunities\/op-0412$/, 'opportunity.read', 'SALES_REP');
      await app.user.click(await screen.findByRole('button', { name: /고객 수락 기록/ }));
      const field = (await el('.c-layer input[type="text"], .c-layer input:not([type]):not([role="combobox"])')) as HTMLInputElement;
      await app.user.type(field, 'QAINPUT');
      const typed = field.value;
      state.list = list;
      await app.reread();
      await pause(400);
      expect(field.isConnected && field.value, list).toBe(typed);
      cleanup();
      vi.unstubAllGlobals();
    }
  });
});
