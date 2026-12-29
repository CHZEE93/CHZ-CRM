// @vitest-environment jsdom
/**
 * V9-FE 사용자·역할 — 목록(조건 ↔ URL)·서랍·등록(필수·12자·409 중복 이메일·비밀번호 비움)·이름 수정·역할 변경(세션 폐기 안내)·
 * 비활성/재활성·availableActions 사유(자기 자신·마지막 관리자)·권한별 버튼. 데이터는 이 파일의 작은 가짜 서버(가상 값만).
 */
import { describeLostSurvivesRecheck, describeSaveRefused, describeSaveRefusedReshaped, openSurface, run, type Surface, type Trigger } from './helpers/lostInput';
import { describeHeldTarget } from './helpers/heldTarget';
import { describeReloadUntouched } from './helpers/reloadUntouched';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/api/query';
import { buildRoutes } from '../src/app/routes';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { PERM, type CurrentUser } from '../src/auth/user';
import { UserProvider } from '../src/auth/UserContext';
import { json, problem } from './helpers/fakeFetch';

const ADMIN: CurrentUser = FAKE_USERS.ADMIN;
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const role = (code: string, name: string, over: { isActive?: boolean; isSystem?: boolean } = {}) => ({ id: `role-${code}`, code, name, isSystem: true, isActive: true, assignedCount: 0, version: 1, ...over });
const ROLES = [role('ADMIN', '운영 관리자'), role('SALES_MANAGER', '영업 관리자'), role('SALES_REP', '영업 담당자'), role('INTEGRATION_OPERATOR', '연동 운영자')];
// 테스트 전용 가상 값(실제 비밀번호처럼 보이지 않는 자리 표시 문자열)
const PW_OK = 'x'.repeat(12);
const PW_SHORT = 'y'.repeat(5);

interface U {
  id: string;
  email: string;
  displayName: string;
  status: 'ACTIVE' | 'INACTIVE';
  roles: string[];
  lastLoginAt: string | null;
  createdAt: string;
  deactivatedAt: string | null;
  mustChangePassword: boolean;
  version: number;
}
const mk = (n: number, over: Partial<U> = {}): U => ({
  id: ID(n),
  email: `user${n}@example.test`,
  displayName: `사용자 ${n}`,
  status: 'ACTIVE',
  roles: ['SALES_REP'],
  lastLoginAt: '2026-12-01T01:30:00Z',
  createdAt: '2026-11-01T00:00:00Z',
  deactivatedAt: null,
  mustChangePassword: false,
  version: 1,
  ...over,
});

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
  raw: string | undefined;
}

function fakeServer() {
  // 1번 = 로그인한 관리자 본인, 2번 = 다른 관리자, 3번 = 영업 담당, 4번 = 비활성
  const rows: U[] = [mk(1, { displayName: '본인 관리자', roles: ['ADMIN'] }), mk(2, { displayName: '다른 관리자', roles: ['ADMIN'] }), mk(3), mk(4, { status: 'INACTIVE', deactivatedAt: '2026-12-02T00:00:00Z' })];
  const calls: Call[] = [];
  const mode: {
    onlyAdmin: boolean;
    createConflict: boolean;
    createLimited: boolean;
    warnings?: { userId: string; displayName: string; openLeads: number; openOpportunities: number }[];
    unlockFail?: 403 | 404 | 'network';
    unlockHold?: Promise<void>;
    listFail: boolean;
    /** `GET /admin/roles`가 돌려줄 역할(includeInactive=true면 꺼진 것까지) */
    roles: ReturnType<typeof role>[];
    rolesFail: boolean;
    /** 다음 역할 저장·등록을 422 INVALID_CHOICE로 거부하고 이 코드를 끈다 */
    rejectRole: string | null;
    /** 대상이 열린 소유 레코드를 가진 것으로 답한다(이관 대상 없이 비활성화하면 409 OPEN_RECORDS_OWNED) */
    open: { counts: Record<string, number>; transferLimit?: number } | null;
    transferError: null | 'inactive' | 'invalid';
  } = { onlyAdmin: false, createConflict: false, createLimited: false, listFail: false, open: null, transferError: null, roles: [...ROLES], rolesFail: false, rejectRole: null };
  const rejected = () => {
    const code = mode.rejectRole!;
    mode.rejectRole = null;
    mode.roles = mode.roles.map((r) => (r.code === code ? { ...r, isActive: false } : r));
    return problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'roles', code: 'INVALID_CHOICE', message: `배정할 수 없는 역할입니다: ${code}. 목록에서 활성 역할을 선택해 주세요.` }] });
  };
  const actions = (u: U) => {
    const self = u.id === ID(1);
    const last = mode.onlyAdmin && u.roles.includes('ADMIN');
    const guard = (on: boolean) => (self ? 'SELF_CHANGE_FORBIDDEN' : last && on ? 'LAST_ADMIN_REQUIRED' : null);
    const mkA = (action: string, extra: string | null, state: boolean) => ({ action, enabled: !extra && state, reasonCode: extra ?? (state ? null : 'INVALID_STATE_TRANSITION') });
    return [
      mkA('update', null, true),
      mkA('assign-roles', guard(true), true),
      mkA('deactivate', guard(true), u.status === 'ACTIVE'),
      mkA('reactivate', null, u.status === 'INACTIVE'),
    ];
  };
  const out = (u: U) => ({ ...u, availableActions: actions(u) });
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const raw = typeof init?.body === 'string' ? init.body : undefined;
    const body = raw ? JSON.parse(raw) : undefined;
    const path = url.pathname.replace('/api/v1', '');
    calls.push({ method, path, query: url.searchParams, headers, body, raw });
    if (path === '/admin/roles') {
      if (mode.rolesFail) return problem(500, 'INTERNAL_ERROR');
      return json({ items: url.searchParams.get('includeInactive') === 'true' ? mode.roles : mode.roles.filter((r) => r.isActive) });
    }
    if (path === '/lookups/assignable-members') {
      // 받을 수 있는지(transferEligible)는 서버가 정한다 — 역할 코드와 일부러 어긋나게 둔다(화면이 코드로 거르면 시험이 잡는다)
      const member = (n: number, displayName: string, code: string, transferEligible: boolean) => ({ userId: ID(n), displayName, roles: [{ code, name: mode.roles.find((r) => r.code === code)?.name ?? '복사 영업' }], transferEligible });
      return json({
        items: [
          member(1, '본인 관리자', 'ADMIN', false),
          member(2, '다른 관리자', 'ADMIN', false),
          member(3, '사용자 3', 'SALES_REP', true),
          member(5, '영업 사원 5', 'SALES_REP', true),
          member(6, '영업 관리자 6', 'SALES_MANAGER', true),
          member(7, '연동 담당 7', 'INTEGRATION_OPERATOR', false),
          member(8, '복사 역할 8', 'CUSTOM_1', true),
          member(9, '권한 빠진 영업 9', 'SALES_REP', false),
        ],
      });
    }
    if (path === '/admin/users' && method === 'GET') {
      if (mode.listFail) return problem(500, 'INTERNAL_ERROR');
      const st = url.searchParams.get('status');
      const role = url.searchParams.get('role');
      const q = url.searchParams.get('q')?.toLowerCase();
      let list = rows.filter((u) => (!st || u.status === st) && (!role || u.roles.includes(role)) && (!q || u.displayName.toLowerCase().includes(q) || u.email.includes(q)));
      const sort = url.searchParams.get('sort') ?? 'displayName';
      const key = sort.replace('-', '') as 'displayName' | 'email' | 'createdAt';
      list = [...list].sort((a, b) => (sort.startsWith('-') ? -1 : 1) * a[key].localeCompare(b[key], 'ko'));
      return json({ items: list, page: 1, pageSize: 50, total: list.length });
    }
    if (path === '/admin/users' && method === 'POST') {
      if (mode.createLimited) return problem(429, 'RATE_LIMITED', { detail: '등록 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { 'Retry-After': '1800' });
      if (mode.createConflict) return problem(409, 'EMAIL_ALREADY_REGISTERED', { detail: '서버 문구: 이미 등록된 이메일' });
      const b = body as { email: string; displayName: string; roles: string[] };
      if (mode.rejectRole) return rejected();
      const created = mk(9, { email: b.email, displayName: b.displayName, roles: b.roles });
      rows.push(created);
      return json(out(created), 201, { ETag: '"1"' });
    }
    const unlock = /^\/admin\/users\/([^/]+)\/actions\/unlock-login$/.exec(path);
    if (unlock && method === 'POST') {
      await mode.unlockHold;
      if (mode.unlockFail === 'network') throw new TypeError('Failed to fetch');
      if (mode.unlockFail) return problem(mode.unlockFail, mode.unlockFail === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
      return new Response(null, { status: 204 });
    }
    const one = /^\/admin\/users\/([^/]+)(\/roles|\/actions\/(deactivate|reactivate))?$/.exec(path);
    if (one) {
      const u = rows.find((r) => r.id === one[1]);
      if (!u) return problem(404, 'NOT_FOUND');
      if (method === 'GET') return json(out(u), 200, { ETag: `"${u.version}"` });
      if (headers.get('If-Match') !== `"${u.version}"`) return problem(412, 'VERSION_CONFLICT', { currentVersion: u.version });
      if (one[3]) {
        if (u.id === ID(1)) return problem(409, 'SELF_CHANGE_FORBIDDEN');
        if (mode.onlyAdmin && u.roles.includes('ADMIN') && one[3] === 'deactivate') return problem(409, 'LAST_ADMIN_REQUIRED');
        if (one[3] === 'deactivate') {
          const to = (body as { transferToUserId?: string } | undefined)?.transferToUserId;
          if (mode.open && !to) {
            const { counts, transferLimit } = mode.open;
            return problem(409, 'OPEN_RECORDS_OWNED', { nextAction: 'CHOOSE_ASSIGNEE', detail: '서버 문구: 열린 소유 레코드가 있습니다.', openRecords: counts, ...(transferLimit ? { transferLimit } : {}) });
          }
          if (to && mode.transferError === 'inactive') return problem(409, 'INACTIVE_ASSIGNEE');
          if (to && mode.transferError === 'invalid') return problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'transferToUserId', code: 'INVALID_VALUE', message: 'Lead와 영업기회를 볼 수 있는 사용자에게만 이관할 수 있습니다.' }] });
        }
        u.status = one[3] === 'deactivate' ? 'INACTIVE' : 'ACTIVE';
      } else if (one[2] === '/roles') {
        if (mode.rejectRole) return rejected();
        u.roles = (body as { roles: string[] }).roles;
        u.version += 1;
        return json({ ...out(u), ownershipWarnings: mode.warnings ?? [], ownershipWarningsTotal: mode.warnings?.length ?? 0 }, 200, { ETag: `"${u.version}"` });
      } else {
        Object.assign(u, body);
      }
      u.version += 1;
      return json(out(u), 200, { ETag: `"${u.version}"` });
    }
    return problem(404, 'NOT_FOUND');
  }) as typeof fetch;
  return { rows, calls, mode, fetch: fetchFake };
}

let server: ReturnType<typeof fakeServer>;

function renderAt(path: string, user: CurrentUser = ADMIN, client = createQueryClient()) {
  vi.stubGlobal('fetch', server.fetch);
  const router = createMemoryRouter(buildRoutes([], [], { auth: false }), { initialEntries: [path] });
  const utils = render(
    <QueryClientProvider client={client}>
      <UserProvider initialUser={user}>
        <RouterProvider router={router} />
      </UserProvider>
    </QueryClientProvider>,
  );
  return { router, ...utils };
}

const region = (name: string) => document.querySelector<HTMLElement>(`[data-state-region="${name}"]`)!;
const rowIds = () => [...document.querySelectorAll<HTMLElement>('tr[data-row-id]')].map((tr) => tr.dataset.rowId!);
const lastList = () => server.calls.filter((c) => c.method === 'GET' && c.path === '/admin/users').at(-1)!.query;
const drawer = () => document.querySelector<HTMLElement>('.c-drawer')!;
const calls = (method: string, re: RegExp) => server.calls.filter((c) => c.method === method && re.test(c.path));

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  server = fakeServer();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openDrawer(id: number, over?: () => void) {
  over?.();
  const user = userEvent.setup();
  const utils = renderAt(`/admin/users?user=${ID(id)}`);
  await waitFor(() => expect(drawer()).toBeTruthy());
  await waitFor(() => expect(within(drawer()).getByText(/@example\.test/)).toBeTruthy());
  return { user, ...utils };
}

describe('사용자 목록', () => {
  it('기본: 표시명순, 열·건수, 등록 버튼', async () => {
    renderAt('/admin/users');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    expect(lastList().get('sort')).toBe('displayName');
    expect(lastList().get('page')).toBe('1');
    const heads = [...document.querySelectorAll('.c-gridbody thead th')].map((th) => th.textContent!.replace(/[↑↓↕]/g, '').trim());
    expect(heads).toEqual(['표시명', '이메일', '역할', '상태', '마지막 로그인']);
    expect(region('user-list')).toBeTruthy();
    expect(screen.getByRole('button', { name: /사용자 등록/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /삭제/ })).toBeNull();
    // 역할 이름은 서버 선택지에서
    expect(within(document.querySelector('tr[data-row-id="' + ID(3) + '"]')!).getByText('영업 담당자')).toBeTruthy();
  });

  it('비밀번호 변경 필요(mustChangePassword) 사용자에게만 읽기 전용 칩이 보인다', async () => {
    server.rows[2]!.mustChangePassword = true;
    renderAt('/admin/users');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    const chip = (n: number) => document.querySelector(`tr[data-row-id="${ID(n)}"] [data-slot="must-change-password"]`);
    expect(chip(3)?.textContent).toBe('비밀번호 변경 필요');
    expect(chip(3)?.tagName).toBe('SPAN'); // 버튼·입력이 아니다(읽기 전용)
    for (const n of [1, 2, 4]) expect(chip(n)).toBeNull();
  });

  it('조건 ↔ URL: 상태·역할·검색어·정렬이 URL과 요청에 오간다', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/admin/users');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    await user.click(screen.getByRole('radio', { name: '비활성' }));
    await waitFor(() => expect(rowIds()).toEqual([ID(4)]));
    expect(router.state.location.search).toBe('?status=INACTIVE');
    expect(lastList().get('status')).toBe('INACTIVE');
    await user.click(screen.getByRole('radio', { name: '전체' }));
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    await user.type(screen.getByRole('textbox', { name: '사용자 검색' }), 'user3{Enter}');
    await waitFor(() => expect(rowIds()).toEqual([ID(3)]));
    expect(lastList().get('q')).toBe('user3');
    expect(router.state.location.search).toBe('?q=user3');
  });

  it('URL이 원천: 주소의 조건으로 열면 그대로 조회한다', async () => {
    renderAt('/admin/users?status=ACTIVE&role=ADMIN&sort=-createdAt&page=1');
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    const q = lastList();
    expect(q.get('status')).toBe('ACTIVE');
    expect(q.get('role')).toBe('ADMIN');
    expect(q.get('sort')).toBe('-createdAt');
  });

  it('주소에 허용되지 않은 정렬 키가 있으면 서버에 보내지 않고 기본 정렬로(서버는 400 INVALID_SORT)', async () => {
    renderAt('/admin/users?sort=passwordHash');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    expect(lastList().get('sort')).toBe('displayName');
  });

  it('조회 실패는 영역 안 오류 + 다시 시도', async () => {
    server.mode.listFail = true;
    renderAt('/admin/users');
    await waitFor(() => expect(region('user-list').dataset.state).toBe('error'));
    expect(within(region('user-list')).getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });
});

describe('사용자 등록', () => {
  async function openCreate() {
    const user = userEvent.setup();
    const utils = renderAt('/admin/users');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    await user.click(screen.getByRole('button', { name: /사용자 등록/ }));
    const dlg = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dlg).getAllByRole('checkbox').length).toBe(4)); // 역할 선택지 도착
    return { user, dlg, ...utils };
  }

  it('필수가 비면 등록 버튼이 막히고 사유가 보인다. 비밀번호 칸은 가려지고 새 비밀번호용이다', async () => {
    const { dlg } = await openCreate();
    const submit = within(dlg).getByRole('button', { name: '등록' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    const pw = within(dlg).getByLabelText(/초기 비밀번호/) as HTMLInputElement;
    expect(pw.type).toBe('password');
    expect(pw.autocomplete).toBe('new-password');
  });

  it('비밀번호 12자 미만이면 칸 아래 안내만 나오고 요청하지 않는다', async () => {
    const { user, dlg } = await openCreate();
    await user.type(within(dlg).getByLabelText(/이메일/), 'new@example.test');
    await user.type(within(dlg).getByLabelText(/표시명/), '새 사용자');
    await user.type(within(dlg).getByLabelText(/초기 비밀번호/), PW_SHORT);
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 담당자' }));
    await user.click(within(dlg).getByRole('button', { name: '등록' }));
    expect(await within(dlg).findByText('비밀번호는 12자 이상이어야 합니다.')).toBeTruthy();
    expect(calls('POST', /^\/admin\/users$/)).toHaveLength(0);
  });

  it('등록 성공: 본문·멱등 키, 서랍으로 이동, 비밀번호는 폼에 남지 않고 콘솔·URL에 찍히지 않는다', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const { user, dlg, router } = await openCreate();
    await user.type(within(dlg).getByLabelText(/이메일/), 'new@example.test');
    await user.type(within(dlg).getByLabelText(/표시명/), '새 사용자');
    await user.type(within(dlg).getByLabelText(/초기 비밀번호/), PW_OK);
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 담당자' }));
    await user.click(within(dlg).getByRole('button', { name: '등록' }));
    await waitFor(() => expect(calls('POST', /^\/admin\/users$/)).toHaveLength(1));
    const c = calls('POST', /^\/admin\/users$/)[0]!;
    expect(c.body).toEqual({ email: 'new@example.test', displayName: '새 사용자', password: PW_OK, roles: ['SALES_REP'] });
    expect(c.headers.get('Idempotency-Key')).toBeTruthy();
    await waitFor(() => expect(router.state.location.search).toBe(`?user=${ID(9)}`));
    expect(await screen.findByText("'새 사용자' 사용자를 등록했습니다. 첫 로그인 때 비밀번호를 바꿔야 합니다.")).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /사용자를 등록합니다/ })).toBeNull();
    // 비밀번호는 URL·저장소·콘솔 어디에도 없다
    expect(router.state.location.search + router.state.location.hash).not.toContain(PW_OK);
    expect(JSON.stringify({ ...localStorage })).not.toContain(PW_OK);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(PW_OK);
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(PW_OK);
  });

  it('거절 한도(429 RATE_LIMITED): 서버 문구와 `Retry-After`의 남은 시간, 모달·입력 유지, 비밀번호는 비워진다 (P7 §4)', async () => {
    server.mode.createLimited = true;
    const { user, dlg } = await openCreate();
    await user.type(within(dlg).getByLabelText(/이메일/), 'dup@example.test');
    await user.type(within(dlg).getByLabelText(/표시명/), '새 사용자');
    await user.type(within(dlg).getByLabelText(/초기 비밀번호/), PW_OK);
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 담당자' }));
    await user.click(within(dlg).getByRole('button', { name: '등록' }));
    const banner = await within(dlg).findByRole('alert');
    expect(banner.textContent).toContain('등록 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
    expect(dlg.querySelector('[data-slot="login-retry"]')!.textContent).toMatch(/30분.*후 다시 시도할 수 있습니다\./);
    expect(dlg.textContent).not.toMatch(/10(번|회|건)|1시간|다른 기업/);
    expect((within(dlg).getByLabelText(/이메일/) as HTMLInputElement).value).toBe('dup@example.test');
    expect((within(dlg).getByLabelText(/초기 비밀번호/) as HTMLInputElement).value).toBe('');
  });

  it('중복 이메일(409 EMAIL_ALREADY_REGISTERED): 이메일 칸 아래 안내, 모달·입력 유지, 비밀번호는 비워진다', async () => {
    server.mode.createConflict = true;
    const { user, dlg } = await openCreate();
    await user.type(within(dlg).getByLabelText(/이메일/), 'dup@example.test');
    await user.type(within(dlg).getByLabelText(/표시명/), '중복 사용자');
    await user.type(within(dlg).getByLabelText(/초기 비밀번호/), PW_OK);
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 담당자' }));
    await user.click(within(dlg).getByRole('button', { name: '등록' }));
    const err = await within(dlg).findByText('이 이메일로는 등록할 수 없습니다. 이메일을 확인해 주세요.');
    expect(err.closest('[data-field="email"]')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((within(dlg).getByLabelText(/이메일/) as HTMLInputElement).value).toBe('dup@example.test');
    expect((within(dlg).getByLabelText(/표시명/) as HTMLInputElement).value).toBe('중복 사용자');
    expect((within(dlg).getByLabelText(/초기 비밀번호/) as HTMLInputElement).value).toBe('');
  });
});

describe('사용자 서랍 · 수정 · 역할 · 상태', () => {
  it('서랍: 비밀번호 변경 필요면 행으로 표시하고, 아니면 행이 없다', async () => {
    server.rows[2]!.mustChangePassword = true;
    await openDrawer(3);
    expect(within(drawer()).getByText('비밀번호 변경 필요')).toBeTruthy();
    cleanup();
    await openDrawer(2);
    expect(within(drawer()).queryByText('비밀번호 변경 필요')).toBeNull();
  });

  it('다른 사용자: 이름 수정·역할 변경·비활성 버튼이 켜져 있고 재활성은 없다', async () => {
    await openDrawer(3);
    const d = within(drawer());
    for (const n of ['이름 수정', '역할 변경', '비활성']) expect(d.getByRole('button', { name: n }).getAttribute('aria-disabled')).toBeNull();
    expect(d.queryByRole('button', { name: '재활성' })).toBeNull();
    expect(d.queryByRole('button', { name: /삭제/ })).toBeNull();
  });

  it('자기 자신: 역할 변경·비활성은 비활성 + 사유(SELF_CHANGE_FORBIDDEN 문구), 누르면 아무 일도 없다', async () => {
    const { user } = await openDrawer(1);
    const d = within(drawer());
    const roles = d.getByRole('button', { name: '역할 변경' });
    expect(roles.getAttribute('aria-disabled')).toBe('true');
    expect(roles.getAttribute('title')).toBe('자기 자신의 역할과 상태는 바꿀 수 없습니다. 다른 운영 관리자에게 요청해주세요.');
    await user.click(roles);
    await user.click(d.getByRole('button', { name: '비활성' }));
    expect(screen.queryByRole('dialog', { name: /바꿉니다|변경합니다/ })).toBeNull();
    expect(calls('PUT', /roles/)).toHaveLength(0);
  });

  it('마지막 관리자: 비활성·역할 변경이 LAST_ADMIN_REQUIRED 사유로 막힌다', async () => {
    await openDrawer(2, () => {
      server.mode.onlyAdmin = true;
    });
    const d = within(drawer());
    expect(d.getByRole('button', { name: '비활성' }).getAttribute('title')).toMatch(/마지막 운영 관리자/);
    expect(d.getByRole('button', { name: '역할 변경' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('이름 수정: 바뀐 필드만 PATCH(If-Match), 바꾸지 않으면 저장이 막힌다', async () => {
    const { user } = await openDrawer(3);
    await user.click(within(drawer()).getByRole('button', { name: '이름 수정' }));
    const dlg = await screen.findByRole('dialog', { name: /이름을 수정/ });
    expect((within(dlg).getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
    const box = within(dlg).getByLabelText(/표시명/);
    await user.clear(box);
    await user.type(box, '바뀐 이름');
    await user.click(within(dlg).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(calls('PATCH', /users/)).toHaveLength(1));
    const c = calls('PATCH', /users/)[0]!;
    expect(c.body).toEqual({ displayName: '바뀐 이름' });
    expect(c.headers.get('If-Match')).toBe('"1"');
    await waitFor(() => expect(within(drawer()).getByRole('heading', { name: '바뀐 이름' })).toBeTruthy());
  });

  it('역할 변경: 세션 폐기 안내가 창에 있고, PUT은 전체 교체(If-Match)', async () => {
    const { user } = await openDrawer(3);
    await user.click(within(drawer()).getByRole('button', { name: '역할 변경' }));
    const dlg = await screen.findByRole('dialog', { name: /역할을 변경/ });
    expect(within(dlg).getByText('역할을 바꾸면 이 사용자의 로그인 세션이 모두 종료되어 다시 로그인해야 합니다.')).toBeTruthy();
    await waitFor(() => expect(within(dlg).getAllByRole('checkbox').length).toBe(4));
    expect((within(dlg).getByRole('button', { name: '역할 변경' }) as HTMLButtonElement).disabled).toBe(true); // 같은 값
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 관리자' }));
    await user.click(within(dlg).getByRole('button', { name: '역할 변경' }));
    await waitFor(() => expect(calls('PUT', /roles/)).toHaveLength(1));
    const c = calls('PUT', /roles/)[0]!;
    expect(c.body).toEqual({ roles: ['SALES_REP', 'SALES_MANAGER'] });
    expect(c.headers.get('If-Match')).toBe('"1"');
    await waitFor(() => expect(within(drawer()).getByText(/영업 담당자, 영업 관리자/)).toBeTruthy());
  });

  it('비활성: 확인 창(세션 종료 안내) → 행위 POST(If-Match·멱등 키) → 재활성 버튼으로 바뀐다. 이관 안내는 없다', async () => {
    const { user } = await openDrawer(3);
    await user.click(within(drawer()).getByRole('button', { name: '비활성' }));
    const dlg = await screen.findByRole('dialog', { name: /비활성으로 바꿉니다/ });
    expect(within(dlg).getByText(/즉시 로그아웃/)).toBeTruthy();
    expect(dlg.textContent).not.toMatch(/이관/);
    await user.click(within(dlg).getByRole('button', { name: '비활성으로 바꾸기' }));
    await waitFor(() => expect(calls('POST', /deactivate$/)).toHaveLength(1));
    const c = calls('POST', /deactivate$/)[0]!;
    expect(c.headers.get('If-Match')).toBe('"1"');
    expect(c.headers.get('Idempotency-Key')).toBeTruthy();
    await waitFor(() => expect(within(drawer()).getByRole('button', { name: '재활성' })).toBeTruthy());
    expect(within(drawer()).queryByRole('button', { name: '비활성' })).toBeNull();
  });

  it('비활성 사용자: 재활성 버튼만 보인다 → 재활성 요청', async () => {
    const { user } = await openDrawer(4);
    const d = within(drawer());
    expect(d.queryByRole('button', { name: '비활성' })).toBeNull();
    await user.click(d.getByRole('button', { name: '재활성' }));
    await user.click(await screen.findByRole('button', { name: '활성으로 바꾸기' }));
    await waitFor(() => expect(calls('POST', /reactivate$/)).toHaveLength(1));
  });

  it('서버 409(마지막 관리자)도 같은 문구로: 창을 닫고 서랍에 오류', async () => {
    // 버튼은 열려 있는데 서버가 그 사이 마지막 관리자가 됐다고 답하는 경합
    const { user } = await openDrawer(2);
    server.mode.onlyAdmin = true;
    await user.click(within(drawer()).getByRole('button', { name: '비활성' }));
    await user.click(await screen.findByRole('button', { name: '비활성으로 바꾸기' }));
    expect((await screen.findAllByText(/마지막 운영 관리자라 비활성화하거나/)).length).toBeGreaterThan(0);
  });

  it('권한 없는 사용자는 화면 대신 권한 없음', async () => {
    renderAt('/admin/users', { ...ADMIN, permissions: ADMIN.permissions.filter((p) => p !== PERM.adminUserManage) });
    expect(await screen.findByText(/권한이 없습니다/)).toBeTruthy();
    expect(document.querySelector('tr[data-row-id]')).toBeNull();
  });
});

describe('비활성화 때 담당 레코드 이관', () => {
  const COUNTS = { leads: 3, accounts: 2, contacts: 0, opportunities: 4, quotations: 5, tasks: 7 };
  const post = () => calls('POST', /deactivate$/);
  const transferDialog = () => screen.findByRole('dialog', { name: /담당 레코드(를 이관하고 비활성화|가 너무 많아)/ });
  const select = (dlg: HTMLElement) => within(dlg).getByRole('combobox', { name: /이관받을 사용자/ }) as HTMLSelectElement;
  /** 서랍 열기 → 비활성 → 확인 → (열린 레코드 409) 이관 단계 */
  async function toTransferStep() {
    const { user } = await openDrawer(3);
    await user.click(within(drawer()).getByRole('button', { name: '비활성' }));
    await user.click(await screen.findByRole('button', { name: '비활성으로 바꾸기' }));
    const dlg = await transferDialog();
    return { user, dlg };
  }
  beforeEach(() => {
    server.mode.open = { counts: { ...COUNTS } };
  });

  it('409: 건수(0인 종류는 숨김, 견적은 영업기회와 함께), transferEligible만·자기 제외 선택지, 안내 문구, 본문 없는 첫 요청', async () => {
    const { dlg } = await toTransferStep();
    expect(post()).toHaveLength(1);
    expect(post()[0]!.raw).toBeUndefined();
    expect(within(dlg).getByText('열린 소유 레코드가 있습니다. 이관받을 사용자를 선택해 주세요.')).toBeTruthy();
    const counts = Object.fromEntries([...dlg.querySelectorAll('[data-slot="open-records"] dt')].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent]));
    expect(counts).toEqual({ Lead: '3건', 고객사: '2건', 영업기회: '4건', 견적: '5건 영업기회와 함께 이관됩니다.', Task: '7건' });
    expect(dlg.textContent).not.toMatch(/담당자\s*0건/);
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    const opts = [...select(dlg).options].filter((o) => o.value).map((o) => o.textContent);
    expect(opts).toEqual(['영업 사원 5 · 영업 담당자', '영업 관리자 6 · 영업 관리자', '복사 역할 8 · 복사 영업']);
    expect(within(dlg).getByText('비활성화 뒤에 재개된 레코드는 관리자가 단건 이관해야 합니다.')).toBeTruthy();
    expect((within(dlg).getByRole('button', { name: '이관하고 비활성화' }) as HTMLButtonElement).disabled).toBe(true); // 선택 전
  });

  it('이관하고 비활성화: 같은 If-Match · 새 멱등 키 · { transferToUserId } → 비활성 갱신 + 이관 토스트(건수 없음)', async () => {
    const { user, dlg } = await toTransferStep();
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    await user.selectOptions(select(dlg), ID(5));
    await user.click(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    await waitFor(() => expect(post()).toHaveLength(2));
    const [first, second] = post() as [Call, Call];
    expect(second.body).toEqual({ transferToUserId: ID(5) });
    expect(second.headers.get('If-Match')).toBe(first.headers.get('If-Match'));
    expect(second.headers.get('Idempotency-Key')).toBeTruthy();
    expect(second.headers.get('Idempotency-Key')).not.toBe(first.headers.get('Idempotency-Key'));
    await waitFor(() => expect(within(drawer()).getByRole('button', { name: '재활성' })).toBeTruthy());
    expect(screen.queryByRole('dialog', { name: /이관|바꿉니다/ })).toBeNull();
    const toast = (await screen.findAllByText(/담당 레코드를 영업 사원 5에게 넘겼습니다/))[0]!;
    expect(toast.textContent).toBe('사용자 3을(를) 비활성화하고 담당 레코드를 영업 사원 5에게 넘겼습니다.');
    expect(toast.textContent).not.toMatch(/\d+건/);
  });

  it('transferLimit가 있으면: 건수·상한·단건 이관 안내만, 선택 칸·진행 버튼 없음, 닫기만', async () => {
    server.mode.open = { counts: { ...COUNTS }, transferLimit: 500 };
    const { user, dlg } = await toTransferStep();
    expect(dlg.getAttribute('aria-labelledby')).toBeTruthy();
    expect(within(dlg).getByText(/이 화면에서는 이관할 수 없습니다/)).toBeTruthy();
    expect(within(dlg).getByText(/상한은 500건입니다\. 단건 이관으로 먼저 줄여 주세요\./)).toBeTruthy();
    expect(within(dlg).queryByRole('combobox')).toBeNull();
    expect(within(dlg).queryByRole('button', { name: '이관하고 비활성화' })).toBeNull();
    await user.click(dlg.querySelector<HTMLElement>('[data-action="close"]')!);
    expect(screen.queryByRole('dialog', { name: /이관|바꿉니다/ })).toBeNull();
    expect(post()).toHaveLength(1);
  });

  it('409 INACTIVE_ASSIGNEE: 선택 칸 아래에 문구, 창·건수·선택 유지. 선택을 바꾸면 새 요청', async () => {
    const { user, dlg } = await toTransferStep();
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    await user.selectOptions(select(dlg), ID(5));
    server.mode.transferError = 'inactive';
    await user.click(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    expect(await within(dlg).findByText('비활성 사용자에게 배정할 수 없습니다.')).toBeTruthy();
    expect(dlg.querySelector('[data-field-error], .p-hint.err')).toBeTruthy();
    expect(select(dlg).value).toBe(ID(5));
    expect(dlg.querySelector('[data-slot="open-records"]')).toBeTruthy();
    server.mode.transferError = null;
    await user.selectOptions(select(dlg), ID(6));
    await user.click(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    await waitFor(() => expect(post()).toHaveLength(3));
    expect(post()[2]!.body).toEqual({ transferToUserId: ID(6) });
    await waitFor(() => expect(within(drawer()).getByRole('button', { name: '재활성' })).toBeTruthy());
  });

  it('422(transferToUserId): 서버 문구가 선택 칸 아래, 입력·건수 유지', async () => {
    const { user, dlg } = await toTransferStep();
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    await user.selectOptions(select(dlg), ID(6));
    server.mode.transferError = 'invalid';
    await user.click(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    expect(await within(dlg).findByText('Lead와 영업기회를 볼 수 있는 사용자에게만 이관할 수 있습니다.')).toBeTruthy();
    expect(select(dlg).value).toBe(ID(6));
    expect(dlg.querySelector('[data-slot="open-records"]')).toBeTruthy();
  });

  it('412: 최신 내용 불러오기 → 사용자 정보를 다시 읽고 처음 확인 창부터, 다음 요청은 새 If-Match', async () => {
    const { user, dlg } = await toTransferStep();
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    await user.selectOptions(select(dlg), ID(5));
    server.rows.find((r) => r.id === ID(3))!.version += 1; // 다른 사용자가 먼저 수정
    await user.click(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    await user.click(await within(dlg).findByRole('button', { name: '최신 내용 불러오기' }));
    const confirm = await screen.findByRole('dialog', { name: /비활성으로 바꿉니다/ });
    server.mode.open = null; // 그사이 열린 레코드가 0이 됐다
    await user.click(within(confirm).getByRole('button', { name: '비활성으로 바꾸기' }));
    await waitFor(() => expect(within(drawer()).getByRole('button', { name: '재활성' })).toBeTruthy());
    expect(post().at(-1)!.headers.get('If-Match')).toBe('"2"');
  });

  it('이중 제출 방지: 두 번 눌러도 이관 요청은 한 번', async () => {
    const { user, dlg } = await toTransferStep();
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    await user.selectOptions(select(dlg), ID(5));
    await user.dblClick(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    await waitFor(() => expect(within(drawer()).getByRole('button', { name: '재활성' })).toBeTruthy());
    expect(post().filter((c) => (c.body as { transferToUserId?: string } | undefined)?.transferToUserId)).toHaveLength(1);
  });

  it('재요청 사이 열린 레코드가 0이 돼도 정상: 이관 대상을 줘도 성공 처리', async () => {
    const { user, dlg } = await toTransferStep();
    await waitFor(() => expect(select(dlg).disabled).toBe(false));
    server.mode.open = null;
    await user.selectOptions(select(dlg), ID(5));
    await user.click(within(dlg).getByRole('button', { name: '이관하고 비활성화' }));
    await waitFor(() => expect(within(drawer()).getByRole('button', { name: '재활성' })).toBeTruthy());
    expect(screen.queryByRole('dialog', { name: /이관|바꿉니다/ })).toBeNull();
  });
});

describe('서버 역할 목록 (P6 FE-A1)', () => {
  const CUSTOM = role('CUSTOM_1', '지역 영업', { isSystem: false });
  const OFF = role('CUSTOM_2', '단기 지원', { isSystem: false, isActive: false });
  const boxes = (dlg: HTMLElement) => within(dlg).queryAllByRole('checkbox').map((c) => c.closest('label')!.textContent);
  const picker = (dlg: HTMLElement) => dlg.querySelector<HTMLElement>('[data-region="role-picker"]')!;
  async function openCreate() {
    const user = userEvent.setup();
    const utils = renderAt('/admin/users');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    await user.click(screen.getByRole('button', { name: /사용자 등록/ }));
    const dlg = await screen.findByRole('dialog');
    return { user, dlg, ...utils };
  }
  async function openRoles(n: number) {
    const { user } = await openDrawer(n);
    await user.click(within(drawer()).getByRole('button', { name: '역할 변경' }));
    const dlg = await screen.findByRole('dialog', { name: /역할을 변경/ });
    return { user, dlg };
  }
  const submitRoles = (dlg: HTMLElement) => within(dlg).getByRole('button', { name: '역할 변경' }) as HTMLButtonElement;

  it('새 역할(CUSTOM_n)은 목록·서랍·선택지·필터에 서버 이름으로 보이고, 꺼진 역할은 선택지에 없다. 필터는 문자열 코드를 보낸다', async () => {
    server.mode.roles = [...ROLES, CUSTOM, OFF];
    server.rows[2]!.roles = ['CUSTOM_1'];
    const { user, router } = await openDrawer(3);
    await waitFor(() => expect(drawer().querySelector('[data-slot="roles"]')!.textContent).toBe('지역 영업'));
    expect(document.querySelector(`tr[data-row-id="${ID(3)}"]`)!.textContent).toContain('지역 영업');
    await user.click(within(drawer()).getByRole('button', { name: '역할 변경' }));
    const dlg = await screen.findByRole('dialog', { name: /역할을 변경/ });
    await waitFor(() => expect(boxes(dlg)).toEqual(['운영 관리자', '영업 관리자', '영업 담당자', '연동 운영자', '지역 영업']));
    expect(dlg.querySelector('[data-slot="inactive-roles-notice"]')).toBeNull();
    cleanup();
    const again = renderAt('/admin/users');
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    await user.click(screen.getByRole('button', { name: /^역할/ }));
    expect(screen.getByRole('menuitemradio', { name: /단기 지원 \(비활성\)/ })).toBeTruthy();
    await user.click(screen.getByRole('menuitemradio', { name: '지역 영업' }));
    await waitFor(() => expect(rowIds()).toEqual([ID(3)]));
    expect(again.router.state.location.search).toBe('?role=CUSTOM_1');
    expect(lastList().get('role')).toBe('CUSTOM_1');
    expect(calls('GET', /admin\/roles/).every((c) => c.query.get('includeInactive') === 'true')).toBe(true);
    void router;
  });

  it('주소의 역할 코드로 열면 그대로 조회하고 버튼에 이름이 보인다', async () => {
    server.mode.roles = [...ROLES, CUSTOM];
    server.rows[2]!.roles = ['CUSTOM_1'];
    renderAt('/admin/users?role=CUSTOM_1');
    await waitFor(() => expect(rowIds()).toEqual([ID(3)]));
    expect(await screen.findByRole('button', { name: /역할: 지역 영업/ })).toBeTruthy();
  });

  it('선택 창: 불러오는 중 → 실패면 다시 시도 → 성공', async () => {
    server.mode.rolesFail = true;
    const { user, dlg } = await openCreate();
    await waitFor(() => expect(picker(dlg).dataset.state).toBe('error'), { timeout: 4000 });
    expect(boxes(dlg)).toEqual([]);
    server.mode.rolesFail = false;
    await user.click(within(picker(dlg)).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(boxes(dlg)).toHaveLength(4));
  });

  it('역할 조회가 실패해도 목록은 보이고 필터 옆에 다시 시도, 이름 자리는 코드', async () => {
    server.mode.rolesFail = true;
    renderAt('/admin/users');
    await waitFor(() => expect(document.querySelector('[data-slot="role-filter-error"]')).toBeTruthy(), { timeout: 4000 });
    expect(document.querySelector(`tr[data-row-id="${ID(3)}"]`)!.textContent).toContain('SALES_REP');
  });

  it('선택 창: 빈 목록이면 안내', async () => {
    server.mode.roles = [];
    const { dlg } = await openCreate();
    await waitFor(() => expect(picker(dlg).dataset.state).toBe('empty'));
    expect(within(dlg).getByText(/배정할 수 있는 역할이 없습니다/)).toBeTruthy();
  });

  it('꺼진 역할을 가진 사용자: 이름 뒤 비활성 칩, 저장 전에 빠지는 이름을 모두 안내, 켜진 역할만 전송', async () => {
    const OFF2 = role('CUSTOM_3', '행사 지원', { isSystem: false, isActive: false });
    server.mode.roles = [...ROLES, OFF, OFF2];
    server.rows[2]!.roles = ['SALES_REP', 'CUSTOM_2', 'CUSTOM_3'];
    const { user } = await openDrawer(3);
    await waitFor(() => expect(drawer().querySelectorAll('[data-slot="inactive-role"]')).toHaveLength(2));
    expect(drawer().querySelector('[data-slot="roles"]')!.textContent).toBe('영업 담당자, 단기 지원 비활성, 행사 지원 비활성');
    expect(document.querySelector(`tr[data-row-id="${ID(3)}"] [data-slot="inactive-role"]`)).toBeTruthy();
    await user.click(within(drawer()).getByRole('button', { name: '역할 변경' }));
    const dlg = await screen.findByRole('dialog', { name: /역할을 변경/ });
    await waitFor(() => expect(dlg.querySelector('[data-slot="inactive-roles-notice"]')?.textContent).toBe('⚠ 비활성 역할(단기 지원, 행사 지원)은 저장하면 빠집니다.'));
    expect(boxes(dlg)).not.toContain('단기 지원');
    expect(calls('PUT', /roles/)).toHaveLength(0); // 창을 연 것만으로는 아무것도 보내지 않는다
    await user.click(submitRoles(dlg));
    await waitFor(() => expect(calls('PUT', /roles/)).toHaveLength(1));
    expect(calls('PUT', /roles/)[0]!.body).toEqual({ roles: ['SALES_REP'] });
  });

  it('꺼진 역할을 가진 사용자: 바꾸지 않고 닫으면 아무것도 전송하지 않는다', async () => {
    server.mode.roles = [...ROLES, OFF];
    server.rows[2]!.roles = ['SALES_REP', 'CUSTOM_2'];
    const { user, dlg } = await openRoles(3);
    await waitFor(() => expect(dlg.querySelector('[data-slot="inactive-roles-notice"]')).toBeTruthy());
    await user.keyboard('{Escape}');
    const leave = screen.queryByRole('button', { name: /닫기|버리/ });
    if (leave && screen.queryByRole('dialog')) await user.click(leave);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /역할을 변경/ })).toBeNull());
    expect(server.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  describe('남이 역할을 더한 뒤 — 내가 고치지 않은 목록은 남의 변경을 되돌리지 않는다', () => {
    const othersAdd = () => {
      server.rows[2]!.roles = [...server.rows[2]!.roles, 'INTEGRATION_OPERATOR'];
      server.rows[2]!.version += 1;
    };
    const box = (dlg: HTMLElement, name: string) => within(dlg).getByRole('checkbox', { name }) as HTMLInputElement;
    const sent = () => calls('PUT', /roles/).map((c) => (c.body as { roles: string[] }).roles);
    const saveAndReload = async (user: ReturnType<typeof userEvent.setup>, dlg: HTMLElement) => {
      await user.click(submitRoles(dlg));
      await user.click(await within(dlg).findByRole('button', { name: '최신 내용 불러오기' }));
      await waitFor(() => expect(within(dlg).queryByRole('button', { name: '최신 내용 불러오기' })).toBeNull());
    };

    // 고친 목록은 한 칸이다(QA2-P7-14와 같은 모양) — 줄 수가 달라도 보이는 체크와 보내는 값이 내 목록이다
    it.each([
      ['내가 더하고 남이 뺌', ['SALES_REP'], '영업 관리자', [], ['SALES_MANAGER', 'SALES_REP']],
      ['내가 빼고 남이 더함', ['SALES_REP', 'SALES_MANAGER'], '영업 관리자', ['SALES_REP', 'SALES_MANAGER', 'INTEGRATION_OPERATOR'], ['SALES_REP']],
    ] as const)('고친 목록(%s): 내 목록이 보이고 그대로 나간다', async (_n, opening, toggled, others, expected) => {
      server.rows[2]!.roles = [...opening];
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(box(dlg, toggled)).toBeTruthy());
      await user.click(box(dlg, toggled));
      server.rows[2]!.roles = [...others];
      server.rows[2]!.version += 1;
      await saveAndReload(user, dlg);
      const names = { SALES_REP: '영업 담당자', SALES_MANAGER: '영업 관리자', INTEGRATION_OPERATOR: '연동 운영자' } as const;
      for (const [code, name] of Object.entries(names)) expect(box(dlg, name).checked, name).toBe((expected as readonly string[]).includes(code));
      await user.click(submitRoles(dlg));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect([...sent()[1]!].sort()).toEqual([...expected].sort());
    });

    it('A. 꺼진 역할을 가진 사용자: 불러오면 최신 목록을 보이고, 꺼진 역할만 빼서 보낸다', async () => {
      server.mode.roles = [...ROLES, OFF];
      server.rows[2]!.roles = ['SALES_REP', 'CUSTOM_2'];
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(dlg.querySelector('[data-slot="inactive-roles-notice"]')).toBeTruthy());
      othersAdd();
      await saveAndReload(user, dlg);
      expect(box(dlg, '연동 운영자').checked, '남이 더한 역할이 보인다').toBe(true);
      await user.click(submitRoles(dlg));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect([...sent()[1]!].sort()).toEqual(['INTEGRATION_OPERATOR', 'SALES_REP']);
    });

    it.each(['불러온 뒤에 끔', '불러오기 전에 끔'])('B. 더한 체크를 도로 끄면(%s) 고치지 않은 목록이다: 최신을 보이고 저장이 잠긴다', async (when) => {
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(box(dlg, '영업 관리자')).toBeTruthy());
      await user.click(box(dlg, '영업 관리자'));
      othersAdd();
      await user.click(submitRoles(dlg));
      const reload = await within(dlg).findByRole('button', { name: '최신 내용 불러오기' });
      if (when === '불러오기 전에 끔') await user.click(box(dlg, '영업 관리자'));
      await user.click(reload);
      await waitFor(() => expect(within(dlg).queryByRole('button', { name: '최신 내용 불러오기' })).toBeNull());
      if (when === '불러온 뒤에 끔') await user.click(box(dlg, '영업 관리자'));
      await waitFor(() => expect(box(dlg, '연동 운영자').checked, '남이 더한 역할이 보인다').toBe(true));
      expect(box(dlg, '영업 관리자').checked).toBe(false);
      expect(submitRoles(dlg).disabled, '보낼 것이 없다').toBe(true);
    });

    it('B. 불러온 뒤 남이 더한 역할을 내가 끄면 고친 것이라 보낸다', async () => {
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(box(dlg, '영업 관리자')).toBeTruthy());
      await user.click(box(dlg, '영업 관리자'));
      othersAdd();
      await saveAndReload(user, dlg);
      await user.click(box(dlg, '영업 관리자'));
      await waitFor(() => expect(box(dlg, '연동 운영자').checked).toBe(true));
      await user.click(box(dlg, '연동 운영자'));
      await user.click(submitRoles(dlg));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect(sent()[1]).toEqual(['SALES_REP']);
    });

    // 선택지(꺼짐 여부·새 역할)도 불러올 때 다시 읽는다 — 체크 목록과 보내는 값이 같아야 한다
    it('G. 열 때 꺼져 있던 역할을 남이 다시 켜면, 불러온 뒤 체크에 보이고 빠지지 않는다', async () => {
      server.mode.roles = [...ROLES, OFF];
      server.rows[2]!.roles = ['SALES_REP', 'CUSTOM_2'];
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(dlg.querySelector('[data-slot="inactive-roles-notice"]')).toBeTruthy());
      server.mode.roles = [...ROLES, { ...OFF, isActive: true }];
      othersAdd();
      await saveAndReload(user, dlg);
      expect(box(dlg, '단기 지원').checked).toBe(true);
      expect(box(dlg, '연동 운영자').checked).toBe(true);
      expect(dlg.querySelector('[data-slot="inactive-roles-notice"]'), '빠진다는 안내가 없다').toBeNull();
      expect(submitRoles(dlg).disabled, '보낼 것이 없다').toBe(true);
      await user.click(box(dlg, '영업 관리자'));
      await user.click(submitRoles(dlg));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect([...sent()[1]!].sort()).toEqual(['CUSTOM_2', 'INTEGRATION_OPERATOR', 'SALES_MANAGER', 'SALES_REP']);
    });

    it('H. 창을 연 뒤 새로 만든 역할을 남이 배정하면, 불러온 뒤 체크 칸에 보인다', async () => {
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(box(dlg, '영업 관리자')).toBeTruthy());
      await user.click(box(dlg, '영업 관리자'));
      server.mode.roles = [...ROLES, CUSTOM];
      server.rows[2]!.roles = ['SALES_REP', 'CUSTOM_1'];
      server.rows[2]!.version += 1;
      await saveAndReload(user, dlg);
      // 내가 고친 목록이라 내 목록이 남는다. 새 역할은 선택지에 보인다
      expect(box(dlg, '지역 영업').checked).toBe(false);
      await user.click(box(dlg, '영업 관리자'));
      await waitFor(() => expect(box(dlg, '지역 영업').checked, '고친 것을 되돌리면 최신 목록').toBe(true));
      expect(submitRoles(dlg).disabled).toBe(true);
    });

    it('선택지를 읽지 못하면 불러오기 실패다: 목록·version이 그대로라 다시 저장하면 412', async () => {
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(box(dlg, '영업 관리자')).toBeTruthy());
      await user.click(box(dlg, '영업 관리자'));
      othersAdd();
      await user.click(submitRoles(dlg));
      const reload = await within(dlg).findByRole('button', { name: '최신 내용 불러오기' });
      server.mode.rolesFail = true;
      await user.click(reload);
      await waitFor(() => expect(submitRoles(dlg).disabled).toBe(false), { timeout: 4000 });
      expect(within(dlg).getByRole('button', { name: '최신 내용 불러오기' }), '412 안내가 남는다').toBeTruthy();
      expect(dlg.textContent).toContain('현재 역할: ');
      server.mode.rolesFail = false;
      await user.click(submitRoles(dlg));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect(calls('PUT', /roles/)[1]!.headers.get('If-Match')).toBe('"1"');
    });

    it('불러오는 동안의 잠금은 선택지를 다 읽을 때까지다', async () => {
      const inner = server.fetch;
      let gate: Promise<void> | null = null;
      server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (gate && String(input).includes('/admin/roles')) await gate;
        return inner(input, init);
      }) as typeof fetch;
      const { user, dlg } = await openRoles(3);
      await waitFor(() => expect(box(dlg, '영업 관리자')).toBeTruthy());
      await user.click(box(dlg, '영업 관리자'));
      othersAdd();
      await user.click(submitRoles(dlg));
      const reload = await within(dlg).findByRole('button', { name: '최신 내용 불러오기' });
      let release = () => {};
      gate = new Promise<void>((done) => (release = done));
      const before = calls('GET', new RegExp(`/admin/users/${ID(3)}$`)).length;
      await user.click(reload);
      await waitFor(() => expect(calls('GET', new RegExp(`/admin/users/${ID(3)}$`)).length).toBeGreaterThan(before));
      await act(() => new Promise<void>((r) => setTimeout(r, 0)));
      expect(submitRoles(dlg).disabled, '선택지를 읽는 중').toBe(true);
      release();
      gate = null;
      await waitFor(() => expect(submitRoles(dlg).disabled).toBe(false));
      await user.click(submitRoles(dlg));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect(calls('PUT', /roles/)[1]!.headers.get('If-Match')).toBe('"2"');
    });

    it('C. 배경 재조회로 사용자의 역할이 바뀌어도 저장이 저절로 켜지지 않는다. 그 뒤 고쳐 저장하면 412', async () => {
      const client = createQueryClient();
      const user = userEvent.setup();
      renderAt(`/admin/users?user=${ID(3)}`, ADMIN, client);
      await waitFor(() => expect(drawer()?.querySelector('[data-slot="roles"]')?.textContent).toBe('영업 담당자'));
      await user.click(within(drawer()).getByRole('button', { name: '역할 변경' }));
      const dlg = await screen.findByRole('dialog', { name: /역할을 변경/ });
      await waitFor(() => expect(box(dlg, '영업 관리자')).toBeTruthy());
      expect(submitRoles(dlg).disabled).toBe(true);
      othersAdd();
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(dlg.textContent).toContain('연동 운영자'));
      await waitFor(() => expect(drawer().querySelector('[data-slot="roles"]')!.textContent).toContain('연동 운영자'));
      expect(submitRoles(dlg).disabled, '아무것도 안 고쳤다').toBe(true);
      await user.click(box(dlg, '영업 관리자'));
      await user.click(submitRoles(dlg));
      expect(await within(dlg).findByRole('button', { name: '최신 내용 불러오기' })).toBeTruthy();
    });
  });

  it('가진 역할이 모두 꺼졌으면 켜진 역할을 고를 때까지 저장이 막힌다', async () => {
    server.mode.roles = [...ROLES, OFF];
    server.rows[2]!.roles = ['CUSTOM_2'];
    const { user, dlg } = await openRoles(3);
    await waitFor(() => expect(submitRoles(dlg).disabled).toBe(true));
    expect(within(dlg).getByText('역할을 한 가지 이상 선택해주세요.')).toBeTruthy();
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 담당자' }));
    await user.click(submitRoles(dlg));
    await waitFor(() => expect(calls('PUT', /roles/)).toHaveLength(1));
    expect(calls('PUT', /roles/)[0]!.body).toEqual({ roles: ['SALES_REP'] });
  });

  it('422 INVALID_CHOICE(roles): 역할 칸 아래 문구, 입력 유지, 선택지를 다시 읽어 꺼진 역할은 빼고 다시 저장', async () => {
    server.mode.roles = [...ROLES, CUSTOM];
    const { user, dlg } = await openCreate();
    await waitFor(() => expect(boxes(dlg)).toContain('지역 영업'));
    await user.type(within(dlg).getByLabelText(/이메일/), 'new@example.test');
    await user.type(within(dlg).getByLabelText(/표시명/), '새 사용자');
    await user.type(within(dlg).getByLabelText(/초기 비밀번호/), PW_OK);
    await user.click(within(dlg).getByRole('checkbox', { name: '영업 담당자' }));
    await user.click(within(dlg).getByRole('checkbox', { name: '지역 영업' }));
    server.mode.rejectRole = 'CUSTOM_1';
    await user.click(within(dlg).getByRole('button', { name: '등록' }));
    const err = await within(dlg).findByText(/배정할 수 없는 역할입니다: CUSTOM_1/);
    expect(err.closest('[data-field="roles"]')).toBeTruthy();
    expect((within(dlg).getByLabelText(/이메일/) as HTMLInputElement).value).toBe('new@example.test');
    await waitFor(() => expect(boxes(dlg)).not.toContain('지역 영업'));
    await user.type(within(dlg).getByLabelText(/초기 비밀번호/), PW_OK);
    await user.click(within(dlg).getByRole('button', { name: '등록' }));
    await waitFor(() => expect(calls('POST', /^\/admin\/users$/)).toHaveLength(2));
    expect((calls('POST', /^\/admin\/users$/)[1]!.body as { roles: string[] }).roles).toEqual(['SALES_REP']);
  });
});

describe('로그인 잠금 해제 (P7 §3, C-5)', () => {
  const unlocks = () => calls('POST', /\/actions\/unlock-login$/);
  const button = () => within(drawer()).getByRole('button', { name: /로그인 잠금 해제|해제 중/ });
  const DONE = "'사용자 3' 사용자의 로그인 잠금을 해제 처리했습니다. 비밀번호 변경 화면의 잠금은 풀리지 않습니다.";

  it('누르면 확인 창 없이 한 번 보낸다(본문·If-Match 없음) — 204면 안내', async () => {
    const { user } = await openDrawer(3);
    expect(button().className).not.toMatch(/primary|danger/);
    await user.click(button());
    expect(await screen.findByText(DONE)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /해제/ })).toBeNull();
    expect(unlocks()).toHaveLength(1);
    expect(unlocks()[0]!.path).toBe(`/admin/users/${ID(3)}/actions/unlock-login`);
    expect(unlocks()[0]!.raw).toBeUndefined();
    expect(unlocks()[0]!.headers.get('If-Match')).toBeNull();
  });

  it('자기 자신에게도 보인다', async () => {
    await openDrawer(1);
    expect(button()).toBeTruthy();
  });

  it('보내는 동안 다시 눌러도 요청은 하나', async () => {
    let release!: () => void;
    server.mode.unlockHold = new Promise<void>((r) => (release = r));
    const { user } = await openDrawer(3);
    await user.click(button());
    await user.click(button());
    expect(button().getAttribute('aria-disabled')).toBe('true');
    release();
    await screen.findByText(DONE);
    expect(unlocks()).toHaveLength(1);
    expect(button().getAttribute('aria-disabled')).toBeNull();
  });

  it.each([403, 404, 'network'] as const)('실패(%s)는 서랍의 오류 안내, 성공 안내 없음, 다시 누를 수 있다', async (fail) => {
    server.mode.unlockFail = fail;
    const { user } = await openDrawer(3);
    await user.click(button());
    expect(await within(drawer()).findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(DONE)).toBeNull();
    expect(button().getAttribute('aria-disabled')).toBeNull();
  });
});

describe('역할 배정 뒤 담당자 경고 (P7 §6)', () => {
  it('서랍에 경고가 남고 닫을 수 있다', async () => {
    server.mode.warnings = [{ userId: ID(3), displayName: '사용자 3', openLeads: 3, openOpportunities: 0 }];
    const { user } = await openDrawer(3);
    await user.click(within(drawer()).getByRole('button', { name: '역할 변경' }));
    const d = await screen.findByRole('dialog', { name: /역할/ });
    await user.click(await within(d).findByRole('checkbox', { name: '영업 관리자' }));
    await user.click(within(d).getByRole('button', { name: /저장|변경/ }));
    const w = await waitFor(() => {
      const el = drawer().querySelector<HTMLElement>('[data-slot="ownership-warnings"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(w.textContent).toContain('저장했습니다. 사용자 3 님이 담당한 Lead 3건을 본인이 볼 수 없습니다.');
    await user.click(within(w).getByRole('button', { name: '닫기' }));
    expect(drawer().querySelector('[data-slot="ownership-warnings"]')).toBeNull();
  });
});

// ------------------------------------------------------------------ 입력 미저장 안내(screen-spec §10, P7-QA-15)
// 목록·배열 조회는 404가 없어 403만, 대상이 있는 서랍은 404도 본다. 관리 권한은 조회 범위가 없어 범위 축소는 해당 없다
describe('입력이 열린 채 대상·권한이 없어져도 입력이 남거나 안내가 보인다(늦은 응답)', () => {
  const surfaces: (Surface & { triggers: Trigger[] })[] = [
    { name: '사용자 등록', path: '/admin/users', open: ['＋ 사용자 등록'], read: 'admin.user.manage', target: /\/admin\/users/, triggers: ['403' as const] },
    { name: '사용자 이름 수정', path: `/admin/users?user=${ID(3)}`, open: ['이름 수정'], read: 'admin.user.manage', target: /\/admin\/users\/[^/]+$/, triggers: ['404' as const, '403' as const] },
    { name: '사용자 역할 변경', path: `/admin/users?user=${ID(3)}`, open: ['역할 변경'], read: 'admin.user.manage', target: /\/admin\/users\/[^/]+$/, triggers: ['404' as const, '403' as const] },
    { name: '사용자 비활성(이관 대상)', path: `/admin/users?user=${ID(3)}`, open: ['[role="dialog"] [data-action="deactivate"]', '[data-action="toggle-confirm"]'], server: () => { const f = fakeServer(); f.mode.open = { counts: { openLeads: 3 } }; return f.fetch; }, read: 'admin.user.manage', target: /\/admin\/users\/[^/]+$/, triggers: ['404' as const, '403' as const] },
  ].map((s) => ({ server: () => fakeServer().fetch, role: 'ADMIN' as const, userId: ID(1), ...s }));
  it.each(surfaces.flatMap((s) => s.triggers.map((t) => [s.name, t, s] as const)))('%s — %s', async (name, trigger, s) => {
    const { kept, notice } = await run(s, trigger);
    process.stdout.write(`MATRIX\t${name}\t${trigger}\t${kept ? '입력 남음' : notice ? '안내' : '말없이 사라짐'}\n`);
    expect(kept || notice, '입력이 사라졌는데 안내가 없다').toBe(true);
    expect(kept && notice, '입력이 남았는데 저장되지 않았다고 알린다').toBe(false);
  });
  describeSaveRefused(surfaces.filter((s) => s.name !== '사용자 등록'));
  describeSaveRefusedReshaped(surfaces.filter((s) => s.name !== '사용자 등록'));
  describeLostSurvivesRecheck(surfaces.filter((s) => s.name !== '사용자 등록'));
});

describe('남이 먼저 저장한 뒤(forms/basis.ts)', () => {
  describeHeldTarget(
    [
      { name: '사용자 이름 수정', path: `/admin/users?user=${ID(3)}`, open: ['이름 수정'], read: 'admin.user.manage', target: /users/ },
      { name: '사용자 역할 변경', path: `/admin/users?user=${ID(3)}`, open: ['역할 변경'], read: 'admin.user.manage', target: /users/ },
    ].map((s) => ({ server: () => fakeServer().fetch, role: 'ADMIN' as const, userId: ID(1), ...s })),
  );
  // 비활성(이관)은 먼저 거절(이관 대상 있음)을 받아야 창이 열린다. 412 뒤에는 창이 닫히고 처음부터 다시 한다
  describeHeldTarget([
    { name: '사용자 비활성(이관 대상)', path: `/admin/users?user=${ID(3)}`, open: ['[role="dialog"] [data-action="deactivate"]', '[data-action="toggle-confirm"]'], server: () => { const f = fakeServer(); f.mode.open = { counts: { openLeads: 3 } }; return f.fetch; }, read: 'admin.user.manage', target: /users/, role: 'ADMIN' as const, userId: ID(1), closes: true },
  ]);
});

describe('412 뒤 불러오고 저장(screen-spec §10 저장의 바탕)', () => {
  const surface = { server: () => fakeServer().fetch, role: 'ADMIN' as const, userId: ID(1), read: 'admin.user.manage', target: /users/, path: `/admin/users?user=${ID(3)}` };
  describeReloadUntouched([
    {
      ...surface, name: '사용자 이름', open: ['이름 수정'], mine: [['[name="displayName"]', '내 이름']],
      others: (o) => void (o.id === ID(3) && (o.displayName = '남의 이름')),
      check: (b) => expect(b).toEqual({ displayName: '내 이름' }),
      field: { at: '[name="displayName"]', latest: '남의 이름', sent: (b) => b.displayName },
    },
    {
      // 목록은 한 칸이다. 고친 목록은 내 목록 전체가 나간다
      ...surface, name: '사용자 역할', open: ['역할 변경'], mine: [['[data-role="INTEGRATION_OPERATOR"] input']],
      others: (o) => void (o.id === ID(3) && Array.isArray(o.roles) && (o.roles = ['SALES_REP', 'SALES_MANAGER'])),
      check: (b) => expect(b).toEqual({ roles: ['SALES_REP', 'INTEGRATION_OPERATOR'] }),
    },
  ]);
  // 역할 목록은 한 칸이다. 고치지 않았으면 저장할 수 없어 남이 바꾼 역할을 되돌리는 길이 없다
  it('사용자 역할 — 켰다가 끈 것은 고치지 않은 것이라 저장 버튼이 잠긴다', async () => {
    const { user } = await openSurface({ ...surface, name: '사용자 역할', open: ['역할 변경'] });
    const box = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('.c-layer [data-role="INTEGRATION_OPERATOR"] input');
      expect(found).toBeTruthy();
      return found!;
    });
    const save = () => [...document.querySelectorAll<HTMLButtonElement>('.c-layer [data-action="submit"]')].at(-1)!;
    await user.click(box);
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(box);
    await waitFor(() => expect(save().disabled).toBe(true));
  });
});

describe('남이 먼저 저장한 뒤 — 입력 없는 확인 창', () => {
  describeHeldTarget([{ name: '사용자 비활성 전환', path: `/admin/users?user=${ID(3)}`, open: ['[role="dialog"] [data-action="deactivate"]'], read: 'admin.user.manage', target: /users/, server: () => fakeServer().fetch, role: 'ADMIN' as const, userId: ID(1), noInput: true }]);
});
