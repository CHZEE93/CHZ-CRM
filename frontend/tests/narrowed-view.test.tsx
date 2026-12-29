// @vitest-environment jsdom
/**
 * 다시 읽은 200이 전과 다를 때(QA2-P7-09, PM·Architect 규칙, screen-spec §10): 읽을 수 있는 범위가 줄면(요약 보기·가려진 연결)
 * 창과 옛 내용을 모두 내리고 미저장 줄 하나, 수정 권한만 빠지면 창과 입력이 남는다. 저장을 눌렀든 아니든 같다.
 * 가짜 서버로만 본 것이다. 다시 읽은 응답·거절은 늦게 온다.
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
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
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { isNarrower } from '../src/forms/narrowed';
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

// 긴 act 하나로 기다리면 화면 반영이 끝날 때까지 밀려 「창이 먼저 닫히고 응답이 나중에」 순서가 나오지 않는다 — 짧게 나눠 기다린다
const pause = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) await act(() => new Promise<void>((r) => setTimeout(r, 10)));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface World {
  /** 대상의 조회를 이 모양으로 바꾼다 */
  shape: Shape | 'restricted' | null;
  /** 내 정보에서 빠지는 권한(여럿이면 쉼표) */
  drop?: string;
  /** 저장이 받을 답(없으면 가짜 서버) */
  write: { status: 200 | 403 | 404 | 500; ms: number } | null;
}

type Body = Record<string, unknown>;
const restrictLinks = (body: Body): Body => ({
  ...body,
  opportunity: body.opportunity && { id: (body.opportunity as Body).id, name: null, opportunityNumber: null, restricted: true },
  description: null,
});

/** 실서버는 범위 밖 담당자를 목록에서도 요약으로 준다 */
const maskRows = (body: Body): Body => ({
  ...body,
  items: (body.items as Body[]).map((r) => ({ accessLevel: 'SUMMARY', id: r.id, name: r.name, businessEmail: r.businessEmail, businessPhone: r.businessPhone })),
});

async function boot(path: string, inner: typeof fetch, target: RegExp, read: string, role: Parameters<typeof grantsFor>[0] = 'SALES_MANAGER', restrict?: (b: Body) => Body) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const world: World = { shape: null, write: null };
  let refused = false;
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const get = (init?.method ?? 'GET') === 'GET';
    if (p.endsWith('/auth/me'))
      return json({ user: { id: 'u-manager', email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: [role], roleRefs: [], permissions: grantsFor(role).filter((g) => !(world.write === null || !world.drop ? false : refused && world.drop.split(',').includes(g.permission))), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
    if (!get && world.write && p !== '/api/v1/quotations/calculate' && !p.endsWith('/quotations/calculate')) {
      const { status, ms } = world.write;
      await wait(ms);
      if (status === 200) return json({ id: p.split('/').at(-1), name: '저장된 이름', version: 2 });
      refused = true;
      return problem(status, status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : 'INTERNAL_ERROR');
    }
    const res = await inner(input, init);
    if (!get || !world.shape || !res.ok) return res;
    if (world.shape === 'summary' && p.endsWith('/contacts')) return json(maskRows((await res.json()) as Body));
    if (!target.test(p)) return res;
    await wait(60);
    const next = world.shape === 'restricted' ? restrict!((await res.clone().json()) as Body) : reshape(await res.clone().json(), world.shape, read);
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
  { name: '고객사', path: '/accounts/a-0031', target: /\/accounts\/a-0031$/, read: 'account.read', full: ['123-45-67890', /(?<![@\w])serim\.example\.com/, '02-555-0131', '테헤란로', '지은솔'] },
  { name: '담당자', path: '/contacts/c-0001', target: /\/contacts\/c-0001$/, read: 'contact.read', full: ['구매팀장', '지은솔', '세림전자'] },
] as const;

/** 수정 창을 열고 첫 글자 칸에 적는다 */
async function editing(c: (typeof CASES)[number]) {
  const app = await boot(c.path, createFakeCustomerServer({ role: 'manager' }).fetch, c.target, c.read);
  await app.user.click(await screen.findByRole('button', { name: '수정' }));
  const field = (await el('.c-layer input[type="text"], .c-layer input:not([type])')) as HTMLInputElement;
  await app.user.type(field, 'QAINPUT');
  await pause(30);
  return { ...app, field };
}

const lines = () => document.body.textContent!.split(INPUT_LOST_TEXT).length - 1;

/** 옛 전체 보기의 값과 입력값이 화면(감춘 것 포함)·입력 칸·조회 캐시에 없다 */
function expectNothingLeft(qc: QueryClient, values: readonly (string | RegExp)[]) {
  const dom = document.body.innerHTML + [...document.querySelectorAll<HTMLInputElement>('input, textarea, select')].map((i) => i.value).join(' ');
  const cache = JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data ?? null));
  for (const v of [...values, 'QAINPUT']) {
    expect(dom, `DOM에 ${v}`).not.toMatch(v);
    expect(cache, `캐시에 ${v}`).not.toMatch(v);
  }
}

async function expectNarrowed(app: Awaited<ReturnType<typeof editing>>, values: readonly (string | RegExp)[]) {
  await waitFor(() => expect(app.field.isConnected).toBe(false), { timeout: 3000 });
  await pause(600);
  expect(dialog()).toBeNull();
  expect(document.querySelector('[data-access-level="FULL"]')).toBeNull();
  expect(document.querySelector('[data-access-level="SUMMARY"]')).toBeTruthy();
  expect(lines()).toBe(1);
  expectNothingLeft(app.qc, values);
}

describe.each(CASES)('$name 수정 창과 요약 보기', (c) => {
  it('저장하지 않고 다시 읽힘 — 창·옛 내용이 내려가고 줄 하나', async () => {
    const app = await editing(c);
    // 시험 자료의 그 칸이 비어 있지 않다
    const before = JSON.stringify(app.qc.getQueryCache().getAll().map((q) => q.state.data ?? null));
    for (const v of c.full) expect(before, `처음에는 있다: ${v}`).toMatch(v);
    app.world.shape = 'summary';
    await app.reread();
    await expectNarrowed(app, c.full);
    await app.reread();
    await pause(400);
    expect(lines(), '그 주소에 머무는 동안 남는다').toBe(1);
  });

  it.each([404, 403] as const)('저장이 %i로 거절됨 — 같은 결과이고 권한 재확인 뒤에도 줄 하나', async (status) => {
    const app = await editing(c);
    app.world.shape = 'summary';
    app.world.write = { status, ms: 80 };
    await app.user.click(await el('.c-layer [data-action="submit"]'));
    await expectNarrowed(app, c.full);
    await app.reread();
    await pause(400);
    expect(lines()).toBe(1);
  });

  it('저장 403 뒤 내 정보의 권한도 줄어 화면을 다시 읽어도 줄 하나', async () => {
    const app = await editing(c);
    app.world.shape = 'summary';
    app.world.drop = c.read.replace('.read', '.update');
    app.world.write = { status: 403, ms: 80 };
    await app.user.click(await el('.c-layer [data-action="submit"]'));
    await expectNarrowed(app, c.full);
  });

  it('저장 403 뒤 조회 권한까지 함께 빠지면 ③이 아니다 — 화면을 비우고 다시 읽으며 줄 하나', async () => {
    const app = await editing(c);
    app.world.drop = `${c.read.replace('.read', '.update')},lead.read`;
    app.world.write = { status: 403, ms: 80 };
    await app.user.click(await el('.c-layer [data-action="submit"]'));
    await waitFor(() => expect(app.field.isConnected).toBe(false), { timeout: 3000 });
    await pause(600);
    expect(dialog()).toBeNull();
    expect(lines()).toBe(1);
  });

  it('저장 403으로 창이 남은 뒤 남이 저장해도, 다시 누른 저장은 처음 version이라 412(덮지 않는다)', async () => {
    const server = createFakeCustomerServer({ role: 'manager' });
    const sent: (string | null)[] = [];
    const app = await boot(c.path, ((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') sent.push(new Headers(init.headers).get('If-Match'));
      return server.fetch(input, init);
    }) as typeof fetch, c.target, c.read);
    await app.user.click(await screen.findByRole('button', { name: '수정' }));
    const field = (await el('.c-layer input[type="text"], .c-layer input:not([type])')) as HTMLInputElement;
    await app.user.type(field, 'QAINPUT');

    app.world.write = { status: 403, ms: 20 };
    await app.user.click(await el('.c-layer [data-action="submit"]'));
    await pause(400);
    expect(field.isConnected, '수정 권한만 빠지면 창이 남는다').toBe(true);

    // 남이 먼저 저장
    const url = `/api/v1${c.path}`;
    const tag = (await server.fetch(url)).headers.get('ETag')!;
    const other = await server.fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'If-Match': tag, 'X-CSRF-Token': 't' }, body: JSON.stringify({ name: '남이 고친 이름' }) });
    expect(other.status).toBe(200);
    app.world.write = null;
    await app.reread();
    await pause(200);

    await app.user.click(await el('.c-layer [data-action="submit"]'));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toBe(tag);
    await pause(200);
    expect(((await (await server.fetch(url)).json()) as { name: string }).name).toBe('남이 고친 이름');
    expect(field.isConnected).toBe(true);
    expect(document.body.textContent).toContain('최신 내용 불러오기');
  });

  it.each([
    { status: 200 as const, expected: 0 },
    { status: 500 as const, expected: 1 },
    { status: 404 as const, expected: 1 },
    { status: 403 as const, expected: 1 },
  ])('저장의 답($status)이 요약 보기보다 늦게 옴 — 줄 $expected 개', async ({ status, expected }) => {
    const app = await editing(c);
    app.world.write = { status, ms: 700 };
    await app.user.click(await el('.c-layer [data-action="submit"]'));
    app.world.shape = 'summary';
    await app.reread();
    await waitFor(() => expect(app.field.isConnected).toBe(false), { timeout: 3000 });
    expect(lines(), '답을 기다리는 동안').toBe(0);
    await pause(1200);
    expect(lines()).toBe(expected);
  });

  it('적은 것이 없으면 줄이 없다', async () => {
    const app = await boot(c.path, createFakeCustomerServer({ role: 'manager' }).fetch, c.target, c.read);
    await app.user.click(await screen.findByRole('button', { name: '수정' }));
    await el('.c-layer');
    app.world.shape = 'summary';
    await app.reread();
    await waitFor(() => expect(dialog()).toBeNull());
    await pause(200);
    expect(lines()).toBe(0);
  });

  it('전체 보기 그대로이고 수정 권한만 빠지면 창과 입력이 남는다', async () => {
    const app = await editing(c);
    const typed = app.field.value;
    app.world.shape = 'noActions';
    await app.reread();
    await pause(400);
    expect(app.field.isConnected && app.field.value).toBe(typed);
    expect(lines()).toBe(0);
  });
});

describe('고객사 상세에서 연 활동 수정 창과 요약 보기', () => {
  it('창·활동 내용·적던 글이 내려가고 줄 하나', async () => {
    const c = CASES[0];
    const server = createFakeActivityServer(createFakeCustomerServer({ role: 'manager' }), { role: 'manager' });
    const app = await boot(c.path, server.fetch, c.target, c.read);
    await app.user.click(await screen.findByRole('tab', { name: /활동/ }));
    await app.user.click(await screen.findByText('사양 협의 미팅'));
    await el('.c-layer'); // 활동 서랍
    const inDrawer = await screen.findAllByRole('button', { name: '수정' });
    await app.user.click(inDrawer.find((b) => b.closest('.c-layer'))!);
    const field = (await el('.c-layer input[type="text"], .c-layer input:not([type])')) as HTMLInputElement;
    await app.user.type(field, 'QAINPUT');
    await pause(30);
    app.world.shape = 'summary';
    await app.reread();
    await expectNarrowed({ ...app, field }, [...c.full, '사양 협의', '라인 증설 사양']);
  });
});

/** Task 상세의 영업기회 연결이 가려져 온다(backend modules/activity/application/present.py) — 접근 수준 값은 없고 `restricted`다 */
describe('Task의 연결이 가려져 다시 읽힌다', () => {
  const SECRET = '한빛';
  const open = async () => {
    const app = await boot('/tasks?task=t-1', createFakeTaskServer().fetch, /\/tasks\/t-1$/, 'task.read', 'SALES_MANAGER', restrictLinks);
    await app.user.click(await screen.findByRole('button', { name: '더보기' }));
    await app.user.click(await screen.findByRole('menuitem', { name: '수정' }));
    const field = (await el('.c-layer:not([data-state-region]) form input[type="text"], .c-layer form input:not([type])')) as HTMLInputElement;
    await app.user.type(field, 'QAINPUT');
    await pause(30);
    return { ...app, field };
  };
  const linkName = () => document.querySelector('[data-slot="links"]')?.textContent ?? '';

  it.each(['reread', 'save'] as const)('%s — 창이 내려가고 줄 하나, 서랍은 가려진 연결', async (how) => {
    const app = await open();
    app.world.shape = 'restricted';
    if (how === 'reread') await app.reread();
    else {
      app.world.write = { status: 404, ms: 80 };
      await app.user.click(await el('.c-layer [data-action="submit"]'));
    }
    await waitFor(() => expect(app.field.isConnected).toBe(false), { timeout: 3000 });
    await pause(600);
    expect(linkName()).not.toContain(SECRET);
    expect(lines()).toBe(1);
    expect(JSON.stringify(app.qc.getQueryCache().getAll().map((q) => q.state.data ?? null))).not.toContain('QAINPUT');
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
  const open = async () => {
    const state = { list: 'ok' as 'ok' | 'gone' | 'empty' | 'down' };
    const app = await boot('/opportunities/op-0412', acceptServer(state), /\/opportunities\/op-0412$/, 'opportunity.read', 'SALES_REP');
    await app.user.click(await screen.findByRole('button', { name: /고객 수락 기록/ }));
    const field = (await el('.c-layer input[type="text"], .c-layer input:not([type]):not([role="combobox"])')) as HTMLInputElement;
    await app.user.type(field, 'QAINPUT');
    return { ...app, state, field };
  };

  it.each(['gone', 'empty'] as const)('견적을 다시 읽어 볼 수 없으면(%s) 창이 내려가고 줄 하나', async (list) => {
    const app = await open();
    app.state.list = list;
    await app.reread();
    await waitFor(() => expect(app.field.isConnected).toBe(false), { timeout: 3000 });
    await pause(300);
    expect(lines()).toBe(1);
    expectNothingLeft(app.qc, []);
  });

  it('다시 읽기가 서버 오류면 창과 입력이 남는다', async () => {
    const app = await open();
    const typed = app.field.value;
    app.state.list = 'down';
    await app.reread();
    await pause(2000);
    expect(app.field.isConnected && app.field.value).toBe(typed);
    expect(lines()).toBe(0);
  });
});

/** 범위가 줄었는가 — 응답의 값만 본다(backend modules/customer·activity·sales의 present) */
describe('isNarrower', () => {
  const link = (restricted: boolean) => ({ id: 'o', name: restricted ? null : '가', restricted });
  const conversion = (account: object | null) => ({ convertedAt: 't', account, contact: null, opportunity: null });
  it.each([
    ['전체 → 요약', { accessLevel: 'FULL' }, { accessLevel: 'SUMMARY' }, true],
    ['행위만 빠짐', { accessLevel: 'FULL', availableActions: [1] }, { accessLevel: 'FULL', availableActions: [] }, false],
    ['영업기회 연결이 가려짐', { opportunity: link(false) }, { opportunity: link(true) }, true],
    ['Lead 연결이 가려짐', { lead: link(false) }, { lead: link(true) }, true],
    ['처음부터 가려짐', { lead: link(true) }, { lead: link(true) }, false],
    ['전환 결과의 고객이 안 보임', { conversion: conversion({ id: 'a' }) }, { conversion: conversion(null) }, true],
    ['전환 결과 그대로', { conversion: conversion(null) }, { conversion: conversion(null) }, false],
    ['요약 → 전체', { accessLevel: 'SUMMARY' }, { accessLevel: 'FULL' }, false],
  ])('%s', (_name, prev, next, expected) => {
    expect(isNarrower(prev, next)).toBe(expected);
  });
});
