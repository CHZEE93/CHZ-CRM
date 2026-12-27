// @vitest-environment jsdom
/**
 * 수정 권한만 회수돼 화면은 남는 경우(1차 작업의 추정, PM 결정 2026-12-27로 재현 시도). 권한이 줄면 받은 조회 결과를 버리고
 * 다시 읽지만 창은 내려가지 않고 입력이 남는다 — 추정은 재현되지 않았다. 창이 내려가게 바뀌면 여기서 드러난다. 실제 셸·인증으로 돌린다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { createFakeActivityServer } from '../src/dev/activity/fakeActivityServer';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { json, problem } from './helpers/fakeFetch';
import { grantsFor } from './helpers/permissionTable';
import { SESSION } from './helpers/session';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** 창이 내려갔다면 떴어야 하는 안내 — 지금은 내려가지 않는다 */
const LOST = '입력하던 내용은 저장되지 않았습니다.';

const SCREENS = {
  account: { server: () => createFakeCustomerServer({ role: 'rep' }).fetch, path: '/accounts/a-1001', re: /accounts/, revoke: 'account.update' },
  lead: { server: () => createFakeLeadServer().fetch, path: '/leads/l-0233', re: /leads/, revoke: 'lead.update' },
  activity: { server: () => createFakeActivityServer(createFakeCustomerServer({ role: 'rep' })).fetch, path: '/activities', re: /activit/, revoke: 'activity.update' },
  task: { server: () => createFakeTaskServer().fetch, path: '/tasks?task=t-1', re: /tasks/, revoke: 'task.update' },
  opp: { server: () => createFakeOpportunityServer().fetch, path: '/opportunities/op-0412', re: /opportunit/, revoke: 'opportunity.update' },
};

async function run(kind: keyof typeof SCREENS, trigger: 'save' | 'other') {
  const screenOf = SCREENS[kind];
  const gets: string[] = [];
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const inner = screenOf.server();
  let revoked = false;
  const me = () => ({ user: { id: FAKE_USERS.SALES_REP.id, email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: ['SALES_REP'], roleRefs: [{ code: 'SALES_REP', name: '영업 담당자' }], permissions: grantsFor('SALES_REP').filter((g) => !(revoked && g.permission === screenOf.revoke)), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const method = init?.method ?? 'GET';
    if (p.endsWith('/auth/me')) return json(me());
    if (p.endsWith('/probe') || (method !== 'GET' && screenOf.re.test(p))) {
      revoked = true;
      return problem(403, 'FORBIDDEN');
    }
    if (method === 'GET') gets.push(p);
    return inner(input, init);
  }) as typeof fetch);
  const { api } = await import('../src/api');
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [screenOf.path] });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  if (kind === 'activity') await user.click(await waitFor(() => { const el = document.querySelector<HTMLElement>('[data-activity-open]'); expect(el).toBeTruthy(); return el!; }));
  if (kind === 'task') await user.click(await screen.findByRole('button', { name: /더보기/ }));
  await user.click(await screen.findByRole(kind === 'task' ? 'menuitem' : 'button', { name: '수정' }));
  const detailGets = () => gets.filter((p) => /\/[^/]+\/[a-z]+-\d+$/.test(p)).length;
  const before = detailGets();
  const box = await waitFor(() => {
    const b = document.querySelector<HTMLInputElement>('[data-slot="modal-form"] input[type="text"]:not([role="combobox"]):not([inputmode])');
    expect(b).toBeTruthy();
    return b!;
  });
  await user.type(box, 'QAINPUT');
  if (trigger === 'save') await user.click(document.querySelector<HTMLElement>('[data-slot="modal-form"] [data-action="submit"]')!);
  else void api.get('/probe').catch(() => {});
  // 권한을 다시 읽고 화면이 다시 조회할 때까지
  await new Promise((r) => setTimeout(r, 800));
  expect(detailGets()).toBeGreaterThanOrEqual(before);
  return { modal: document.querySelector('[data-slot="modal-form"]') };
}

describe('수정 권한만 회수돼 화면은 남는다', () => {
  it.each((['account', 'lead', 'opp', 'activity', 'task'] as const).flatMap((k) => (['save', 'other'] as const).map((t) => [k, t] as const)))('%s %s 403 뒤에도 창과 입력이 그대로다', async (kind, trigger) => {
    const { modal } = await run(kind, trigger);
    expect(modal?.querySelector<HTMLInputElement>('input[type="text"]:not([role="combobox"]):not([inputmode]), textarea')).toBeTruthy();
    expect([...modal!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')].some((i) => i.value.includes('QAINPUT'))).toBe(true);
    expect(document.body.textContent).not.toContain(LOST);
  });
});
