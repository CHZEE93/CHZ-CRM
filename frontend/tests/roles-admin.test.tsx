// @vitest-environment jsdom
/**
 * P6 FE-A2 역할·권한 화면. 가짜 서버(fetch 대역)는 이 파일 안(계약 v1.0.31, 182c9dc), 값은 모두 가상 — **실서버 대조는 live 단계**. 가짜 서버는 권한 규칙을 판정하지 않는다:
 * 화면이 응답의 값만 따르는지 보려고 값을 바꿔 가며 준다.
 */
import { describeLostSurvivesRecheck, describeSaveRefused, describeSaveRefusedReshaped, run, type Surface, type Trigger } from './helpers/lostInput';
import { describeHeldTarget } from './helpers/heldTarget';
import { describeReloadUntouched, type Body } from './helpers/reloadUntouched';
import { fetchOf } from './helpers/appEnv';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, setCsrfToken } from '../src/api';
import type { MeOut } from '../src/api/generated';
import { permissionLabel } from '../src/admin/permissionLabels';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { PERMISSION_CATALOG } from '../src/auth/permissionCatalog';
import { PERM, type CurrentUser } from '../src/auth/user';
import { CASCADE_TIMING } from '../src/admin/RolesPage';
import { lookupKeys } from '../src/lookups/queries';
import { renderAppAt, setupDom, type Handler } from './helpers/appEnv';
import { SESSION } from './helpers/session';
import { json, problem } from './helpers/fakeFetch';
import { grantsFor } from './helpers/permissionTable';

const ADMIN: CurrentUser = FAKE_USERS.ADMIN;

interface Row {
  permission: string;
  label: string;
  grants: { scope: string; accessLevel: 'FULL' | 'SUMMARY' }[];
  allowedScopes: string[];
  editable: boolean;
  lockedReason: string | null;
  lockedMessage: string | null;
  scopeBoundBy: string[];
  scopeBoundMode: string | null;
  defaultGrants: Row['grants'] | null;
  notice: string | null;
}
type Action = { action: string; enabled: boolean; reasonCode: string | null };
interface Role {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  isActive: boolean;
  assignedCount: number;
  version: number;
  permissions: Row[];
  availableActions: Action[];
}

const full = (scope: string) => ({ scope, accessLevel: 'FULL' as const });
const row = (permission: string, scopes: string[] = [], over: Partial<Row> = {}): Row => ({
  permission,
  // 서버가 주는 이름(권한 목록의 이름과 같은 값)
  label: permissionLabel(permission),
  grants: scopes.map(full),
  allowedScopes: ['OWN', 'COMPANY'],
  editable: true,
  lockedReason: null,
  lockedMessage: null,
  scopeBoundBy: [],
  scopeBoundMode: null,
  defaultGrants: null,
  notice: null,
  ...over,
});
const locked = (permission: string, message: string, grants: Row['grants'] = []): Row => row(permission, [], { grants, editable: false, allowedScopes: [], lockedReason: 'PERMISSION_NOT_ASSIGNABLE', lockedMessage: message });

const table = (): Row[] => [
  locked('account.read', '고객 조회 범위는 고정입니다(가상 문구).', [full('OWN'), { scope: 'COMPANY', accessLevel: 'SUMMARY' }]),
  row('lead.read', ['OWN']),
  row('lead.update', ['OWN'], { scopeBoundBy: ['lead.read'], scopeBoundMode: 'AT_MOST' }),
  row('opportunity.read', ['OWN']),
  row('catalog.read', ['COMPANY'], { allowedScopes: ['COMPANY'] }),
  row('report.read', ['OWN'], { scopeBoundBy: ['opportunity.read'], scopeBoundMode: 'SAME' }),
  locked('admin.role.manage', '관리자 권한은 줄 수 없습니다(가상 문구).'),
];

const actions = (over: Partial<Record<'update' | 'update-permissions' | 'copy', string | null>> = {}): Action[] =>
  (['update', 'update-permissions', 'copy'] as const).map((action) => ({ action, enabled: !over[action], reasonCode: over[action] ?? null }));

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeServer() {
  const calls: Call[] = [];
  const role = (id: string, code: string, name: string, over: Partial<Role> = {}): Role => ({ id, code, name, isSystem: false, isActive: true, assignedCount: 3, version: 4, permissions: table(), availableActions: actions(), ...over });
  const roles: Role[] = [
    role('r-admin', 'ADMIN', '운영 관리자', { isSystem: true, assignedCount: 1, availableActions: actions({ update: 'SYSTEM_ROLE_PROTECTED', 'update-permissions': 'SYSTEM_ROLE_PROTECTED', copy: 'SYSTEM_ROLE_PROTECTED' }) }),
    role('r-rep', 'SALES_REP', '영업 담당자', { isSystem: true, availableActions: actions({ update: 'SYSTEM_ROLE_PROTECTED' }) }),
    role('r-custom', 'CUSTOM_1', '지원 담당'),
    role('r-off', 'CUSTOM_2', '단기 지원', { isActive: false, assignedCount: 0, availableActions: actions({ copy: 'INVALID_STATE_TRANSITION' }) }),
  ];
  const mode = {
    /** 다음 변경 요청 하나에 돌려줄 응답 */
    next: null as null | (() => ReturnType<typeof reply>),
    gate: null as null | Promise<void>,
  };

  /** `appEnv`의 응답 모양. Content-Type은 그쪽이 정한다 */
  const reply = async (res: Response) => {
    const headers = Object.fromEntries(res.headers);
    delete headers['content-type'];
    return { status: res.status, headers, body: await res.text() };
  };
  const summary = (r: Role) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'permissions' && k !== 'availableActions'));
  const detail = (r: Role, status = 200) => reply(json(r, status, { ETag: `"${r.version}"` }));

  const handle: Handler = async (req) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname.replace('/api/v1', '');
    const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : undefined;
    calls.push({ method: req.method, path: path + url.search, headers: req.headers, body });
    if (path === '/admin/roles' && req.method === 'GET') return reply(json({ items: roles.map(summary) }));
    if (req.method !== 'GET') {
      if (mode.gate) await mode.gate;
      const next = mode.next;
      mode.next = null;
      if (next) return next();
    }
    if (path === '/admin/roles') {
      const src = roles.find((r) => r.id === body!.sourceRoleId)!;
      const made = role('r-new', 'CUSTOM_3', String(body!.name), { assignedCount: 0, version: 1, permissions: src.permissions });
      roles.push(made);
      return detail(made, 201);
    }
    const [, id, sub] = /^\/admin\/roles\/([^/]+)(\/permissions)?$/.exec(path) ?? [];
    const r = roles.find((x) => x.id === id);
    if (!r) return reply(problem(404, 'NOT_FOUND'));
    if (req.method === 'GET') return detail(r);
    if (req.headers['if-match'] !== `"${r.version}"`) return reply(problem(412, 'VERSION_CONFLICT', { currentVersion: r.version }));
    r.version += 1;
    if (sub) {
      const sent = body!.permissions as { permission: string; scope: string }[];
      r.permissions = r.permissions.map((p) => (p.editable ? { ...p, grants: sent.filter((s) => s.permission === p.permission).map((s) => full(s.scope)) } : p));
    } else r.name = String(body!.name);
    return detail(r);
  };
  const writes = () => calls.filter((c) => c.method !== 'GET');
  const sentPermissions = () => (writes().at(-1)!.body as { permissions: { permission: string; scope: string }[] }).permissions.map((p) => `${p.permission}:${p.scope}`);
  return { handle, calls, writes, sentPermissions, roles, mode, reply, role: (id: string) => roles.find((r) => r.id === id)! };
}
type Server = ReturnType<typeof fakeServer>;

beforeEach(setupDom);
afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.unstubAllGlobals();
});

const panel = () => document.querySelector<HTMLElement>('[data-record="role"]')!;
const line = (permission: string) => document.querySelector<HTMLElement>(`tr[data-permission="${permission}"]`)!;
const select = (permission: string) => line(permission).querySelector<HTMLSelectElement>('select')!;
const options = (permission: string) => [...select(permission).options].map((o) => o.value);
const saveButton = () => document.querySelector<HTMLButtonElement>('button[data-action="update-permissions"]')!;
const summaryLines = () => [...document.querySelectorAll('[data-change]')].map((e) => e.textContent);

async function openRole(srv: Server, id = 'r-custom') {
  const user = userEvent.setup();
  const app = renderAppAt(`/admin/roles?role=${id}`, srv.handle, ADMIN);
  await waitFor(() => expect(document.querySelector('tr[data-permission]')).toBeTruthy());
  return { user, ...app };
}

describe('목록과 편집표는 서버 응답대로', () => {
  it('목록(꺼진 역할 포함)·서버 순서의 행·고정 행의 서버 문구', async () => {
    const srv = fakeServer();
    await openRole(srv);
    const list = document.querySelector<HTMLElement>('[data-state-region="role-list"]')!;
    expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['운영 관리자 (1명) · 기본 역할', '영업 담당자 (3명) · 기본 역할', '지원 담당 (3명)', '단기 지원 (0명) · 비활성']);
    expect(srv.calls[0]!.path).toBe('/admin/roles?includeInactive=true');
    expect([...document.querySelectorAll('tr[data-permission]')].map((e) => e.getAttribute('data-permission'))).toEqual(table().map((r) => r.permission));
    // 행은 이름만 보인다 — 권한 코드는 data 속성에만 있다(QA2-P7-07)
    expect(document.querySelector('[data-slot="role-permissions"]')!.textContent).not.toMatch(/[a-z]+\.[a-z_]+/);
    expect(line('account.read').querySelector('select')).toBeNull();
    expect(line('account.read').querySelector('[data-slot="granted"]')!.textContent).toBe('본인, 기업 전체(요약만)');
    expect(line('account.read').querySelector('[data-slot="locked"]')!.textContent).toBe('고객 조회 범위는 고정입니다(가상 문구).');
    expect(line('admin.role.manage').querySelector('[data-slot="locked"]')!.textContent).toBe('관리자 권한은 줄 수 없습니다(가상 문구).');
    expect(options('catalog.read')).toEqual(['', 'COMPANY']);
    expect(saveButton().disabled).toBe(true);
  });

  it('응답의 editable·allowedScopes를 바꾸면 화면이 그대로 따라 바뀐다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [
      row('admin.role.manage', [], { allowedScopes: ['OWN'] }),
      row('lead.read', ['OWN'], { editable: false, lockedMessage: '가상 잠금' }),
      row('catalog.read', [], { allowedScopes: ['OWN', 'COMPANY'] }),
    ];
    await openRole(srv);
    expect(options('admin.role.manage')).toEqual(['', 'OWN']);
    expect(line('lead.read').querySelector('select')).toBeNull();
    expect(line('lead.read').textContent).toContain('가상 잠금');
    expect(options('catalog.read')).toEqual(['', 'OWN', 'COMPANY']);
  });

  it('모르는 권한 코드·범위 값·mode, 서로 묶인 행이 와도 깨지지 않는다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [
      row('future.thing', ['REGION'], { allowedScopes: ['REGION', 'COMPANY'] }),
      row('lead.read', ['OWN'], { scopeBoundBy: ['lead.update'], scopeBoundMode: 'AT_MOST' }),
      row('lead.update', ['OWN'], { scopeBoundBy: ['lead.read'], scopeBoundMode: 'AT_MOST' }),
      row('task.read', ['OWN'], { scopeBoundBy: ['lead.read'], scopeBoundMode: 'SOMETHING_NEW' }),
      row('task.create', [], { scopeBoundBy: ['no.such'], scopeBoundMode: 'SAME' }),
    ];
    srv.role('r-custom').availableActions = [...actions(), { action: 'archive', enabled: true, reasonCode: null }, { action: 'purge', enabled: false, reasonCode: 'SOMETHING' }];
    await openRole(srv);
    expect(line('future.thing').querySelector('b')!.textContent).toBe('future.thing');
    expect([...select('future.thing').options].map((o) => o.textContent)).toEqual(['없음', 'REGION', '기업 전체']);
    expect(options('task.read')).toEqual(['', 'OWN', 'COMPANY']);
    expect(options('task.create')).toEqual(['', 'OWN', 'COMPANY']);
    expect(options('lead.update')).toEqual(['', 'OWN']);
    // 모르는 행위는 그리지 않는다
    expect([...panel().querySelectorAll('[data-action]')].map((e) => e.getAttribute('data-action')).sort()).toEqual(['copy', 'update', 'update-permissions']);
  });

  it('권한 이름은 서버의 label을 쓴다 — 행·선택 칸·함께 바뀐 목록·때문 문구·변경 요약', async () => {
    const srv = fakeServer();
    const rows = srv.roles.find((r) => r.id === 'r-custom')!.permissions;
    for (const r of rows) r.label = `서버 이름 ${r.permission}`;
    const { user } = await openRole(srv);
    expect(line('lead.read').querySelector('b')!.textContent).toBe('서버 이름 lead.read');
    expect(select('lead.read').getAttribute('aria-label')).toBe('서버 이름 lead.read 범위');
    await user.selectOptions(select('lead.read'), '');
    const by = "'서버 이름 lead.read' 때문";
    expect(panel().querySelector('[data-slot="cascade-notice"] li')!.textContent).toContain('서버 이름 lead.update: 빠짐');
    expect(panel().querySelector('[data-slot="cascade-notice"] li')!.textContent).toContain(by);
    expect(line('lead.update').querySelector('[data-slot="cascaded"]')!.textContent).toContain(by);
    const summary = panel().querySelector('[data-slot="change-summary"]')!.textContent!;
    expect(summary).toContain('서버 이름 lead.read: 제거');
    expect(summary).toContain('서버 이름 lead.update: 제거');
    expect(summary).toContain(by);
    expect(summary).not.toContain('Lead 조회');
  });

  it('권한 목록의 모든 권한에 표시 이름이 있다', () => {
    expect(PERMISSION_CATALOG.filter((p) => permissionLabel(p) === p)).toEqual([]);
  });
});

describe('다른 행에 묶인 범위(scopeBoundBy·scopeBoundMode)', () => {
  it('AT_MOST는 묶는 행의 지금 선택 이하, SAME은 같은 범위만 — 묶는 행을 바꾸면 따라 바뀐다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    expect(options('lead.update')).toEqual(['', 'OWN']);
    expect(options('report.read')).toEqual(['', 'OWN']);
    await user.selectOptions(select('lead.read'), 'COMPANY');
    await user.selectOptions(select('opportunity.read'), 'COMPANY');
    expect(options('lead.update')).toEqual(['', 'OWN', 'COMPANY']);
    // SAME: 지금 값(본인)은 조용히 바꾸지 않고 남긴 채 무엇이 왜 맞지 않는지 보인다
    expect(options('report.read')).toEqual(['', 'COMPANY', 'OWN']);
    expect(select('report.read').value).toBe('OWN');
    expect(line('report.read').querySelector('[data-slot="mismatch"]')!.textContent).toContain("'영업기회 조회' 범위(기업 전체)와 같아야 합니다.");
    expect(document.querySelector('[data-slot="mismatch-count"]')!.textContent).toContain('1개');
    // 경고 기호는 .p-hint.err의 CSS가 붙인다 — 글자로 또 쓰면 두 번 보인다
    expect(line('report.read').querySelector('[data-slot="mismatch"]')!.textContent).not.toContain('⚠');
    await user.selectOptions(select('report.read'), 'COMPANY');
    expect(line('report.read').querySelector('[data-slot="mismatch"]')).toBeNull();
    expect(document.querySelector('[data-slot="mismatch-count"]')).toBeNull();
  });

  it('응답의 두 필드를 바꾸면 선택지가 따라 바뀐다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [
      row('lead.read', ['COMPANY']),
      row('lead.update', [], { scopeBoundBy: ['lead.read'], scopeBoundMode: 'SAME' }),
      row('task.read', ['OWN']),
      row('task.create', [], { scopeBoundBy: ['task.read'], scopeBoundMode: 'AT_MOST' }),
      row('activity.create', [], { scopeBoundBy: [], scopeBoundMode: null }),
    ];
    await openRole(srv);
    expect(options('lead.update')).toEqual(['', 'COMPANY']);
    expect(options('task.create')).toEqual(['', 'OWN']);
    expect(options('activity.create')).toEqual(['', 'OWN', 'COMPANY']);
  });

  const announce = () => document.querySelector<HTMLElement>('[data-slot="cascade-announce"]')!;
  const notice = () => document.querySelector<HTMLElement>('[data-slot="cascade-notice"]');
  const values = (...permissions: string[]) => permissions.map((p) => select(p).value);

  it('묶는 권한을 끄면 함께 빠지고 알린다 — 다시 켜면 돌아오고, 저장 본문·요약은 계산 결과', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    expect(announce().getAttribute('role')).toBe('status');
    expect(announce().textContent).toBe('');
    await user.selectOptions(select('lead.read'), '');
    expect(notice()!.textContent).toContain("Lead 수정: 빠짐 — 'Lead 조회' 때문");
    expect(notice()!.textContent).not.toContain('⚠');
    await waitFor(() => expect(announce().textContent).toBe('함께 바뀐 권한: Lead 수정 빠짐.'));
    expect(select('lead.update').value).toBe('');
    expect(line('lead.update').getAttribute('data-cascaded')).toBe('removed');
    expect(line('lead.update').querySelector('[data-slot="cascaded"]')!.textContent).toContain('함께 빠짐');
    expect(options('lead.update')).toEqual(['']);
    expect(document.querySelector('[data-slot="cascade-removed"]')!.textContent).toBe("함께 빠지는 권한 1건Lead 수정: 제거 (본인) — 'Lead 조회' 때문");

    await user.selectOptions(select('lead.read'), 'OWN');
    expect(select('lead.update').value).toBe('OWN');
    expect(notice()).toBeNull();
    expect(document.querySelector('[data-cascaded]')).toBeNull();
    expect(summaryLines()).toEqual([]);
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => expect(announce().textContent).toBe('함께 바뀌었던 권한이 고른 값으로 돌아왔습니다.'));

    await user.selectOptions(select('lead.read'), '');
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.sentPermissions()).toEqual(['opportunity.read:OWN', 'catalog.read:COMPANY', 'report.read:OWN']);
    expect(notice()).toBeNull();
    await waitFor(() => expect(announce().textContent).toBe(''));
  });

  it('방향키로 빈 값을 지나 다른 값에 닿아도 묶인 선택이 남는다. 지나가는 동안에는 읽지 않는다', async () => {
    const srv = fakeServer();
    const saved = CASCADE_TIMING.announceMs;
    CASCADE_TIMING.announceMs = 60_000;
    try {
      const { user } = await openRole(srv);
      // 닫힌 선택 칸의 방향키는 값마다 change를 낸다
      for (const v of ['', 'OWN', 'COMPANY']) await user.selectOptions(select('lead.read'), v);
      expect(announce().textContent).toBe('');
      expect(values('lead.read', 'lead.update')).toEqual(['COMPANY', 'OWN']);
      expect(document.querySelector('[data-cascaded]')).toBeNull();
      expect(summaryLines()).toEqual(['Lead 조회: 범위 변경 (본인 → 기업 전체)']);
    } finally {
      CASCADE_TIMING.announceMs = saved;
    }
  });

  it('묶인 권한을 직접 바꾼 뒤에는 그 값이 기준 — 직접 뺀 것은 돌아오지 않고, 직접 넓힌 값은 좁아졌다 돌아온다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.update'), '');
    await user.selectOptions(select('lead.read'), '');
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(select('lead.update').value).toBe('');

    await user.selectOptions(select('lead.update'), 'COMPANY');
    await user.selectOptions(select('lead.read'), 'OWN');
    expect(select('lead.update').value).toBe('OWN');
    expect(line('lead.update').getAttribute('data-cascaded')).toBe('narrowed');
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(select('lead.update').value).toBe('COMPANY');

    // 좁아진 상태에서 직접 고르면 그 값이 새 기준
    await user.selectOptions(select('lead.read'), 'OWN');
    await user.selectOptions(select('lead.update'), '');
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(select('lead.update').value).toBe('');

    await user.click(document.querySelector<HTMLElement>('[data-action="discard"]')!);
    expect(values('lead.read', 'lead.update')).toEqual(['OWN', 'OWN']);
    expect(notice()).toBeNull();
  });

  it('여러 단계(가 → 나 → 다): 끝까지 따라가고, 돌려놓으면 모두 돌아온다. 순서와 무관하다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [
      row('lead.read', ['COMPANY']),
      row('lead.update', ['COMPANY'], { scopeBoundBy: ['lead.read'], scopeBoundMode: 'AT_MOST' }),
      row('lead.convert', ['COMPANY'], { scopeBoundBy: ['lead.update'], scopeBoundMode: 'AT_MOST' }),
      row('lead.create', ['OWN'], { scopeBoundBy: [], scopeBoundMode: null }),
    ];
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.read'), 'OWN');
    expect(values('lead.update', 'lead.convert', 'lead.create')).toEqual(['OWN', 'OWN', 'OWN']);
    expect(document.querySelector('[data-slot="cascade-narrowed"] h4')!.textContent).toBe('함께 좁아지는 권한 2건');
    await user.selectOptions(select('lead.read'), '');
    expect(values('lead.update', 'lead.convert', 'lead.create')).toEqual(['', '', 'OWN']);
    expect(document.querySelector('[data-slot="cascade-removed"] h4')!.textContent).toBe('함께 빠지는 권한 2건');
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(values('lead.update', 'lead.convert', 'lead.create')).toEqual(['COMPANY', 'COMPANY', 'OWN']);
    expect(summaryLines()).toEqual([]);

    await user.selectOptions(select('lead.read'), '');
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.sentPermissions()).toEqual(['lead.create:OWN']);
  });

  it('세 단계 연쇄: 조회가 좁아지면 그 조회에 묶인 조회, 다시 거기에 묶인 행위까지 계산된 범위를 따른다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [
      row('lead.read', ['COMPANY']),
      row('opportunity.read', ['COMPANY']),
      row('task.read', ['COMPANY'], { scopeBoundBy: ['lead.read', 'opportunity.read'], scopeBoundMode: 'AT_MOST' }),
      row('task.update', ['COMPANY'], { scopeBoundBy: ['task.read'], scopeBoundMode: 'AT_MOST' }),
    ];
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.read'), 'OWN');
    expect(values('task.read', 'task.update')).toEqual(['OWN', 'OWN']);
    expect(options('task.update')).toEqual(['', 'OWN']);
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(values('task.read', 'task.update')).toEqual(['COMPANY', 'COMPANY']);
    expect(saveButton().disabled).toBe(true);
  });

  it('네 단계 연쇄: 영업기회 조회 → 견적 조회 → 견적 행위 → 그 행위에 묶인 행(가상)', async () => {
    const srv = fakeServer();
    const by = (p: string) => ({ scopeBoundBy: [p], scopeBoundMode: 'AT_MOST' });
    srv.role('r-custom').permissions = [
      row('opportunity.read', ['COMPANY']),
      row('quotation.read', ['COMPANY'], by('opportunity.read')),
      row('quotation.create', ['COMPANY'], by('quotation.read')),
      row('quotation.submit', ['COMPANY'], by('quotation.create')),
    ];
    const { user } = await openRole(srv);
    const chain = ['quotation.read', 'quotation.create', 'quotation.submit'];
    await user.selectOptions(select('opportunity.read'), 'OWN');
    expect(values(...chain)).toEqual(['OWN', 'OWN', 'OWN']);
    await user.selectOptions(select('opportunity.read'), '');
    expect(values(...chain)).toEqual(['', '', '']);
    await user.selectOptions(select('opportunity.read'), 'COMPANY');
    expect(values(...chain)).toEqual(['COMPANY', 'COMPANY', 'COMPANY']);
    expect(saveButton().disabled).toBe(true);
  });

  it('둘에 묶인 권한: 둘 다 충분해야 돌아온다', async () => {
    const srv = fakeServer();
    const bound = { scopeBoundBy: ['opportunity.read', 'lead.read'], scopeBoundMode: 'AT_MOST' };
    srv.role('r-custom').permissions = [row('opportunity.read', ['COMPANY']), row('lead.read', ['COMPANY']), row('task.read', ['COMPANY'], bound)];
    const { user } = await openRole(srv);
    await user.selectOptions(select('opportunity.read'), '');
    await user.selectOptions(select('lead.read'), 'OWN');
    expect(select('task.read').value).toBe('');
    await user.selectOptions(select('opportunity.read'), 'COMPANY');
    expect(select('task.read').value).toBe('OWN');
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(select('task.read').value).toBe('COMPANY');
    expect(saveButton().disabled).toBe(true);
  });

  it.each([
    ['0개', [], ['', 'OWN', 'COMPANY'], []],
    ['1개', ['opportunity.read'], ['', 'OWN'], ['task.read']],
    ['2개', ['opportunity.read', 'lead.read'], ['', 'OWN'], ['task.read', 'activity.read']],
  ])('scopeBoundBy 원소 %s: 선택지와 함께 빠지는 목록이 응답대로', async (_n, by, taskOptions, dropped) => {
    const srv = fakeServer();
    const bound = { scopeBoundBy: by, scopeBoundMode: by.length ? 'AT_MOST' : null };
    srv.role('r-custom').permissions = [
      row('opportunity.read', ['OWN']),
      row('lead.read', ['COMPANY']),
      row('task.read', ['OWN'], bound),
      row('activity.read', ['OWN'], by.length > 1 ? bound : {}),
    ];
    const { user } = await openRole(srv);
    // 좁은 쪽이 상한
    expect(options('task.read')).toEqual(taskOptions);
    await user.selectOptions(select('opportunity.read'), '');
    expect([...document.querySelectorAll('tr[data-cascaded]')].map((e) => e.getAttribute('data-permission'))).toEqual(dropped);
    await user.selectOptions(select('opportunity.read'), 'OWN');
    expect(values('task.read', 'activity.read')).toEqual(['OWN', 'OWN']);
    expect(document.querySelector('[data-cascaded]')).toBeNull();
  });

  it('둘에 묶인 권한은 하나만 없어도 줄 수 없고, 사유는 없는 쪽을 댄다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [
      row('opportunity.read', ['OWN']),
      row('lead.read'),
      row('task.read', [], { scopeBoundBy: ['opportunity.read', 'lead.read'], scopeBoundMode: 'AT_MOST' }),
    ];
    const { user } = await openRole(srv);
    expect(select('task.read').disabled).toBe(true);
    expect(line('task.read').querySelector('[data-slot="limited"]')!.textContent).toBe("'Lead 조회' 권한(전체 보기)이 없어 줄 수 없습니다.");
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(options('task.read')).toEqual(['', 'OWN']);
  });

  it('요약 부여만 있는 역할(연동 운영자 복사본 모양): 접근 수준까지 표시, 묶인 행은 선택 불가, 본문에 잠긴 행 없음', async () => {
    const srv = fakeServer();
    const summaryOf = (scope: string) => ({ scope, accessLevel: 'SUMMARY' as const });
    srv.role('r-custom').permissions = [
      locked('account.read', '가상 고정', [summaryOf('COMPANY')]),
      row('account.update', [], { scopeBoundBy: ['account.read'], scopeBoundMode: 'AT_MOST' }),
      locked('contact.read', '가상 고정', [full('OWN'), summaryOf('COMPANY')]),
      row('catalog.read', ['COMPANY'], { allowedScopes: ['COMPANY'] }),
      row('task.read'),
    ];
    const { user } = await openRole(srv);
    expect(line('account.read').querySelector('[data-slot="granted"]')!.textContent).toBe('기업 전체(요약만)');
    expect(line('contact.read').querySelector('[data-slot="granted"]')!.textContent).toBe('본인, 기업 전체(요약만)');
    expect(select('account.update').disabled).toBe(true);
    expect(options('account.update')).toEqual(['']);
    expect(line('account.update').querySelector('[data-slot="limited"]')!.textContent).toContain('권한(전체 보기)이 없어 줄 수 없습니다.');

    await user.selectOptions(select('task.read'), 'COMPANY');
    expect(summaryLines()).toEqual(['Task 조회: 추가 (기업 전체)']);
    await user.click(saveButton());
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelectorAll('[data-slot="widened"] li')).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.sentPermissions()).toEqual(['catalog.read:COMPANY', 'task.read:COMPANY']);
    expect(line('contact.read').querySelector('[data-slot="granted"]')!.textContent).toBe('본인, 기업 전체(요약만)');
  });

  it('묶는 행의 요약 부여는 상한으로 세지 않는다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [table()[0]!, row('account.update', [], { scopeBoundBy: ['account.read'], scopeBoundMode: 'AT_MOST' })];
    await openRole(srv);
    expect(options('account.update')).toEqual(['', 'OWN']);
  });
});

describe('행의 서버 안내(notice)', () => {
  const NOTICE = '가상 안내: 이 권한을 주면 금액이 보입니다.';
  const notices = () => [...document.querySelectorAll('tr[data-permission] [data-slot="notice"]')].map((e) => [e.closest('tr')!.getAttribute('data-permission'), e.textContent]);

  it.each([['integration.read'], ['task.read']])('notice가 온 행에만 보이고 선택 칸의 설명으로 이어진다 — 이름으로 고르지 않는다(%s)', async (permission) => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = ['integration.read', 'task.read', 'lead.read'].map((p) => row(p, [], p === permission ? { notice: NOTICE } : {}));
    await openRole(srv);
    expect(notices()).toEqual([[permission, `ⓘ ${NOTICE}`]]);
    const described = select(permission).getAttribute('aria-describedby')!;
    expect(document.getElementById(described)!.textContent).toContain(NOTICE);
    expect(select('lead.read').getAttribute('aria-describedby')).toBeNull();
  });

  it('잠긴 행은 안내와 잠금 문구를 둘 다 보인다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [{ ...locked('audit.read', '가상 잠금'), notice: NOTICE }];
    await openRole(srv);
    expect(line('audit.read').querySelector('[data-slot="notice"]')!.textContent).toContain(NOTICE);
    expect(line('audit.read').querySelector('[data-slot="locked"]')!.textContent).toBe('가상 잠금');
  });

  it('새로 켜는 변경은 변경 요약에 안내를 함께 — 이미 가진 권한의 범위 변경에는 없다. 확인 창 목록에는 넣지 않는다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [row('task.read', [], { notice: NOTICE }), row('lead.read', ['OWN'], { notice: '가상 다른 안내' })];
    const { user } = await openRole(srv);
    const shown = () => [...document.querySelectorAll('[data-slot="change-notice"]')].map((e) => [e.closest('[data-change]')!.getAttribute('data-change'), e.textContent]);
    await user.selectOptions(select('lead.read'), 'COMPANY');
    expect(shown()).toEqual([]);
    await user.selectOptions(select('task.read'), 'COMPANY');
    expect(shown()).toEqual([['task.read', NOTICE]]);
    await user.click(saveButton());
    expect((await screen.findByRole('dialog')).textContent).not.toContain(NOTICE);
  });
});

describe('저장 — 전체 교체', () => {
  it('editable 행 중 선택된 것만(바꾸지 않은 것 포함) If-Match = role.version으로 보낸다. 되돌리면 저장 불가', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.update'), '');
    expect(summaryLines()).toEqual(['Lead 수정: 제거 (본인)']);
    await user.selectOptions(select('lead.update'), 'OWN');
    expect(saveButton().disabled).toBe(true);
    expect(document.querySelector('[data-slot="change-summary"]')).toBeNull();

    await user.selectOptions(select('lead.update'), '');
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    const put = srv.writes()[0]!;
    expect([put.method, put.path, put.headers['if-match']]).toEqual(['PUT', '/admin/roles/r-custom/permissions', '"4"']);
    expect(srv.sentPermissions()).toEqual(['lead.read:OWN', 'opportunity.read:OWN', 'catalog.read:COMPANY', 'report.read:OWN']);
    expect(select('lead.update').value).toBe('');
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => expect(document.activeElement?.id).toBe('role-name'));
  });

  it('응답에서 어떤 행의 editable을 false로 바꾸면 그 행은 본문에서 빠진다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = table().map((p) => (p.permission === 'opportunity.read' ? { ...p, editable: false, allowedScopes: [], lockedReason: 'PERMISSION_NOT_ASSIGNABLE', lockedMessage: '가상 고정' } : p));
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.update'), '');
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.sentPermissions()).toEqual(['lead.read:OWN', 'catalog.read:COMPANY', 'report.read:OWN']);
  });

  it('이중 제출은 한 번만 나간다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    let release!: () => void;
    srv.mode.gate = new Promise<void>((r) => (release = r));
    await user.selectOptions(select('lead.update'), '');
    await user.dblClick(saveButton());
    expect(saveButton().disabled).toBe(true);
    release();
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.writes()).toHaveLength(1);
  });

  it('넓히는 변경이 있으면 구성원 수와 대상 권한을 확인받고, 취소하면 보내지 않는다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.read'), 'COMPANY');
    await user.selectOptions(select('lead.update'), '');
    await user.click(saveButton());
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('다른 담당자의 기록까지 볼 수 있게 됩니다.');
    expect(dialog.textContent).toContain('구성원 3명');
    expect([...dialog.querySelectorAll('[data-slot="widened"] li')].map((e) => e.textContent)).toEqual(['Lead 조회: 범위 변경 (본인 → 기업 전체)']);
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(srv.writes()).toHaveLength(0);
    expect(select('lead.read').value).toBe('COMPANY');

    await user.click(saveButton());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '저장' }));
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(srv.writes()).toHaveLength(1);
  });

  it('좁히는 변경·본인 범위 추가·범위를 고를 수 없는 권한 추가만 있으면 확인 창이 없다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [row('lead.read', ['COMPANY']), row('task.read'), row('catalog.read', [], { allowedScopes: ['COMPANY'] })];
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.read'), 'OWN');
    await user.selectOptions(select('task.read'), 'OWN');
    await user.selectOptions(select('catalog.read'), 'COMPANY');
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('없던 권한을 기업 전체로 주는 것도 확인받는다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').permissions = [row('task.read')];
    const { user } = await openRole(srv);
    await user.selectOptions(select('task.read'), 'COMPANY');
    await user.click(saveButton());
    expect((await screen.findByRole('dialog')).textContent).toContain('Task 조회: 추가 (기업 전체)');
  });

  it('412: 입력 유지 → 최신 내용을 불러와 비교 → 새 버전으로 저장', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.update'), '');
    const r = srv.role('r-custom');
    r.version = 9;
    r.permissions = r.permissions.map((p) => (p.permission === 'opportunity.read' ? { ...p, grants: [full('COMPANY')] } : p));
    await user.click(saveButton());
    await user.click(await screen.findByRole('button', { name: '최신 내용 불러오기' }));
    await screen.findByText(/최신 내용을 불러왔습니다/);
    expect(select('opportunity.read').value).toBe('COMPANY');
    expect(select('lead.update').value).toBe('');
    expect(summaryLines()).toEqual(['Lead 수정: 제거 (본인)']);
    expect(srv.writes()).toHaveLength(1);
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.writes()[1]!.headers['if-match']).toBe('"9"');
    expect(srv.sentPermissions()).toContain('opportunity.read:COMPANY');
  });

  it.each(['다른 값', '되돌림'] as const)('412 뒤 불러오는 동안: 저장이 막히고 그사이 고른 권한(%s)은 고친 칸으로 남는다', async (how) => {
    const srv = fakeServer();
    let gate: Promise<void> | null = null;
    const held: Handler = async (req) => {
      if (req.method === 'GET' && gate) await gate;
      return srv.handle(req);
    };
    const { user } = await openRole({ ...srv, handle: held });
    await user.selectOptions(select('lead.update'), '');
    const r = srv.role('r-custom');
    r.version = 9;
    r.permissions = r.permissions.map((p) => (p.permission === 'opportunity.read' ? { ...p, grants: [full('COMPANY')] } : p));
    await user.click(saveButton());
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    let release = () => {};
    gate = new Promise<void>((done) => (release = done));
    await user.click(reload);
    expect(saveButton().disabled, '불러오는 동안').toBe(true);
    await user.click(saveButton());
    expect(srv.writes()).toHaveLength(1);
    // 되돌림: 골랐다가 연 때의 값을 다시 고른다
    await user.selectOptions(select('lead.read'), 'COMPANY');
    if (how === '되돌림') await user.selectOptions(select('lead.read'), 'OWN');
    release();
    gate = null;
    await screen.findByText(/최신 내용을 불러왔습니다/);
    expect(select('lead.read').value).toBe(how === '되돌림' ? 'OWN' : 'COMPANY');
    expect(select('lead.update').value).toBe('');
    expect(select('opportunity.read').value).toBe('COMPANY');
    await user.click(saveButton());
    const widen = screen.queryByRole('dialog');
    if (widen) await user.click(widen.querySelector<HTMLButtonElement>('[data-action="widen-confirm"]')!);
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    expect(srv.writes()[1]!.headers['if-match']).toBe('"9"');
    expect(srv.sentPermissions()).toContain(how === '되돌림' ? 'lead.read:OWN' : 'lead.read:COMPANY');
    expect(srv.sentPermissions()).toContain('opportunity.read:COMPANY');
  });

  it.each([
    ['SELF_CHANGE_FORBIDDEN', '자신에게 배정된 역할은 바꿀 수 없습니다. 다른 관리자에게 요청해 주세요.'],
    ['SYSTEM_ROLE_PROTECTED', '운영 관리자 역할의 권한은 바꿀 수 없습니다.'],
  ])('409 %s: 서버 문구를 보이고 입력 유지', async (code, detail) => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.update'), '');
    srv.mode.next = () => srv.reply(problem(409, code, { detail }));
    await user.click(saveButton());
    const banner = await waitFor(() => {
      const el = panel().querySelector<HTMLElement>('[data-slot="form-banner"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(banner.textContent).toContain(detail);
    expect(document.activeElement).toBe(banner);
    expect(select('lead.update').value).toBe('');
  });

  it('확인 창을 거친 저장의 409는 창 안에, 422는 창을 내리고 행에', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.read'), 'COMPANY');
    srv.mode.next = () => srv.reply(problem(409, 'SELF_CHANGE_FORBIDDEN'));
    await user.click(saveButton());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(dialog.querySelector('[data-error-code="SELF_CHANGE_FORBIDDEN"]')).toBeTruthy());
    await user.click(within(dialog).getByRole('button', { name: '취소' }));

    srv.mode.next = () => srv.reply(problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'permissions[0]', code: 'PERMISSION_NOT_ASSIGNABLE', message: '가상 거부' }] }));
    await user.click(saveButton());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(line('lead.read').querySelector('[data-field-error]')!.textContent).toBe('가상 거부');
    await waitFor(() => expect(document.activeElement).toBe(select('lead.read')));
  });

  it('422 PERMISSION_NOT_ASSIGNABLE 여러 건: 보낸 순서의 행 옆에, 입력 유지. 그 행을 고치면 지워진다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('catalog.read'), '');
    // 보낸 본문: lead.read, lead.update, opportunity.read, report.read
    srv.mode.next = () =>
      srv.reply(
        problem(422, 'VALIDATION_ERROR', {
          errors: [
            { field: 'permissions[1]', code: 'PERMISSION_NOT_ASSIGNABLE', message: "'Lead 조회' 권한(전체 보기)이 없어 이 권한을 줄 수 없습니다." },
            { field: 'permissions[3]', code: 'PERMISSION_NOT_ASSIGNABLE', message: '같은 범위로만 줄 수 있습니다.' },
          ],
        }),
      );
    await user.click(saveButton());
    await waitFor(() => expect(line('lead.update').querySelector('[data-field-error]')).toBeTruthy());
    expect(srv.sentPermissions()[1]).toBe('lead.update:OWN');
    expect(line('lead.update').querySelector('[data-field-error]')!.textContent).toBe("'Lead 조회' 권한(전체 보기)이 없어 이 권한을 줄 수 없습니다.");
    // 거부 문구에 권한 코드가 보이지 않는다(서버가 이름으로 쓴다)
    expect([...panel().querySelectorAll('[data-field-error]')].map((e) => e.textContent).join(' ')).not.toMatch(/[a-z_]+\.[a-z_]+/);
    expect(line('report.read').querySelector('[data-field-error]')!.textContent).toBe('같은 범위로만 줄 수 있습니다.');
    expect(select('report.read').getAttribute('aria-invalid')).toBe('true');
    expect(panel().querySelector('[data-slot="form-banner"]')!.textContent).toContain('2개 항목을 확인해주세요.');
    expect(panel().querySelectorAll('[data-slot="form-banner"] li')).toHaveLength(0);
    expect(select('catalog.read').value).toBe('');
    await user.selectOptions(select('lead.update'), '');
    expect(line('lead.update').querySelector('[data-field-error]')).toBeNull();
    expect(line('report.read').querySelector('[data-field-error]')).toBeTruthy();
  });

  it('저장하지 않은 변경이 있으면 복사·이름 변경은 막고, 다른 역할로 옮길 때 확인한다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.update'), '');
    expect(panel().querySelector('button[data-action="copy"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(panel().querySelector('button[data-action="update"]')!.getAttribute('aria-disabled')).toBe('true');
    await user.click(screen.getByRole('link', { name: /영업 담당자/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('입력한 내용이 사라집니다');
    await user.click(within(dialog).getByRole('button', { name: '나가기' }));
    await waitFor(() => expect(panel().querySelector('h2')!.textContent).toBe('영업 담당자'));
    expect(saveButton().disabled).toBe(true);
  });

  it('잠긴 역할(availableActions): 읽기 전용 + 눌러 보기 전에 사유', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv, 'r-admin');
    expect(panel().querySelector('select')).toBeNull();
    const reasons = [...panel().querySelectorAll('[data-slot="blocked-reason"]')].map((e) => e.textContent);
    expect(reasons).toEqual([
      'ⓘ 이 역할 복사 불가: 운영 관리자 역할은 복사할 수 없습니다.',
      'ⓘ 이름 변경 불가: 운영 관리자 역할과 기본 역할의 이름은 바꿀 수 없습니다.',
      'ⓘ 권한 저장 불가: 운영 관리자 역할의 권한은 바꿀 수 없습니다.',
    ]);
    await user.click(saveButton());
    await user.click(panel().querySelector<HTMLElement>('button[data-action="copy"]')!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(srv.writes()).toHaveLength(0);
  });
});

describe('복사와 이름 변경', () => {
  it('복사: 자른 이름 + sourceRoleId → 새 역할의 편집표, 안내와 초점', async () => {
    const srv = fakeServer();
    const { user, router } = await openRole(srv, 'r-rep');
    await user.click(screen.getByRole('button', { name: '이 역할 복사' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('사용자 배정은 복사되지 않으니');
    await user.type(within(dialog).getByLabelText(/새 역할 이름/), '  현장 지원  ');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(router.state.location.search).toBe('?role=r-new'));
    await waitFor(() => expect(panel().querySelector('h2')!.textContent).toBe('현장 지원'));
    expect(srv.writes()[0]!.body).toEqual({ name: '현장 지원', sourceRoleId: 'r-rep' });
    expect(srv.writes()[0]!.headers['idempotency-key']).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.id).toBe('role-name'));
    await screen.findByRole('link', { name: /현장 지원 \(0명\)/ });
  });

  it('복사 성공의 이동에 이탈 확인이 둘 걸려 있지 않다(라우터는 하나만 지원)', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { user, router } = await openRole(fakeServer(), 'r-rep');
    await user.click(screen.getByRole('button', { name: '이 역할 복사' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), '현장 지원');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(router.state.location.search).toBe('?role=r-new'));
    expect(warn.mock.calls.flat().filter((m) => String(m).includes('one blocker'))).toEqual([]);
    warn.mockRestore();
  });

  it('복사의 422: name은 칸 아래, sourceRoleId는 배너. 101자는 보내지 않는다', async () => {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.click(screen.getByRole('button', { name: '이 역할 복사' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText(/새 역할 이름/);
    await user.type(input, 'ㄱ'.repeat(101));
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('100자까지 입력할 수 있습니다.')).toBeTruthy();
    expect(srv.writes()).toHaveLength(0);
    await user.clear(input);
    await user.type(input, '지원 담당');
    srv.mode.next = () =>
      srv.reply(
        problem(422, 'VALIDATION_ERROR', {
          errors: [
            { field: 'name', code: 'INVALID_VALUE', message: '같은 이름의 역할이 있습니다.' },
            { field: 'sourceRoleId', code: 'INVALID_CHOICE', message: '복사할 수 없는 역할입니다.' },
          ],
        }),
      );
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('같은 이름의 역할이 있습니다.')).toBeTruthy();
    expect(within(dialog).getByText('복사할 수 없는 역할입니다.')).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe('지원 담당');
  });

  it('이름 변경: If-Match, 그대로면 저장 불가, 412 뒤 불러와 새 버전으로. 역할·사용자·구성원 조회를 무효화한다', async () => {
    const srv = fakeServer();
    const { user, qc } = await openRole(srv);
    const keys = [['admin/roles', 'choices'], ['admin/users', 'list'], lookupKeys.members] as const;
    for (const k of keys) qc.setQueryData(k, []);
    await user.click(screen.getByRole('button', { name: '이름 변경' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText(/역할 이름/);
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: '저장' }).disabled).toBe(true);
    await user.clear(input);
    await user.type(input, '지원 총괄');
    srv.role('r-custom').version = 6;
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await user.click(await within(dialog).findByRole('button', { name: '최신 내용 불러오기' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await screen.findByText("'지원 총괄' 역할의 이름을 저장했습니다.");
    expect(srv.writes().map((c) => [c.method, c.headers['if-match']])).toEqual([
      ['PATCH', '"4"'],
      ['PATCH', '"6"'],
    ]);
    expect(keys.map((k) => qc.getQueryState(k)!.isInvalidated)).toEqual([true, true, true]);
    await screen.findByRole('link', { name: /지원 총괄/ });
  });
});

describe('비활성화·재활성화·기본값 복원', () => {
  const act = (action: string, reasonCode: string | null = null): Action => ({ action, enabled: !reasonCode, reasonCode });
  const toggles = (off: string | null, on: string | null, restore?: string | null): Action[] => [...actions(), act('deactivate', off), act('reactivate', on), ...(restore === undefined ? [] : [act('restore-defaults', restore)])];
  const button = (action: string) => panel().querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
  const reasons = () => [...panel().querySelectorAll('[data-slot="blocked-reason"]')].map((e) => e.textContent);
  const dialog = () => screen.findByRole('dialog');
  const confirm = async (user: ReturnType<typeof userEvent.setup>) => user.click((await dialog()).querySelector<HTMLElement>('[data-action="role-action-confirm"]')!);
  const POST = /\/actions\//;

  /** 행위 응답: If-Match를 보고 역할을 바꿔 돌려준다. `refuse`가 있으면 그 거부 */
  function withActions(srv: Server, apply: (r: Role) => void) {
    const sent: { path: string; headers: Record<string, string> }[] = [];
    const ctl = { refuse: null as null | Response };
    const handle: Handler = (req) => {
      if (!POST.test(req.url)) return srv.handle(req);
      sent.push({ path: new URL(req.url, 'http://x').pathname.replace('/api/v1', ''), headers: req.headers });
      if (ctl.refuse) {
        const res = ctl.refuse;
        ctl.refuse = null;
        return srv.reply(res);
      }
      const r = srv.role(sent.at(-1)!.path.split('/')[3]!);
      if (req.headers['if-match'] !== `"${r.version}"`) return srv.reply(problem(412, 'VERSION_CONFLICT', { currentVersion: r.version }));
      apply(r);
      return srv.reply(json(r, 200, { ETag: `"${r.version}"` }));
    };
    return { handle, sent, ctl };
  }
  async function open(handle: Handler, id = 'r-custom') {
    const user = userEvent.setup();
    const app = renderAppAt(`/admin/roles?role=${id}`, handle, ADMIN);
    await waitFor(() => expect(document.querySelector('tr[data-permission]')).toBeTruthy());
    return { user, ...app };
  }
  const off = (r: Role) => {
    r.isActive = false;
    r.version += 1;
    r.availableActions = toggles('INVALID_STATE_TRANSITION', null);
  };

  it.each([
    ['새 역할(복원 항목 없음, 켜진 상태)', toggles(null, 'INVALID_STATE_TRANSITION'), { copy: false, update: false, deactivate: false }, []],
    ['꺼진 역할', toggles('INVALID_STATE_TRANSITION', null), { copy: false, update: false, reactivate: false }, []],
    ['기본 역할(두 전환이 같은 사유)', toggles('SYSTEM_ROLE_PROTECTED', 'SYSTEM_ROLE_PROTECTED', null), { copy: false, update: false, 'restore-defaults': false }, ['ⓘ 기본 역할은 비활성화하거나 다시 켤 수 없습니다.']],
    ['사용 중', toggles('ROLE_IN_USE', 'INVALID_STATE_TRANSITION'), { copy: false, update: false, deactivate: true }, ['ⓘ 비활성화 불가: 구성원 3명에게 배정돼 있어 비활성화할 수 없습니다.']],
    ['복원이 막힌 채 온 경우', toggles(null, 'INVALID_STATE_TRANSITION', 'INVALID_STATE_TRANSITION'), { copy: false, update: false, 'restore-defaults': true, deactivate: false }, ['ⓘ 기본값 복원 불가: 새 역할은 기본값이 없어 되돌릴 수 없습니다.']],
  ])('버튼은 availableActions대로 — %s', async (_n, available, buttons, lines) => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = available;
    await openRole(srv);
    const shown = Object.fromEntries([...panel().querySelectorAll('[data-slot="record-actions"] button')].map((b) => [b.getAttribute('data-action'), b.getAttribute('aria-disabled') === 'true']));
    expect(shown).toEqual(buttons);
    expect(reasons()).toEqual(lines);
  });

  it('비활성화: 구성원 수 확인 → If-Match·멱등 키 → 화면 갱신, 다른 조회 무효화, 초점은 재활성화', async () => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = toggles(null, 'INVALID_STATE_TRANSITION');
    const fake = withActions(srv, off);
    const { user, qc } = await open(fake.handle);
    const keys = [['admin/roles', 'choices'], ['admin/users', 'list'], lookupKeys.members] as const;
    for (const k of keys) qc.setQueryData(k, []);
    await user.click(button('deactivate')!);
    expect((await dialog()).querySelector('[data-slot="assigned-count"]')!.textContent).toBe('배정된 구성원 3명');
    await confirm(user);
    await screen.findByText("'지원 담당' 역할을 비활성화했습니다.");
    expect(fake.sent.map((s) => [s.path, s.headers['if-match']])).toEqual([['/admin/roles/r-custom/actions/deactivate', '"4"']]);
    expect(fake.sent[0]!.headers['idempotency-key']).toBeTruthy();
    expect(button('deactivate')).toBeNull();
    expect(keys.map((k) => qc.getQueryState(k)!.isInvalidated)).toEqual([true, true, true]);
    await waitFor(() => expect(document.activeElement).toBe(button('reactivate')));
    await screen.findByRole('link', { name: /지원 담당 \(3명\) · 비활성/ });
  });

  it('재활성화: 다시 권한을 준다는 것과 구성원 수를 확인받는다', async () => {
    const srv = fakeServer();
    srv.role('r-off').availableActions = toggles('INVALID_STATE_TRANSITION', null);
    const fake = withActions(srv, (r) => {
      r.isActive = true;
      r.version += 1;
      r.availableActions = toggles(null, 'INVALID_STATE_TRANSITION');
    });
    const { user } = await open(fake.handle, 'r-off');
    await user.click(button('reactivate')!);
    expect((await dialog()).textContent).toContain('이 역할이 다시 권한을 줍니다.');
    expect((await dialog()).textContent).toContain('배정된 구성원 0명');
    await confirm(user);
    await screen.findByText("'단기 지원' 역할을 다시 사용합니다.");
    await waitFor(() => expect(document.activeElement).toBe(button('deactivate')));
  });

  it.each([
    ['ROLE_IN_USE', '이 역할을 가진 구성원이 있어 비활성화할 수 없습니다.(가상 서버 문구)', { assignedCount: 7 }],
    ['SYSTEM_ROLE_PROTECTED', '기본 역할은 바꿀 수 없습니다.(가상 서버 문구)', {}],
    ['SELF_CHANGE_FORBIDDEN', '배정받은 역할입니다.(가상 서버 문구)', {}],
    ['INVALID_STATE_TRANSITION', '이미 비활성 상태입니다.(가상 서버 문구)', {}],
  ])('409 %s: 창 안에 서버 문구, 역할을 다시 읽는다', async (code, detail, extra) => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = toggles(null, 'INVALID_STATE_TRANSITION');
    const fake = withActions(srv, off);
    const { user } = await open(fake.handle);
    await user.click(button('deactivate')!);
    fake.ctl.refuse = problem(409, code, { detail, ...extra });
    const reads = () => srv.calls.filter((c) => c.method === 'GET' && c.path === '/admin/roles/r-custom').length;
    const before = reads();
    await confirm(user);
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('[data-slot="form-banner"]')!.textContent).toContain(detail));
    // 사용 중 거부의 인원은 서버 문구가 말한다 — 화면의 건수 줄을 겹쳐 두지 않는다
    expect(screen.getByRole('dialog').querySelector('[data-slot="assigned-count"]') === null).toBe(code === 'ROLE_IN_USE');
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it('409 ROLE_IN_USE에 서버 문구(detail)가 없으면 화면의 건수 한 줄이 거부 응답의 인원을 보인다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = toggles(null, 'INVALID_STATE_TRANSITION');
    const fake = withActions(srv, off);
    const { user } = await open(fake.handle);
    await user.click(button('deactivate')!);
    fake.ctl.refuse = problem(409, 'ROLE_IN_USE', { detail: null, assignedCount: 7 });
    await confirm(user);
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('[data-slot="assigned-count"]')!.textContent).toBe('배정된 구성원 7명'));
  });

  it('412: 최신 내용을 불러온 뒤 새 버전으로. 이중 제출은 한 번만', async () => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = toggles(null, 'INVALID_STATE_TRANSITION');
    const fake = withActions(srv, off);
    const { user } = await open(fake.handle);
    await user.click(button('deactivate')!);
    srv.role('r-custom').version = 9;
    await confirm(user);
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: '최신 내용 불러오기' }));
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('[data-slot="form-banner"]')).toBeNull());
    await user.dblClick(screen.getByRole('dialog').querySelector<HTMLElement>('[data-action="role-action-confirm"]')!);
    await screen.findByText("'지원 담당' 역할을 비활성화했습니다.");
    expect(fake.sent.map((s) => s.headers['if-match'])).toEqual(['"4"', '"9"']);
  });

  it('저장하지 않은 편집이 있으면 먼저 알린다 — 계속하지 않으면 편집이 남는다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = toggles(null, 'INVALID_STATE_TRANSITION');
    const fake = withActions(srv, off);
    const { user } = await open(fake.handle);
    await user.selectOptions(select('lead.update'), '');
    await user.click(button('deactivate')!);
    expect((await dialog()).textContent).toContain('저장하지 않은 권한 변경이 사라집니다.');
    await user.click((await dialog()).querySelector<HTMLElement>('[data-action="guard-cancel"]')!);
    expect(select('lead.update').value).toBe('');
    expect(fake.sent).toHaveLength(0);
    await user.click(button('deactivate')!);
    await user.click((await dialog()).querySelector<HTMLElement>('[data-action="guard-confirm"]')!);
    await confirm(user);
    await screen.findByText("'지원 담당' 역할을 비활성화했습니다.");
    expect(select('lead.update').value).toBe('OWN');
    expect(document.querySelector('[data-slot="change-summary"]')).toBeNull();
  });

  const full1 = (scope: string) => [full(scope)];
  const restorable = (defaults: Record<string, Row['grants']>) => (srv: Server) => {
    const r = srv.role('r-rep');
    r.availableActions = toggles('SYSTEM_ROLE_PROTECTED', 'SYSTEM_ROLE_PROTECTED', null);
    r.permissions = [row('lead.read', ['OWN']), row('task.read'), row('lead.update', ['COMPANY']), row('catalog.read', ['COMPANY'], { allowedScopes: ['COMPANY'] })].map((p) => ({ ...p, defaultGrants: defaults[p.permission] ?? p.grants }));
  };
  const restored = (r: Role) => {
    const changed = r.permissions.some((p) => JSON.stringify(p.grants) !== JSON.stringify(p.defaultGrants));
    r.permissions = r.permissions.map((p) => ({ ...p, grants: p.defaultGrants! }));
    if (changed) r.version += 1;
  };

  it.each([
    ['넓어지고 좁아지고 빠짐', { 'lead.read': full1('COMPANY'), 'task.read': full1('COMPANY'), 'lead.update': full1('OWN'), 'catalog.read': [] }, ['Lead 조회: 범위 변경 (본인 → 기업 전체)', 'Task 조회: 추가 (기업 전체)'], 4],
    ['defaultGrants를 바꾸면 목록이 따라 바뀜', { 'lead.read': full1('COMPANY') }, ['Lead 조회: 범위 변경 (본인 → 기업 전체)'], 1],
    ['좁아지기만 함', { 'lead.update': full1('OWN') }, [], 1],
  ])('복원 확인: %s', async (_n, defaults, widened, total) => {
    const srv = fakeServer();
    restorable(defaults as Record<string, Row['grants']>)(srv);
    const fake = withActions(srv, restored);
    const { user } = await open(fake.handle, 'r-rep');
    await user.click(button('restore-defaults')!);
    const d = await dialog();
    expect([...d.querySelectorAll('[data-slot="widened"] li')].map((e) => e.textContent)).toEqual(widened);
    expect(d.textContent!.includes('다른 담당자의 기록까지 볼 수 있게 됩니다.')).toBe(widened.length > 0);
    expect(d.querySelectorAll('[data-slot="restore-summary"] li')).toHaveLength(total);
    expect(d.textContent).toContain('배정된 구성원 3명');
    await confirm(user);
    await screen.findByText("'영업 담당자' 역할의 권한을 기본값으로 되돌렸습니다.");
    expect(fake.sent[0]!.path).toBe('/admin/roles/r-rep/actions/restore-defaults');
  });

  it('이미 기본값: 그렇다고 알리고, version이 그대로인 200에도 화면이 유지된다', async () => {
    const srv = fakeServer();
    restorable({})(srv);
    const fake = withActions(srv, restored);
    const { user } = await open(fake.handle, 'r-rep');
    await user.click(button('restore-defaults')!);
    expect((await dialog()).textContent).toContain('이미 기본값과 같습니다.');
    expect(screen.getByRole('dialog').querySelector('[data-slot="restore-summary"]')).toBeNull();
    await confirm(user);
    await screen.findByText("'영업 담당자' 역할은 이미 기본값입니다.");
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button('restore-defaults')));
  });

  it('빈 배열은 기본값에 없는 권한 — 복원하면 빠지는 것으로 보인다. 계약 예: 영업기회 조회 [OWN FULL]', async () => {
    const srv = fakeServer();
    srv.role('r-rep').availableActions = toggles('SYSTEM_ROLE_PROTECTED', 'SYSTEM_ROLE_PROTECTED', null);
    srv.role('r-rep').permissions = [row('opportunity.read', ['COMPANY'], { defaultGrants: [full('OWN')] }), row('task.read', ['OWN'], { defaultGrants: [] })];
    const { user } = await openRole(srv, 'r-rep');
    await user.click(button('restore-defaults')!);
    const d = await dialog();
    expect([...d.querySelectorAll('[data-slot="restore-summary"] li')].map((e) => e.textContent)).toEqual(['영업기회 조회: 범위 변경 (기업 전체 → 본인)', 'Task 조회: 제거 (본인)']);
    expect(d.querySelector('[data-slot="widened"]')).toBeNull();
    expect(d.querySelector('[data-slot="restore-unknown"]')).toBeNull();
  });

  it('defaultGrants가 없는데 복원 항목이 오면 일반 안내', async () => {
    const srv = fakeServer();
    srv.role('r-rep').availableActions = toggles('SYSTEM_ROLE_PROTECTED', 'SYSTEM_ROLE_PROTECTED', null);
    srv.role('r-rep').permissions = [row('lead.read', ['OWN'], { defaultGrants: null })];
    const { user } = await openRole(srv, 'r-rep');
    await user.click(button('restore-defaults')!);
    const d = await dialog();
    expect(d.querySelector('[data-slot="restore-unknown"]')!.textContent).toBe('되돌리면 조회 범위가 넓어질 수 있습니다.');
    expect(d.querySelector('[data-slot="widened"]')).toBeNull();
  });
});

describe('권한 없음', () => {
  it('admin.role.manage가 없으면 메뉴·조회 없이 권한 없음', async () => {
    const srv = fakeServer();
    const user = { ...ADMIN, permissions: ADMIN.permissions.filter((p) => p !== PERM.adminRoleManage) };
    renderAppAt('/admin/roles', srv.handle, user);
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '역할·권한' })).toBeNull();
    expect(srv.calls).toEqual([]);
  });

  it('단건이 403이면 목록은 두고 편집표 자리에 권한 없음', async () => {
    const srv = fakeServer();
    const handle: Handler = (req) => (/\/admin\/roles\/r-/.test(req.url) ? srv.reply(problem(403, 'FORBIDDEN')) : srv.handle(req));
    renderAppAt('/admin/roles', handle, ADMIN);
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeTruthy();
    expect(document.querySelectorAll('[data-role-id]')).toHaveLength(4);
    expect(document.querySelector('tr[data-permission]')).toBeNull();
  });

  it('다른 관리자가 내 역할에서 admin.role.manage를 뺀 뒤 저장 → 403 → /auth/me 재조회 → 메뉴에서 빠지고 권한 없음', async () => {
    const srv = fakeServer();
    const me: MeOut = {
      user: { id: 'u-admin', email: 'admin@example.invalid', displayName: '서하린' },
      company: { id: 'c-1', name: '테스트 기업' },
      roles: ['ADMIN'],
      roleRefs: [{ code: 'ADMIN', name: '운영 관리자' }],
      permissions: grantsFor('ADMIN'),
      session: SESSION,
      companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
      stages: [],
      csrfToken: 'csrf-1',
      mustChangePassword: false,
    };
    let removed = false;
    const paths: string[] = [];
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      paths.push(`${method} ${new URL(url, 'http://x').pathname}`);
      if (url.endsWith('/auth/me')) return json(removed ? { ...me, permissions: me.permissions.filter((p) => p.permission !== 'admin.role.manage') } : me);
      if (removed) return problem(403, 'FORBIDDEN');
      const res = await srv.handle({ method, url, headers: {}, body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response(res.body, { status: res.status, headers: res.headers });
    }) as typeof fetch);
    const user = userEvent.setup();
    const router = createMemoryRouter(buildRoutes([], []), { initialEntries: ['/admin/roles?role=r-custom'] });
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(document.querySelector('tr[data-permission]')).toBeTruthy());
    await user.selectOptions(select('lead.update'), '');
    removed = true;
    await user.click(saveButton());
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('link', { name: '역할·권한' })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(paths.filter((p) => p.endsWith('/auth/me'))).toHaveLength(2);
    expect(paths.filter((p) => p.startsWith('PUT'))).toHaveLength(1);
  });
});

describe('저장 뒤 담당자 경고 (P7 §6, C-8 — 막지 않고 경고만)', () => {
  const who = (displayName: string, openLeads: number, openOpportunities: number) => ({ userId: `u-${displayName}`, displayName, openLeads, openOpportunities });
  const GUIDE = '영업 관리자에게 알려 Lead·영업기회 화면에서 다른 담당자에게 넘기게 해 주세요.';
  const warning = () => document.querySelector<HTMLElement>('[data-slot="ownership-warnings"]');
  const answer = (srv: Server, list: ReturnType<typeof who>[], total = list.length) => {
    const r = srv.role('r-custom');
    srv.mode.next = () => srv.reply(json({ ...r, version: r.version + 1, ownershipWarnings: list, ownershipWarningsTotal: total }, 200, { ETag: `"${r.version + 1}"` }));
  };
  async function save(list: ReturnType<typeof who>[], total?: number) {
    const srv = fakeServer();
    const { user } = await openRole(srv);
    await user.selectOptions(select('lead.read'), '');
    answer(srv, list, total);
    await user.click(saveButton());
    await screen.findByText("'지원 담당' 역할의 권한을 저장했습니다.");
    return { srv, user };
  }

  it('한 명: 설계의 문장 그대로, 닫으면 사라진다', async () => {
    const { user } = await save([who('김담당', 3, 5)]);
    expect(warning()!.getAttribute('role')).toBe('alert');
    expect(warning()!.textContent).toContain(`저장했습니다. 김담당 님이 담당한 Lead 3건, 영업기회 5건을 본인이 볼 수 없습니다. ${GUIDE}`);
    await user.click(within(warning()!).getByRole('button', { name: '닫기' }));
    expect(warning()).toBeNull();
  });

  it('0건인 종류는 적지 않고, 여러 명은 목록과 나머지 인원 — 거래명은 없다', async () => {
    await save([who('김담당', 2, 0), who('이담당', 0, 1)], 53);
    const items = [...warning()!.querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toEqual(['김담당 님: Lead 2건', '이담당 님: 영업기회 1건', '외 51명']);
    expect(warning()!.textContent).toContain('저장했습니다. 다음 담당자는 담당한 거래를 본인이 볼 수 없습니다.');
    expect(warning()!.textContent).toContain(GUIDE);
  });

  it('경고가 없으면 아무것도 없다', async () => {
    await save([]);
    expect(warning()).toBeNull();
  });

  it('다른 역할로 옮기면 사라진다', async () => {
    const { user } = await save([who('김담당', 1, 0)]);
    await user.click(document.querySelector<HTMLElement>('[data-role-id="r-rep"]')!);
    await waitFor(() => expect(warning()).toBeNull());
  });

  it('기본값 복원 응답의 경고도 보인다', async () => {
    const srv = fakeServer();
    srv.role('r-custom').availableActions = [...actions(), { action: 'restore-defaults', enabled: true, reasonCode: null }];
    const { user } = await openRole(srv);
    await user.click(document.querySelector<HTMLElement>('[data-action="restore-defaults"]')!);
    const d = await screen.findByRole('dialog');
    answer(srv, [who('김담당', 0, 4)]);
    await user.click(within(d).getByRole('button', { name: '기본값 복원' }));
    await waitFor(() => expect(warning()?.textContent).toContain('김담당 님이 담당한 영업기회 4건을 본인이 볼 수 없습니다.'));
  });

  it('바뀐 것이 없는 기본값 복원(version 그대로)에도 서버가 준 경고가 보인다', async () => {
    const srv = fakeServer();
    const r = srv.role('r-custom');
    r.availableActions = [...actions(), { action: 'restore-defaults', enabled: true, reasonCode: null }];
    const { user } = await openRole(srv);
    await user.click(document.querySelector<HTMLElement>('[data-action="restore-defaults"]')!);
    const d = await screen.findByRole('dialog');
    srv.mode.next = () => srv.reply(json({ ...r, ownershipWarnings: [who('김담당', 2, 0)], ownershipWarningsTotal: 1 }, 200, { ETag: `"${r.version}"` }));
    await user.click(within(d).getByRole('button', { name: '기본값 복원' }));
    await waitFor(() => expect(warning()?.textContent).toContain('김담당 님이 담당한 Lead 2건을 본인이 볼 수 없습니다.'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

// ------------------------------------------------------------------ 입력 미저장 안내(screen-spec §10, P7-QA-15)
// 관리 권한은 조회 범위가 없어 범위 축소는 해당 없다
describe('입력이 열린 채 대상·권한이 없어져도 입력이 남거나 안내가 보인다(늦은 응답)', () => {
  const surfaces: (Surface & { triggers: Trigger[] })[] = [
    { name: '역할 이름 변경', path: '/admin/roles?role=r-custom', open: ['이름 변경'], read: 'admin.role.manage', target: /\/admin\/roles\/r-custom$/, triggers: ['404' as const, '403' as const] },
    { name: '역할 복사', path: '/admin/roles?role=r-custom', open: ['이 역할 복사'], read: 'admin.role.manage', target: /\/admin\/roles\/r-custom$/, triggers: ['404' as const, '403' as const] },
    { name: '역할 권한 편집(화면 안)', path: '/admin/roles?role=r-custom', open: [], read: 'admin.role.manage', target: /\/admin\/roles\/r-custom$/, triggers: ['404' as const, '403' as const] },
  ].map((s) => ({ server: () => fetchOf(fakeServer().handle), role: 'ADMIN' as const, ...s }));
  it.each(surfaces.flatMap((s) => s.triggers.map((t) => [s.name, t, s] as const)))('%s — %s', async (name, trigger, s) => {
    const { kept, notice } = await run(s, trigger);
    process.stdout.write(`MATRIX\t${name}\t${trigger}\t${kept ? '입력 남음' : notice ? '안내' : '말없이 사라짐'}\n`);
    expect(kept || notice, '입력이 사라졌는데 안내가 없다').toBe(true);
    expect(kept && notice, '입력이 남았는데 저장되지 않았다고 알린다').toBe(false);
  });
  describeSaveRefused(surfaces.filter((s) => s.name !== '역할 복사'));
  describeSaveRefusedReshaped(surfaces.filter((s) => s.name !== '역할 복사'));
  describeLostSurvivesRecheck(surfaces.filter((s) => s.name !== '역할 복사'));
});

describe('저장이 404·403이면 창 안에 보이고 입력이 남는다(창이 내려가지 않는 경우)', () => {
  const copy: Surface = { name: '역할 복사', path: '/admin/roles?role=r-custom', open: ['이 역할 복사'], read: 'admin.role.manage', target: /\/admin\/roles\/r-custom$/, role: 'ADMIN', server: () => fetchOf(fakeServer().handle) };
  it.each([404, 403] as const)('역할 복사 — %i', async (status) => {
    const { kept, alert } = await run(copy, null, { saveStatus: status });
    expect(kept).toBe(true);
    expect(alert).not.toBe('');
  });
});

describe('남이 먼저 저장한 뒤(forms/basis.ts)', () => {
  describeHeldTarget(
    [
      { name: '역할 이름 변경', path: '/admin/roles?role=r-custom', open: ['이름 변경'], read: 'admin.role.manage', target: /roles/ },
      { name: '역할 권한 편집(화면 안)', path: '/admin/roles?role=r-custom', open: [], read: 'admin.role.manage', target: /roles/ },
    ].map((s) => ({ server: () => fetchOf(fakeServer().handle), role: 'ADMIN' as const, ...s })),
  );
});

describe('남이 먼저 저장한 뒤 — 입력 없는 확인 창', () => {
  describeHeldTarget([{ name: '역할 비활성', path: '/admin/roles?role=r-custom', open: ['[data-action="deactivate"]'], read: 'admin.role.manage', target: /roles/, server: () => { const srv = fakeServer(); srv.role('r-custom').availableActions = [{ action: 'deactivate', enabled: true, reasonCode: null }]; return fetchOf(srv.handle); }, role: 'ADMIN' as const, noInput: true }]);
});

describe('412 뒤 불러오고 저장 — 고치지 않은 칸', () => {
  const base = { path: '/admin/roles?role=r-custom', read: 'admin.role.manage', target: /roles/, server: () => fetchOf(fakeServer().handle), role: 'ADMIN' as const };
  describeReloadUntouched([
    {
      ...base, name: '역할 이름', open: ['이름 변경'], mine: [['[name="name"]', '내 이름']],
      others: (o) => void (o.id === 'r-custom' && (o.name = '남의 이름')),
      check: (b) => expect(b.name).toBe('내 이름'),
      field: { at: '[name="name"]', latest: '남의 이름', sent: (b) => b.name },
    },
    {
      ...base, name: '역할 권한 편집표', open: [], mine: [['tr[data-permission="lead.read"] select', 'COMPANY']],
      others: (o) => void (o.permission === 'opportunity.read' && 'grants' in o && (o.grants = [{ scope: 'COMPANY', accessLevel: 'FULL' }])),
      check: (b) => expect(b.permissions).toEqual(expect.arrayContaining([{ permission: 'lead.read', scope: 'COMPANY' }, { permission: 'opportunity.read', scope: 'COMPANY' }])),
      field: { at: 'tr[data-permission="opportunity.read"] select', latest: 'COMPANY', sent: (b) => (b.permissions as Body[]).find((p) => p.permission === 'opportunity.read')?.scope },
    },
  ]);
});
