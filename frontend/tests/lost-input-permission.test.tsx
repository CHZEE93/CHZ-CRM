// @vitest-environment jsdom
/**
 * QA2-P6-05(403): 권한이 회수돼 화면이 권한 없음으로 바뀌며 입력하던 창이 내려갈 때도 저장되지 않았다고 알린다.
 * 실제 셸·인증으로 돌린다 — 403 뒤 `/auth/me` 재조회로 권한이 줄어드는 길(P6 A-6)은 단건 재조회만으로는 만들 수 없다.
 */
import { QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { createFakeActivityServer } from '../src/dev/activity/fakeActivityServer';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { json, problem } from './helpers/fakeFetch';
import { grantsFor } from './helpers/permissionTable';

const realNow = Date.now.bind(Date);
let offset = 0;
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); focusManager.setFocused(undefined); });

async function run(kind: 'activity' | 'opp', mode: 'refetch' | 'save403') {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear(); offset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
  const inner = kind === 'opp' ? createFakeOpportunityServer().fetch : createFakeActivityServer(createFakeCustomerServer({ role: 'rep' })).fetch;
  const re = kind === 'opp' ? /opportunit|kanban|pipeline/ : /activit/;
  let fail = false;
  const me = () => ({ user: { id: FAKE_USERS.SALES_REP.id, email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: ['SALES_REP'], roleRefs: [{ code: 'SALES_REP', name: '영업 담당자' }], permissions: grantsFor('SALES_REP').filter((g) => !(fail && g.permission.startsWith(kind === 'opp' ? 'opportunity' : 'activity'))), session: { idleRemainingSeconds: 1800, absoluteRemainingSeconds: 43200, idleTimeoutSeconds: 1800 }, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const method = init?.method ?? 'GET';
    if (p.endsWith('/auth/me')) return json(me());
    if (mode === 'save403' && method !== 'GET' && re.test(p)) fail = true;
    if (fail && re.test(p)) return problem(403, 'FORBIDDEN');
    return inner(input, init);
  }) as typeof fetch);
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [kind === 'opp' ? '/opportunities/op-0412' : '/activities'] });
  const user = userEvent.setup();
  render(<QueryClientProvider client={createQueryClient()}><AuthProvider><RouterProvider router={router} /></AuthProvider></QueryClientProvider>);
  if (kind === 'activity') await user.click(await waitFor(() => { const el = document.querySelector<HTMLElement>('[data-activity-open]'); expect(el).toBeTruthy(); return el!; }));
  await user.click(await screen.findByRole('button', { name: '수정' }));
  const box = await waitFor(() => { const b = document.querySelector<HTMLInputElement>('[data-slot="modal-form"] input[type="text"]:not([role="combobox"]):not([inputmode])'); expect(b).toBeTruthy(); return b!; });
  await user.type(box, 'QAINPUT');
  if (mode === 'save403') await user.click(document.querySelector<HTMLElement>('[data-slot="modal-form"] [data-action="submit"]')!);
  else { fail = true; act(() => { offset += 16_000; focusManager.setFocused(false); focusManager.setFocused(true); }); }
  await waitFor(() => expect(document.getElementById("main")!.textContent).toContain("이 화면을 볼 권한이 없습니다."));
  expect(document.querySelector('[data-slot="modal-form"]')).toBeNull();
  await waitFor(() => expect(document.getElementById("main")!.textContent).toContain("입력하던 내용은 저장되지 않았습니다."));
  expect(document.body.textContent).not.toContain("QAINPUT");
}

describe.each([
  { kind: "activity" as const, name: "활동" },
  { kind: "opp" as const, name: "영업기회" },
])("$name 수정 중 권한 회수", ({ kind }) => {
  it("창 포커스 재조회 403", () => run(kind, "refetch"));
  it("저장 403 뒤 권한을 다시 읽어 화면이 내려간다", () => run(kind, "save403"));
});
