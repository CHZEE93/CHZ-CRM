// @vitest-environment jsdom
/**
 * P6 FE-B1 파이프라인 단계 관리 화면. 가짜 서버(fetch 대역)는 이 파일 안(계약 v1.0.27 기준), 값은 모두 가상 — **실서버 대조는 live 단계**.
 * 가짜 서버의 `availableActions` 판정은 시험용이다(화면은 받은 목록만 그린다 — `override`로 임의 값을 주는 시험 참고).
 */
import { describeLostSurvivesRecheck, describeSaveRefused, describeSaveRefusedReshaped, run, type Surface, type Trigger } from './helpers/lostInput';
import { describeHeldTarget } from './helpers/heldTarget';
import { describeReloadUntouched } from './helpers/reloadUntouched';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/api/query';
import { buildRoutes } from '../src/app/routes';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { PERM, type CurrentUser } from '../src/auth/user';
import { UserProvider } from '../src/auth/UserContext';
import { stageKeys } from '../src/opportunity/api';
import { json, problem } from './helpers/fakeFetch';

const ADMIN: CurrentUser = FAKE_USERS.ADMIN;

interface S {
  id: string;
  stageKey: string;
  label: string;
  category: 'OPEN' | 'WON' | 'LOST';
  sortOrder: number;
  allowsQuoteSend: boolean;
  isActive: boolean;
  openOpportunityCount: number;
}
type Action = { action: string; enabled: boolean; reasonCode: string | null };
const stage = (id: string, stageKey: string, label: string, sortOrder: number, over: Partial<S> = {}): S => ({ id, stageKey, label, category: 'OPEN', sortOrder, allowsQuoteSend: false, isActive: true, openOpportunityCount: 0, ...over });

interface Call {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

function fakeServer() {
  const calls: Call[] = [];
  let version = 7;
  let stages: S[] = [
    stage('s1', 'QUALIFICATION', '자격 확인', 10, { openOpportunityCount: 3 }),
    stage('s2', 'PROPOSAL', '제안', 20, { allowsQuoteSend: true }),
    stage('s3', 'NEGOTIATION', '협상', 30, { allowsQuoteSend: true }),
    stage('s4', 'CUSTOM_1', '현장 실사', 40),
    stage('s5', 'CUSTOM_2', '옛 단계', 50, { isActive: false }),
    stage('w', 'WON', '성공', 60, { category: 'WON' }),
    stage('l', 'LOST', '실패', 70, { category: 'LOST' }),
  ];
  const mode = {
    override: null as null | Record<string, Action[]>,
    /** 다음 변경 요청 하나에 돌려줄 응답 */
    next: null as null | (() => Response),
    lost: false,
    gate: null as null | Promise<void>,
    bumpBeforeNext: false,
  };
  const actionsOf = (s: S): Action[] => {
    const override = mode.override?.[s.id];
    if (override) return override;
    const open = stages.filter((x) => x.category === 'OPEN' && x.isActive);
    const off =
      s.category !== 'OPEN' ? 'STAGE_PROTECTED' : !s.isActive ? 'INVALID_STATE_TRANSITION' : open.length === 1 ? 'OPEN_STAGE_REQUIRED' : s.allowsQuoteSend && open.filter((x) => x.allowsQuoteSend).length === 1 ? 'QUOTE_SEND_STAGE_REQUIRED' : s.openOpportunityCount > 0 ? 'STAGE_IN_USE' : null;
    const on = s.category !== 'OPEN' ? 'STAGE_PROTECTED' : s.isActive ? 'INVALID_STATE_TRANSITION' : null;
    return [
      { action: 'update', enabled: true, reasonCode: null },
      { action: 'deactivate', enabled: !off, reasonCode: off },
      { action: 'reactivate', enabled: !on, reasonCode: on },
    ];
  };
  const body = () => ({ id: 'pl-1', name: '기본 파이프라인', version, stages: [...stages].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => ({ ...s, availableActions: actionsOf(s) })) });
  const ok = (status = 200) => json(body(), status, { ETag: `"${version}"` });

  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const b = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const path = url.pathname.replace('/api/v1', '');
    calls.push({ method, path, headers, body: b });
    if (!path.startsWith('/admin/pipeline')) return problem(404, 'NOT_FOUND');
    if (method === 'GET') return ok();
    if (mode.gate) await mode.gate;
    if (mode.lost) {
      mode.lost = false;
      throw new TypeError('network');
    }
    if (mode.bumpBeforeNext) {
      mode.bumpBeforeNext = false;
      version += 1;
    }
    if (headers.get('If-Match') !== `"${version}"`) return problem(412, 'VERSION_CONFLICT', { currentVersion: version, nextAction: 'RELOAD' });
    if (mode.next) {
      const r = mode.next;
      mode.next = null;
      return r();
    }
    version += 1;
    if (path === '/admin/pipeline/stages') {
      stages.push(stage('s9', 'CUSTOM_3', String(b!.label), 55, { allowsQuoteSend: !!b!.allowsQuoteSend }));
      return ok(201);
    }
    if (path === '/admin/pipeline/stages/order') {
      const ids = b!.stageIds as string[];
      stages = stages.map((s) => (ids.includes(s.id) ? { ...s, sortOrder: (ids.indexOf(s.id) + 1) * 10 } : { ...s, sortOrder: s.category === 'WON' ? 900 : 910 }));
      return ok();
    }
    const m = /^\/admin\/pipeline\/stages\/([^/]+)(?:\/actions\/(deactivate|reactivate))?$/.exec(path)!;
    const s = stages.find((x) => x.id === m[1])!;
    if (m[2]) s.isActive = m[2] === 'reactivate';
    else Object.assign(s, b);
    return ok();
  }) as typeof fetch;
  return {
    calls,
    mode,
    fetch: fetchFake,
    get version() {
      return version;
    },
    find: (id: string) => stages.find((s) => s.id === id)!,
  };
}

let server: ReturnType<typeof fakeServer>;

function renderPage(user: CurrentUser = ADMIN) {
  vi.stubGlobal('fetch', server.fetch);
  const router = createMemoryRouter(buildRoutes([], [], { auth: false }), { initialEntries: ['/admin/pipeline'] });
  const qc = createQueryClient();
  const utils = render(
    <QueryClientProvider client={qc}>
      <UserProvider initialUser={user}>
        <RouterProvider router={router} />
      </UserProvider>
    </QueryClientProvider>,
  );
  return { router, qc, ...utils };
}

const writes = () => server.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/admin/pipeline'));
const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-row-id="${id}"]`)!;
const loaded = () => waitFor(() => expect(row('s1')).toBeTruthy());
const openOrder = () => [...document.querySelectorAll<HTMLElement>('[data-state-region="pipeline-stages"] tbody tr')].map((r) => r.dataset.rowId);
const button = (id: string, action: string) => row(id).querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
const reasons = (id: string) => [...row(id).querySelectorAll('[data-slot="blocked-reason"]')].map((e) => e.textContent);
const toast = () => document.querySelector('.p-toast')?.textContent ?? '';
const dialog = () => screen.getByRole('dialog');
const moveMenu = async (user: ReturnType<typeof userEvent.setup>, label: string, item: string) => {
  screen.getByRole('button', { name: `${label} 순서 바꾸기` }).focus();
  await user.keyboard('{Enter}');
  const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
  const at = items.findIndex((x) => x.textContent === item);
  if (items[at] !== document.activeElement) await user.keyboard('{ArrowDown}');
  await user.keyboard('{Enter}');
};

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  server = fakeServer();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('목록', () => {
  it('순서·표시명·발송·사용 여부·열린 영업기회 건수, 성공·실패는 따로', async () => {
    renderPage();
    await loaded();
    expect(openOrder()).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(row('s1').querySelector('[data-slot="open-count"]')!.textContent).toBe('3건');
    expect(row('s2').textContent).toContain('견적 발송 가능');
    expect(row('s1').textContent).toContain('견적 발송 불가');
    expect(row('s5').textContent).toContain('비활성');
    expect(within(document.querySelector<HTMLElement>('[data-state-region="pipeline-closed"]')!).getByText('성공')).toBeTruthy();
    expect(button('s2', 'deactivate')).toBeTruthy();
    expect(button('s2', 'reactivate')).toBeNull(); // 이미 사용 중인 전환은 그리지 않는다
    expect(button('s5', 'reactivate')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '성공 순서 바꾸기' })).toBeNull();
  });

  it('불가 사유는 누르기 전에 보인다 — 사용 중(건수 + 옮겨 달라는 안내)·보호 단계. 누르면 아무 일도 없다', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    expect(button('s1', 'deactivate')!.getAttribute('aria-disabled')).toBe('true');
    expect(reasons('s1')[0]).toContain('진행 중인 영업기회가 3건');
    expect(reasons('s1')[0]).toContain('영업 관리자에게 옮겨 달라고 요청하세요.');
    expect(within(row('s1')).queryByRole('link')).toBeNull(); // 영업기회 조회 권한이 없다
    expect(reasons('w')[0]).toContain('성공·실패 단계는 표시명만 바꿀 수 있습니다.');
    await user.click(button('s1', 'deactivate')!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('영업기회 조회 권한이 있으면 그 단계의 목록 링크', async () => {
    renderPage({ ...ADMIN, permissions: [...ADMIN.permissions, PERM.opportunityRead] });
    await loaded();
    expect(within(row('s1')).getByRole('link', { name: '영업기회 목록 보기' }).getAttribute('href')).toBe('/opportunities?stage=s1');
  });

  it('버튼은 서버의 availableActions만 따른다(보호 단계에 행위를 주면 보이고, 안 주면 안 보인다)', async () => {
    server.mode.override = {
      w: [{ action: 'deactivate', enabled: true, reasonCode: null }],
      s2: [],
    };
    renderPage();
    await loaded();
    expect(button('w', 'deactivate')!.getAttribute('aria-disabled')).toBeNull();
    expect(button('w', 'update')).toBeNull();
    expect(button('s2', 'update')).toBeNull();
    expect(button('s2', 'deactivate')).toBeNull();
  });

  it('비활성화·재활성화가 둘 다 비활성이고 사유가 같으면 버튼 없이 사유를 한 번만(단계 종류와 무관)', async () => {
    server.mode.override = {
      s2: [
        { action: 'update', enabled: true, reasonCode: null },
        { action: 'deactivate', enabled: false, reasonCode: 'STAGE_PROTECTED' },
        { action: 'reactivate', enabled: false, reasonCode: 'STAGE_PROTECTED' },
      ],
    };
    renderPage();
    await loaded();
    for (const id of ['s2', 'w']) {
      expect(button(id, 'update')).toBeTruthy();
      expect(button(id, 'deactivate')).toBeNull();
      expect(button(id, 'reactivate')).toBeNull();
      expect(reasons(id)).toHaveLength(1);
      expect(reasons(id)[0]).toContain('성공·실패 단계는 표시명만 바꿀 수 있습니다.');
      expect(reasons(id)[0]).not.toContain('불가:');
    }
  });

  it('한쪽만 비활성이면 버튼 둘과 그쪽 사유를 보인다', async () => {
    server.mode.override = {
      w: [
        { action: 'deactivate', enabled: false, reasonCode: 'STAGE_PROTECTED' },
        { action: 'reactivate', enabled: true, reasonCode: null },
      ],
    };
    renderPage();
    await loaded();
    expect(button('w', 'deactivate')!.getAttribute('aria-disabled')).toBe('true');
    expect(button('w', 'reactivate')!.getAttribute('aria-disabled')).toBeNull();
    expect(reasons('w')).toHaveLength(1);
    expect(reasons('w')[0]).toContain('비활성화 불가:');
  });

  it('둘 다 비활성이어도 사유가 다르면 버튼과 사유를 각각 보인다', async () => {
    server.mode.override = {
      w: [
        { action: 'deactivate', enabled: false, reasonCode: 'STAGE_PROTECTED' },
        { action: 'reactivate', enabled: false, reasonCode: 'OPEN_STAGE_REQUIRED' },
      ],
    };
    renderPage();
    await loaded();
    expect(button('w', 'deactivate')!.getAttribute('aria-disabled')).toBe('true');
    expect(button('w', 'reactivate')!.getAttribute('aria-disabled')).toBe('true');
    expect(reasons('w')).toHaveLength(2);
  });

  it('권한이 없으면 권한 없음 화면(요청 없음)', async () => {
    renderPage({ ...ADMIN, permissions: ADMIN.permissions.filter((p) => p !== PERM.adminPipelineManage) });
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeTruthy();
    expect(server.calls).toHaveLength(0);
  });

  it('불러오기 실패는 오류 상태 + 다시 시도', async () => {
    const real = server.fetch;
    let fail = true;
    server.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => (fail ? problem(404, 'NOT_FOUND') : real(i, init))) as typeof fetch;
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('파이프라인 단계를 불러오지 못했습니다.');
    fail = false;
    await user.click(screen.getByRole('button', { name: /다시 시도/ }));
    await loaded();
  });
});

describe('추가·수정', () => {
  it('추가: If-Match = pipeline.version + 멱등 키, 응답으로 화면 갱신, 단계 조회 캐시를 버린다', async () => {
    const user = userEvent.setup();
    const { qc } = renderPage();
    await loaded();
    qc.setQueryData(stageKeys.all, ['옛 단계 목록']);
    qc.setQueryData(['opportunities', 'detail', 'x'], 1);
    qc.setQueryData(['reports', 'pipeline-summary', null], 1);
    await user.click(screen.getByRole('button', { name: /단계 추가/ }));
    await user.type(within(dialog()).getByLabelText(/표시명/), '계약 검토');
    await user.click(within(dialog()).getByRole('checkbox', { name: /견적 발송 가능/ }));
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(row('s9')).toBeTruthy());
    expect(writes()[0]!.body).toEqual({ label: '계약 검토', allowsQuoteSend: true });
    expect(writes()[0]!.headers.get('If-Match')).toBe('"7"');
    expect(writes()[0]!.headers.get('Idempotency-Key')).toBeTruthy();
    expect(toast()).toBe("'계약 검토' 단계를 추가했습니다.");
    expect(qc.getQueryData(stageKeys.all)).toBeUndefined();
    expect(qc.getQueryState(['opportunities', 'detail', 'x'])!.isInvalidated).toBe(true);
    expect(qc.getQueryState(['reports', 'pipeline-summary', null])!.isInvalidated).toBe(true);
  });

  it('응답을 잃으면 같은 입력은 같은 멱등 키로 다시 보낸다', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(screen.getByRole('button', { name: /단계 추가/ }));
    await user.type(within(dialog()).getByLabelText(/표시명/), '계약 검토');
    server.mode.lost = true;
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    await within(dialog()).findByRole('alert');
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(row('s9')).toBeTruthy());
    expect(writes()).toHaveLength(2);
    expect(writes()[1]!.headers.get('Idempotency-Key')).toBe(writes()[0]!.headers.get('Idempotency-Key'));
  });

  it('422 label은 칸 아래, 입력 유지', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(screen.getByRole('button', { name: /단계 추가/ }));
    await user.type(within(dialog()).getByLabelText(/표시명/), '제안');
    server.mode.next = () => problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'label', code: 'INVALID_VALUE', message: '같은 이름의 사용 중인 단계가 있습니다.' }] });
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    expect(await within(dialog()).findByText('같은 이름의 사용 중인 단계가 있습니다.')).toBeTruthy();
    expect((within(dialog()).getByLabelText(/표시명/) as HTMLInputElement).value).toBe('제안');
  });

  const fill = (value: string) => fireEvent.change(within(dialog()).getByLabelText(/표시명/), { target: { value } });
  const save = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: '저장' });
  const openCreate = async (user: ReturnType<typeof userEvent.setup>) => {
    renderPage();
    await loaded();
    await user.click(screen.getByRole('button', { name: /단계 추가/ }));
  };

  it.each([
    ['100자', '가'.repeat(100)],
    ['앞뒤 공백을 빼면 100자', `  ${'가'.repeat(100)}  `],
    ['UTF-16 두 단위 글자 100자', '𠮷'.repeat(100)],
  ])('표시명 %s: 자른 값을 보낸다', async (_, value) => {
    const user = userEvent.setup();
    await openCreate(user);
    expect((within(dialog()).getByLabelText(/표시명/) as HTMLInputElement).maxLength).toBe(-1);
    fill(value);
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((writes()[0]!.body as { label: string }).label).toBe(value.trim());
    expect(document.querySelector('[data-row-id="s9"] b')!.textContent).toBe(value.trim());
  });

  it('표시명 101자는 칸 아래 안내, 보내지 않는다', async () => {
    const user = userEvent.setup();
    await openCreate(user);
    fill(` ${'가'.repeat(101)} `);
    await user.click(save());
    expect(await within(dialog()).findByText('100자까지 입력할 수 있습니다.')).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  it('공백만이면 필수 안내, 보내지 않는다(Enter 포함)', async () => {
    const user = userEvent.setup();
    await openCreate(user);
    fill('   ');
    expect(save().disabled).toBe(true);
    expect(dialog().querySelector('[data-slot="submit-reason"]')!.textContent).toContain('표시명');
    await user.type(within(dialog()).getByLabelText(/표시명/), '{Enter}');
    expect(writes()).toHaveLength(0);
  });

  it.each([
    ['REQUIRED', '필수 항목입니다.'],
    ['TOO_LONG', '100자까지 입력할 수 있습니다.'],
    ['INVALID_VALUE', '같은 이름의 사용 중인 단계가 있습니다.'],
  ])('서버의 422 label %s는 표시명 칸 아래', async (code, message) => {
    const user = userEvent.setup();
    await openCreate(user);
    fill('계약 검토');
    server.mode.next = () => problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'label', code, message }] });
    await user.click(save());
    const input = within(dialog()).getByLabelText(/표시명/) as HTMLInputElement;
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    const described = input.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent).join(' ');
    expect(described).toContain(message);
    expect(input.value).toBe('계약 검토');
  });

  it('수정: 앞뒤 공백만 더한 것은 바뀐 것이 아니다', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s2', 'update')!);
    fill(`  ${server.find('s2').label}  `);
    expect(save().disabled).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it('수정: 바꾼 필드만 PATCH, 412면 입력을 둔 채 최신 버전을 불러와 다시 저장', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s2', 'update')!);
    const label = () => within(dialog()).getByLabelText(/표시명/) as HTMLInputElement;
    await user.clear(label());
    await user.type(label(), '제안서');
    server.mode.bumpBeforeNext = true;
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    await user.click(await within(dialog()).findByRole('button', { name: '최신 내용 불러오기' }));
    expect(label().value).toBe('제안서');
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes().map((c) => [c.method, c.body, c.headers.get('If-Match')])).toEqual([
      ['PATCH', { label: '제안서' }, '"7"'],
      ['PATCH', { label: '제안서' }, '"8"'],
    ]);
    expect(row('s2').textContent).toContain('제안서');
    expect(document.activeElement).toBe(button('s2', 'update'));
  });

  it('보호 단계(서버 사유 STAGE_PROTECTED)는 발송 칸이 잠기고 표시명만 보낸다', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('w', 'update')!);
    expect((within(dialog()).getByRole('checkbox', { name: /견적 발송 가능/ }) as HTMLInputElement).disabled).toBe(true);
    const label = within(dialog()).getByLabelText(/표시명/);
    await user.clear(label);
    await user.type(label, '수주');
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ label: '수주' });
  });

  it.each([
    ['QUOTE_SEND_STAGE_REQUIRED', '견적을 보낼 수 있는 사용 중인 진행 단계가 하나 이상 있어야 합니다.'],
    ['STAGE_PROTECTED', '성공·실패 단계는 표시명만 바꿀 수 있습니다.'],
  ])('수정의 409 %s는 창 안 안내, 입력 유지', async (code, text) => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s2', 'update')!);
    await user.click(within(dialog()).getByRole('checkbox', { name: /견적 발송 가능/ }));
    server.mode.next = () => problem(409, code, { nextAction: null });
    const box = within(dialog()).getByRole<HTMLInputElement>('checkbox', { name: /견적 발송 가능/ });
    const checked = box.checked;
    await user.click(within(dialog()).getByRole('button', { name: '저장' }));
    expect(await within(dialog()).findByText(text)).toBeTruthy();
    expect(box.checked).toBe(checked);
  });
});

describe('순서', () => {
  it('키보드(⋯ 메뉴): 진행 단계 전체(비활성 포함)를 즉시 PUT, 초점은 같은 단계의 ⋯', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await moveMenu(user, '제안', '위로 이동');
    await waitFor(() => expect(toast()).toBe("'제안' 단계의 순서를 바꿨습니다."));
    expect(writes()[0]).toMatchObject({ method: 'PUT', path: '/admin/pipeline/stages/order', body: { stageIds: ['s2', 's1', 's3', 's4', 's5'] } });
    expect(writes()[0]!.headers.get('If-Match')).toBe('"7"');
    expect(openOrder()).toEqual(['s2', 's1', 's3', 's4', 's5']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '제안 순서 바꾸기' }));
    await moveMenu(user, '제안', '아래로 이동');
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]!.headers.get('If-Match')).toBe('"8"');
  });

  it('끌어 놓기', async () => {
    renderPage();
    await loaded();
    const dataTransfer = { setData() {}, effectAllowed: '' };
    fireEvent.dragStart(row('s3'), { dataTransfer });
    fireEvent.dragOver(row('s1'), { dataTransfer });
    fireEvent.drop(row('s1'), { dataTransfer });
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ stageIds: ['s3', 's1', 's2', 's4', 's5'] });
  });

  it('저장 중에는 낙관적 순서를 보이고 두 번째 이동은 보내지 않는다', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    let release!: () => void;
    server.mode.gate = new Promise<void>((r) => (release = r));
    await moveMenu(user, '제안', '위로 이동');
    expect(openOrder()).toEqual(['s2', 's1', 's3', 's4', 's5']);
    await user.click(screen.getByRole('button', { name: '협상 순서 바꾸기' }));
    expect((within(screen.getByRole('menu')).getByRole('menuitem', { name: '위로 이동' }) as HTMLButtonElement).disabled).toBe(true);
    await user.keyboard('{Escape}');
    release();
    await waitFor(() => expect(toast()).toContain('순서를 바꿨습니다.'));
    expect(writes()).toHaveLength(1);
  });

  it('412: 원래 순서로 돌리고 안내, 최신 내용을 불러온 뒤 다시 옮긴다(자동 재전송 없음)', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    server.mode.bumpBeforeNext = true;
    await moveMenu(user, '제안', '위로 이동');
    expect(await screen.findByText('다른 사용자가 먼저 수정했습니다.')).toBeTruthy();
    expect(openOrder()).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(writes()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '최신 내용 불러오기' }));
    await waitFor(() => expect(screen.queryByText('다른 사용자가 먼저 수정했습니다.')).toBeNull());
    await moveMenu(user, '제안', '위로 이동');
    await waitFor(() => expect(openOrder()).toEqual(['s2', 's1', 's3', 's4', 's5']));
    expect(writes()[1]!.headers.get('If-Match')).toBe('"8"');
  });

  // 불러오는 동안 옮기면 옛 version이라 412가 나고, 불러오기가 끝나며 그 안내를 지워 옮긴 순서가 말없이 돌아간다(M1 잠금)
  it.each(['읽음', '실패'])('412 뒤 불러오는 동안(결과: %s)은 ⋯ 이동도 끌어 놓기도 보내지 않는다', async (outcome) => {
    const inner = server.fetch;
    let gate: Promise<void> | null = null;
    let broken = false;
    server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        if (gate) await gate;
        if (broken) return problem(500, 'INTERNAL_ERROR');
      }
      return inner(input, init);
    }) as typeof fetch;
    const user = userEvent.setup();
    renderPage();
    await loaded();
    server.mode.bumpBeforeNext = true;
    await moveMenu(user, '제안', '위로 이동');
    await screen.findByText('다른 사용자가 먼저 수정했습니다.');
    let release = () => {};
    gate = new Promise<void>((r) => (release = r));
    broken = outcome === '실패';
    await user.click(screen.getByRole('button', { name: '최신 내용 불러오기' }));

    await user.click(screen.getByRole('button', { name: '협상 순서 바꾸기' }));
    const item = within(screen.getByRole('menu')).getByRole('menuitem', { name: '위로 이동' }) as HTMLButtonElement;
    expect(item.disabled, '메뉴 항목').toBe(true);
    await user.keyboard('{Escape}');
    const dataTransfer = { setData() {}, effectAllowed: '' };
    fireEvent.dragStart(row('s3'), { dataTransfer });
    fireEvent.dragOver(row('s1'), { dataTransfer });
    fireEvent.drop(row('s1'), { dataTransfer });
    expect(writes(), '불러오는 동안 보낸 이동').toHaveLength(1);

    gate = null;
    await act(async () => release());
    if (outcome === '읽음') await waitFor(() => expect(screen.queryByText('다른 사용자가 먼저 수정했습니다.')).toBeNull());
    else await waitFor(() => expect(screen.getByRole('alert').getAttribute('data-error-code')).toBe('INTERNAL_ERROR'));
    broken = false;
    // 끝나면 다시 옮길 수 있다. 읽었으면 새 version, 못 읽었으면 옛 version(412)
    await moveMenu(user, '제안', '위로 이동');
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]!.headers.get('If-Match')).toBe(outcome === '읽음' ? '"8"' : '"7"');
    if (outcome === '읽음') await waitFor(() => expect(openOrder()).toEqual(['s2', 's1', 's3', 's4', 's5']));
    else await screen.findByText('다른 사용자가 먼저 수정했습니다.');
  });

  it('422 stageIds는 배너', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    server.mode.next = () => problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'stageIds', code: 'INVALID_VALUE', message: '진행 단계 전체를 보내 주세요.' }] });
    await moveMenu(user, '제안', '위로 이동');
    const banner = await screen.findByRole('alert');
    expect(banner.getAttribute('data-error-code')).toBe('VALIDATION_ERROR');
    expect(within(banner).getByRole('button', { name: '최신 내용 불러오기' })).toBeTruthy();
    expect(openOrder()).toEqual(['s1', 's2', 's3', 's4', 's5']);
  });
});

describe('비활성화·재활성화', () => {
  it('비활성화: 확인 창 → If-Match + 키, 초점은 재활성화 버튼. 재활성화도 같다', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s4', 'deactivate')!);
    await user.click(within(dialog()).getByRole('button', { name: '비활성화' }));
    await waitFor(() => expect(button('s4', 'reactivate')).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(button('s4', 'reactivate')));
    expect(toast()).toBe("'현장 실사' 단계를 비활성화했습니다.");
    await user.click(button('s4', 'reactivate')!);
    await user.click(within(dialog()).getByRole('button', { name: '재활성화' }));
    await waitFor(() => expect(button('s4', 'deactivate')).toBeTruthy());
    expect(writes().map((c) => [c.path, c.headers.get('If-Match'), !!c.headers.get('Idempotency-Key')])).toEqual([
      ['/admin/pipeline/stages/s4/actions/deactivate', '"7"', true],
      ['/admin/pipeline/stages/s4/actions/reactivate', '"8"', true],
    ]);
  });

  it.each([
    ['STAGE_PROTECTED', '성공·실패 단계는 표시명만 바꿀 수 있습니다.'],
    ['OPEN_STAGE_REQUIRED', '사용 중인 진행 단계가 하나 이상 있어야 합니다.'],
    ['QUOTE_SEND_STAGE_REQUIRED', '견적을 보낼 수 있는 사용 중인 진행 단계가 하나 이상 있어야 합니다.'],
    ['STAGE_IN_USE', '이 단계에 진행 중인 영업기회가 있어 끌 수 없습니다. 먼저 영업기회를 다른 단계로 옮겨 주세요.'],
  ])('누른 뒤의 409 %s: 창 안 안내 + 행을 다시 읽는다', async (code, text) => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s4', 'deactivate')!);
    server.mode.next = () => problem(409, code, { nextAction: 'RELOAD', ...(code === 'STAGE_IN_USE' ? { openOpportunityCount: 2 } : {}) });
    const gets = () => server.calls.filter((c) => c.method === 'GET').length;
    const before = gets();
    await user.click(within(dialog()).getByRole('button', { name: '비활성화' }));
    expect(await within(dialog()).findByText(text)).toBeTruthy();
    if (code === 'STAGE_IN_USE') expect(dialog().querySelector('[data-slot="in-use"]')!.textContent).toContain('영업기회가 2건');
    await waitFor(() => expect(gets()).toBeGreaterThan(before));
  });

  it('연타해도 요청은 하나, 응답을 잃은 뒤 다시 누르면 같은 키', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s4', 'deactivate')!);
    let release!: () => void;
    server.mode.gate = new Promise<void>((r) => (release = r));
    server.mode.lost = true;
    await user.dblClick(within(dialog()).getByRole('button', { name: '비활성화' }));
    release();
    await within(dialog()).findByRole('alert');
    expect(writes()).toHaveLength(1);
    await user.click(within(dialog()).getByRole('button', { name: '비활성화' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()).toHaveLength(2);
    expect(writes()[1]!.headers.get('Idempotency-Key')).toBe(writes()[0]!.headers.get('Idempotency-Key'));
  });

  it('412: 최신 내용을 불러온 뒤 새 버전으로', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s4', 'deactivate')!);
    server.mode.bumpBeforeNext = true;
    await user.click(within(dialog()).getByRole('button', { name: '비활성화' }));
    await user.click(await within(dialog()).findByRole('button', { name: '최신 내용 불러오기' }));
    await waitFor(() => expect(within(dialog()).queryByRole('alert')).toBeNull());
    await user.click(within(dialog()).getByRole('button', { name: '비활성화' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()[1]!.headers.get('If-Match')).toBe('"8"');
  });

  it('재활성화의 422 label(이름 중복)은 창 안 안내', async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(button('s5', 'reactivate')!);
    server.mode.next = () => problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'label', code: 'INVALID_VALUE', message: '같은 이름의 사용 중인 단계가 있습니다. 이 단계의 이름을 바꾼 뒤 다시 사용하세요.' }] });
    await user.click(within(dialog()).getByRole('button', { name: '재활성화' }));
    expect(await within(dialog()).findByText(/이 단계의 이름을 바꾼 뒤/)).toBeTruthy();
  });
});

// ------------------------------------------------------------------ 입력 미저장 안내(screen-spec §10, P7-QA-15)
// 단계 목록은 404가 없어 403만 본다. 관리 권한은 조회 범위가 없어 범위 축소는 해당 없다
describe('입력이 열린 채 대상·권한이 없어져도 입력이 남거나 안내가 보인다(늦은 응답)', () => {
  const surfaces: (Surface & { triggers: Trigger[] })[] = [
    { name: '단계 추가', path: '/admin/pipeline', open: ['＋ 단계 추가'], read: 'admin.pipeline.manage', target: /pipeline/, triggers: ['403' as const] },
    { name: '단계 이름 수정', noDetail404: true, path: '/admin/pipeline', open: ['tr[data-row-id="s1"] [data-action="update"]'], read: 'admin.pipeline.manage', target: /pipeline/, triggers: ['403' as const] },
  ].map((s) => ({ server: () => fakeServer().fetch, role: 'ADMIN' as const, ...s }));
  it.each(surfaces.flatMap((s) => s.triggers.map((t) => [s.name, t, s] as const)))('%s — %s', async (name, trigger, s) => {
    const { kept, notice } = await run(s, trigger);
    process.stdout.write(`MATRIX\t${name}\t${trigger}\t${kept ? '입력 남음' : notice ? '안내' : '말없이 사라짐'}\n`);
    expect(kept || notice, '입력이 사라졌는데 안내가 없다').toBe(true);
    expect(kept && notice, '입력이 남았는데 저장되지 않았다고 알린다').toBe(false);
  });
  describeSaveRefused(surfaces.filter((s) => s.name !== '단계 추가'));
  describeSaveRefusedReshaped(surfaces.filter((s) => s.name !== '단계 추가'));
  describeLostSurvivesRecheck(surfaces.filter((s) => s.name !== '단계 추가'));
});

describe('남이 먼저 저장한 뒤(forms/basis.ts)', () => {
  describeHeldTarget([{ name: '단계 이름 수정', path: '/admin/pipeline', open: ['tr[data-row-id="s1"] [data-action="update"]'], read: 'admin.pipeline.manage', target: /pipeline/, server: () => fakeServer().fetch, role: 'ADMIN' as const }]);
});

describe('남이 먼저 저장한 뒤 — 입력 없는 확인 창', () => {
  describeHeldTarget([{ name: '단계 비활성', path: '/admin/pipeline', open: ['tr[data-row-id="s2"] [data-action="deactivate"]'], read: 'admin.pipeline.manage', target: /pipeline/, server: () => fakeServer().fetch, role: 'ADMIN' as const, noInput: true }]);
});

describe('412 뒤 불러오고 저장 — 고치지 않은 칸', () => {
  const base = { path: '/admin/pipeline', open: ['tr[data-row-id="s1"] [data-action="update"]'], read: 'admin.pipeline.manage', target: /pipeline/, server: () => fakeServer().fetch, role: 'ADMIN' as const };
  describeReloadUntouched([
    { ...base, name: '단계 수정(표시명만)', mine: [['[name="label"]', '내 단계']], others: (o) => void ('allowsQuoteSend' in o && o.id === 's1' && (o.allowsQuoteSend = true)), check: (b) => expect(b).toEqual({ label: '내 단계' }), field: { at: '[name="allowsQuoteSend"]', latest: 'true', sent: (b) => b.allowsQuoteSend } },
    { ...base, name: '단계 수정(발송 가능만)', mine: [['[name="allowsQuoteSend"]']], others: (o) => void ('allowsQuoteSend' in o && o.id === 's1' && (o.label = '남의 단계')), check: (b) => expect(b).toEqual({ allowsQuoteSend: true }), field: { at: '[name="label"]', latest: '남의 단계', sent: (b) => b.label } },
  ]);
});
