// @vitest-environment jsdom
/**
 * 수정 권한만 회수돼 화면은 남는 경우(1차 작업의 추정, PM 결정 2026-12-27로 재현 시도). 권한이 줄면 받은 조회 결과를 버리고
 * 다시 읽지만 창은 내려가지 않고 입력이 남는다 — 추정은 재현되지 않았다. 창이 내려가게 바뀌면 여기서 드러난다. 실제 셸·인증으로 돌린다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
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

/** 실서버처럼 다시 조회한 응답이 늦게 온다 — 곧바로 답하면 그 사이의 '불러오는 중' 화면이 그려지지 않아 창이 내려가는 것을 놓친다 */
const latency = () => new Promise((r) => setTimeout(r, 50));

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
    if (revoked) await latency();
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

describe('재개 창에서 이관 권한만 회수돼 403 (P7 §7) — 창과 사유가 남고 권한 안내를 보인다', () => {
  it('Lead', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
    sessionStorage.clear();
    const server = createFakeLeadServer({ role: 'manager' });
    server.leads.find((l) => l.id === 'l-0234')!.owner = { id: 'u-gone', name: '퇴사한 담당' };
    const inner = server.fetch;
    let revoked = false;
    const gets: string[] = [];
    const me = () => ({ user: { id: FAKE_USERS.SALES_MANAGER.id, email: 'm@example.invalid', displayName: '관' }, company: { id: 'c', name: '테스트' }, roles: ['SALES_MANAGER'], roleRefs: [{ code: 'SALES_MANAGER', name: '영업 관리자' }], permissions: grantsFor('SALES_MANAGER').filter((g) => !(revoked && g.permission === 'lead.transfer')), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://x').pathname;
      if (p.endsWith('/auth/me')) return json(me());
      if (p.endsWith('/lookups/assignable-members')) return json({ items: [{ userId: 'u-a', displayName: '갑', roles: [], transferEligible: true, leadTransferEligible: true, opportunityTransferEligible: true }] });
      if (p.endsWith('/actions/reopen')) {
        revoked = true;
        return problem(403, 'FORBIDDEN');
      }
      if ((init?.method ?? 'GET') === 'GET') gets.push(p);
      if (revoked) await latency();
      return inner(input, init);
    }) as typeof fetch);
    const router = createMemoryRouter(buildRoutes(), { initialEntries: ['/leads/l-0234'] });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole('button', { name: '재개' }));
    const d = await screen.findByRole('dialog');
    await user.type(within(d).getByLabelText('재개 사유'), 'QAINPUT');
    await user.selectOptions(await within(d).findByLabelText(/새 담당자/), 'u-a');
    const detailGets = () => gets.filter((p) => p.endsWith('/leads/l-0234')).length;
    const before = detailGets();
    await user.click(within(d).getByRole('button', { name: '재개' }));
    // 권한을 다시 읽고 화면이 다시 조회할 때까지
    await waitFor(() => expect(detailGets()).toBeGreaterThan(before));
    await new Promise((r) => setTimeout(r, 300));
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByLabelText('재개 사유') as HTMLTextAreaElement).value).toBe('QAINPUT');
    expect(dialog.textContent).toContain('이관 권한이 없어 새 담당자를 고를 수 없습니다.');
    expect(within(dialog).queryByLabelText(/새 담당자/)).toBeNull();
  });
});

describe('조회 범위가 줄면 지금처럼 보이던 값을 비우고 다시 읽는다 (P6 A-6)', () => {
  it('lead.read 기업 전체 → 본인: 새 응답이 올 때까지 옛 상세가 없다', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
    sessionStorage.clear();
    const inner = createFakeLeadServer({ role: 'manager' }).fetch;
    let narrowed = false;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const me = () => ({ user: { id: FAKE_USERS.SALES_MANAGER.id, email: 'm@example.invalid', displayName: '관' }, company: { id: 'c', name: '테스트' }, roles: ['SALES_MANAGER'], roleRefs: [{ code: 'SALES_MANAGER', name: '영업 관리자' }], permissions: grantsFor('SALES_MANAGER').map((g) => (narrowed && g.permission === 'lead.read' ? { ...g, scope: 'OWN' } : g)), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://x').pathname;
      if (p.endsWith('/auth/me')) return json(me());
      if (p.endsWith('/probe')) {
        narrowed = true;
        return problem(403, 'FORBIDDEN');
      }
      if (narrowed) await held;
      return inner(input, init);
    }) as typeof fetch);
    const { api } = await import('../src/api');
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={createMemoryRouter(buildRoutes(), { initialEntries: ['/leads/l-0234'] })} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: /남산정밀/ });
    void api.get('/probe').catch(() => {});
    await waitFor(() => expect(screen.queryByRole('heading', { name: /남산정밀/ })).toBeNull());
    release();
  });
});
