// 입력 미저장 안내 확인 공통(lost-input-matrix, 관리·상품·연동 화면 시험) — 가짜 서버로만 본다. 바뀐 뒤의 응답은 늦게 온다.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { expect, vi } from 'vitest';
import { createQueryClient } from '../../src/api';
import { buildRoutes } from '../../src/app/routes';
import { AuthProvider } from '../../src/auth/AuthProvider';
import { INPUT_LOST_TEXT } from '../../src/forms/unsaved';
import { json, problem } from './fakeFetch';
import { grantsFor } from './permissionTable';
import { SESSION } from './session';

type RoleCode = Parameters<typeof grantsFor>[0];

export interface Surface {
  name: string;
  path: string;
  server: () => typeof fetch;
  /** 차례로 누를 것(글자 앞부분, `[`가 있으면 CSS 선택자) */
  open: string[];
  read: string;
  /** 대상의 GET */
  target: RegExp;
  role?: RoleCode;
  /** 로그인한 사용자 id(기본은 역할에 맞춘 값) */
  userId?: string;
  /** 1100px 이상에서만 열리는 화면 */
  wide?: boolean;
}

export const TRIGGERS = ['404', '403', '범위 축소(계속 보임)', '범위 축소(안 보임)'] as const;
export type Trigger = (typeof TRIGGERS)[number];

/** 적을 칸 — 글자 칸이 먼저, 없으면 날짜·금액·선택 칸 */
const FIELDS = [
  'textarea:not(:disabled):not([readonly])',
  'input:is([type="text"], :not([type])):not(:disabled):not([readonly]):not([role="combobox"]):not([inputmode])',
  'input[inputmode]:not(:disabled):not([readonly]):not([role="combobox"])',
  'input[type="date"]:not(:disabled)',
  'select:not(:disabled)',
  'input[type="checkbox"]:not(:disabled)',
];
const textOf = (b: Element) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim();
const clickables = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="menu"] button, [role="menuitem"], main button, [data-activity-open]')];
const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** `saveStatus`를 주면 권한·대상을 바꾸지 않고, 입력한 뒤 저장을 눌러 그 상태로 거절한다(대상의 GET도 그 뒤로 같다) */
export async function run(s: Surface, trigger: Trigger | null, opts: { saveStatus?: 404 | 403;  /** 권한이 바뀌기 전에 사용자가 창을 닫는다(변경 확인 포함) */ closeFirst?: boolean } = {}) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const inner = s.server();
  let changed = false;
  let saving = false;
  const role: RoleCode = s.role ?? 'SALES_MANAGER';
  const me = () => ({
    user: { id: s.userId ?? (role === 'SALES_REP' ? 'u-eunsol' : 'u-manager'), email: 'a@example.invalid', displayName: '지' },
    company: { id: 'c', name: '테스트' },
    roles: [role],
    roleRefs: [],
    permissions: grantsFor(role)
      .filter((g) => !(changed && trigger === '403' && g.permission === s.read))
      // 처음에는 기업 전체로 둔다 — 원래 본인 범위인 역할은 좁혀도 바뀌는 것이 없어 시험이 비게 된다
      .map((g) => (g.permission === s.read ? { ...g, scope: changed && trigger?.startsWith('범위') ? 'OWN' : 'COMPANY' } : g)),
    session: SESSION,
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [],
    csrfToken: 't',
    mustChangePassword: false,
  });
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const get = (init?.method ?? 'GET') === 'GET';
    if (p.endsWith('/auth/me')) return json(me());
    if (p.endsWith('/probe')) return problem(403, 'FORBIDDEN');
    if (changed) await new Promise((r) => setTimeout(r, 60));
    if (changed && get && s.target.test(p)) {
      if (trigger === '404' || trigger === '범위 축소(안 보임)') return problem(404, 'NOT_FOUND');
      if (trigger === '403') return problem(403, 'FORBIDDEN');
    }
    if (saving && (!get || s.target.test(p))) return opts.saveStatus === 404 ? problem(404, 'NOT_FOUND') : problem(403, 'FORBIDDEN');
    return inner(input, init);
  }) as typeof fetch);
  const { api } = await import('../../src/api');
  const { user, qc } = await open(s);
  // 상단바의 사용자 메뉴도 role=dialog다 — 창·서랍(.c-layer)만 본다
  const scope = () => [...document.querySelectorAll<HTMLElement>('.c-layer')].at(-1) ?? document.querySelector<HTMLElement>('main')!;
  // 서랍 위에 창을 열 때 서랍 자체는 입력 창이 아니다 — 마지막 창에서 고른다
  const field = await waitFor(
    () => {
      const f = FIELDS.map((q) => scope().querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(q)).find(Boolean);
      expect(f, '적을 칸').toBeTruthy();
      return f!;
    },
    { timeout: 1500 },
  );
  if (field instanceof HTMLSelectElement) {
    const other = await waitFor(() => {
      const o = [...field.options].find((x) => !x.disabled && x.value !== '' && x.value !== field.value);
      expect(o, '고를 값').toBeTruthy();
      return o!;
    });
    await user.selectOptions(field, other.value);
  } else if (field.type === 'checkbox') await user.click(field);
  else if (field.type === 'date') fireEvent.change(field, { target: { value: '2099-01-02' } });
  else await user.type(field, field.getAttribute('inputmode') ? '7' : 'QAINPUT');
  await pause(50);
  const state = () => (field.type === 'checkbox' ? String((field as HTMLInputElement).checked) : field.value);
  const typed = state();
  if (opts.closeFirst) {
    await user.click(scope().querySelector<HTMLElement>('[data-action="cancel"]')!);
    await user.click(document.querySelector<HTMLElement>('[data-action="discard"]')!);
  }
  if (opts.saveStatus) {
    saving = true;
    await user.click(scope().querySelector<HTMLElement>('[data-action="submit"]')!);
    await pause(300);
    const alert = field.isConnected ? (field.closest('.c-layer')?.querySelector('[role="alert"]')?.textContent ?? '') : '';
    return { kept: field.isConnected && state() === typed, notice: false, alert };
  }
  changed = true;
  if (trigger === '404') await act(async () => void qc.invalidateQueries());
  else await act(async () => void api.get('/probe').catch(() => {}));
  await pause(700);
  const kept = field.isConnected && state() === typed;
  const notice = document.body.textContent!.includes(INPUT_LOST_TEXT);
  return { kept, notice, alert: '' };
}


/** 화면을 그리고 `open`의 것을 차례로 누른다. 가짜 서버(`fetch`)는 부르는 쪽이 건다 */
async function open(s: Surface) {
  const qc = createQueryClient();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={createMemoryRouter(buildRoutes(), { initialEntries: [s.path] })} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  for (const label of s.open) {
    const el = await waitFor(() => {
      const found = label.includes('[') ? document.querySelector<HTMLElement>(label) : (clickables().find((b) => textOf(b) === label) ?? clickables().find((b) => textOf(b).startsWith(label)));
      expect(found, `여는 버튼 ${label}`).toBeTruthy();
      return found!;
    });
    await user.click(el);
    await pause(30);
  }
  return { user, qc };
}

/** 로그인한 채 그 창까지 연다(응답을 바꾸지 않는다) */
export async function openSurface(s: Surface) {
  const inner = s.server();
  const role: RoleCode = s.role ?? 'SALES_MANAGER';
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/auth/me') ? json({ user: { id: 'u-manager', email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: [role], roleRefs: [], permissions: grantsFor(role), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false }) : inner(input, init)) as typeof fetch);
  return open(s);
}
