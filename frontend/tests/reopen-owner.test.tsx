// @vitest-environment jsdom
/**
 * 담당자가 비활성인 거래의 재개 (P7 §7, C-9). 화면은 규칙을 복제하지 않는다 — 구성원 조회의 자격 값, 내 권한, 서버 응답으로만 정한다.
 * 가짜 응답 기준(계약 v1.0.36).
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CurrentUser } from '../src/auth/user';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { MANAGER, header, leadLoaded, posts, renderLead, setupDom } from './helpers/leadEnv';
import { posts as opportunityPosts, renderOpportunity } from './helpers/opportunityEnv';

beforeEach(setupDom);
afterEach(() => cleanup());

const INACTIVE = '기존 담당자가 비활성 상태입니다. 새 담당자를 골라 주세요.';
const NO_PERMISSION = '이관 권한이 없어 새 담당자를 고를 수 없습니다. 이관 권한이 있는 사람에게 재개를 요청해 주세요.';
const NONE = '새 담당자로 고를 수 있는 구성원이 없습니다.';
const GONE = { id: 'u-gone', name: '퇴사한 담당' };
const member = (userId: string, displayName: string, lead: boolean, opportunity: boolean) => ({ userId, displayName, roles: [{ code: 'SALES_REP', name: '영업 담당자' }], transferEligible: lead && opportunity, leadTransferEligible: lead, opportunityTransferEligible: opportunity });
const MEMBERS = [member('u-a', '갑', true, true), member('u-lead', 'Lead만', true, false), member('u-opp', '기회만', false, true), member('u-none', '자격없음', false, false)];

interface Lookup {
  items: ReturnType<typeof member>[];
  status?: number;
  hold?: Promise<void>;
}
/** 구성원 조회만 바꿔 끼운다 */
function lookup<S extends { fetch: typeof fetch }>(server: S, state: Lookup): S {
  const inner = server.fetch;
  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).includes('/lookups/assignable-members')) return inner(input, init);
    await state.hold;
    if (state.status) return new Response(JSON.stringify({ title: 'x', status: state.status, code: 'INTERNAL_ERROR', traceId: 't' }), { status: state.status, headers: { 'Content-Type': 'application/problem+json' } });
    return new Response(JSON.stringify({ items: state.items }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return server;
}

const user = () => userEvent.setup({ delay: null });
const without = (p: string): CurrentUser => ({ ...MANAGER, permissions: MANAGER.permissions.filter((x) => x !== p) });
const submit = (d: HTMLElement) => within(d).getByRole('button', { name: '재개' }) as HTMLButtonElement;
const ownerSelect = (d: HTMLElement) => within(d).queryByLabelText(/새 담당자/) as HTMLSelectElement | null;
const names = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent!.split(' · ')[0]);

async function reason(u: ReturnType<typeof user>, d: HTMLElement) {
  await u.click(within(d).getByLabelText('재개 사유'));
  await u.paste('다시 문의');
}

async function lead(opts: { owner?: { id: string; name: string }; state?: Lookup; user?: CurrentUser } = {}) {
  const u = user();
  const state: Lookup = opts.state ?? { items: MEMBERS };
  const server = createFakeLeadServer({ role: 'manager' });
  server.leads.find((l) => l.id === 'l-0234')!.owner = opts.owner ?? GONE;
  lookup(server, state);
  renderLead('/leads/l-0234', { user: opts.user ?? MANAGER, server });
  await leadLoaded('남산정밀');
  await u.click(within(header()).getByRole('button', { name: '재개' }));
  const d = await screen.findByRole('dialog');
  return { u, d, server, state };
}
const reopens = (server: Parameters<typeof posts>[0]) => posts(server, /\/actions\/reopen$/);

describe('Lead 재개', () => {
  it('담당자가 활성이면 지금과 같다 — 칸·안내 없이 {reason}', async () => {
    const { u, d, server } = await lead({ owner: { id: 'u-a', name: '갑' } });
    await reason(u, d);
    await waitFor(() => expect(submit(d).disabled).toBe(false));
    expect(ownerSelect(d)).toBeNull();
    expect(d.textContent).not.toContain('비활성');
    await u.click(submit(d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reopens(server)[0]!.body).toEqual({ reason: '다시 문의' });
  });

  it('비활성이면 안내와 필수 선택 칸 — Lead 자격이 있는 사람만, 고르면 ownerUserId를 보낸다', async () => {
    const { u, d, server } = await lead();
    await waitFor(() => expect(ownerSelect(d)).toBeTruthy());
    expect(d.textContent).toContain(INACTIVE);
    expect(names(ownerSelect(d)!)).toEqual(['구성원 선택', '갑', 'Lead만']);
    await reason(u, d);
    expect(submit(d).disabled).toBe(true);
    await u.selectOptions(ownerSelect(d)!, 'u-lead');
    await u.click(submit(d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reopens(server)[0]!.body).toEqual({ reason: '다시 문의', ownerUserId: 'u-lead' });
  });

  it('이관 권한이 없으면 칸 대신 권한 안내, 재개할 수 없다', async () => {
    const { u, d } = await lead({ user: without('lead.transfer') });
    await waitFor(() => expect(d.textContent).toContain(NO_PERMISSION));
    expect(ownerSelect(d)).toBeNull();
    await reason(u, d);
    expect(submit(d).disabled).toBe(true);
  });

  it('고를 수 있는 사람이 없으면 없음 안내', async () => {
    const { u, d } = await lead({ state: { items: [member('u-opp', '기회만', false, true)] } });
    await waitFor(() => expect(d.textContent).toContain(NONE));
    await reason(u, d);
    expect(submit(d).disabled).toBe(true);
  });

  it('구성원 조회 중에는 보낼 수 없고, 조회 실패면 지금처럼 보낼 수 있다(서버가 판단)', async () => {
    let release!: () => void;
    const held = await lead({ state: { items: MEMBERS, hold: new Promise<void>((r) => (release = r)) } });
    await reason(held.u, held.d);
    expect(submit(held.d).disabled).toBe(true);
    release();
    await waitFor(() => expect(ownerSelect(held.d)).toBeTruthy());
    cleanup();
    const failed = await lead({ state: { items: [], status: 500 } });
    await reason(failed.u, failed.d);
    await waitFor(() => expect(submit(failed.d).disabled).toBe(false), { timeout: 5000 });
  });

  it('창을 연 뒤 비활성이 되면 409를 받고 같은 칸을 보인다 — 입력 유지, 다시 보내면 ownerUserId', async () => {
    const state: Lookup = { items: [...MEMBERS, member(GONE.id, GONE.name, true, true)] };
    const { u, d, server } = await lead({ state });
    await reason(u, d);
    await waitFor(() => expect(submit(d).disabled).toBe(false));
    expect(ownerSelect(d)).toBeNull();
    state.items = MEMBERS;
    server.failNext({ match: /actions\/reopen$/, status: 409, code: 'INACTIVE_ASSIGNEE' });
    await u.click(submit(d));
    await waitFor(() => expect(ownerSelect(d)).toBeTruthy());
    expect(d.textContent).toContain(INACTIVE);
    expect((within(d).getByLabelText('재개 사유') as HTMLTextAreaElement).value).toBe('다시 문의');
    await u.selectOptions(ownerSelect(d)!, 'u-a');
    await u.click(submit(d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reopens(server).at(-1)!.body).toEqual({ reason: '다시 문의', ownerUserId: 'u-a' });
  });

  it('새 담당자를 보냈는데 403이면 칸 대신 권한 안내(입력 유지)', async () => {
    const { u, d, server } = await lead();
    await waitFor(() => expect(ownerSelect(d)).toBeTruthy());
    await reason(u, d);
    await u.selectOptions(ownerSelect(d)!, 'u-a');
    server.failNext({ match: /actions\/reopen$/, status: 403, code: 'FORBIDDEN' });
    await u.click(submit(d));
    await waitFor(() => expect(d.textContent).toContain(NO_PERMISSION));
    expect(ownerSelect(d)).toBeNull();
    expect(submit(d).disabled).toBe(true);
    expect((within(d).getByLabelText('재개 사유') as HTMLTextAreaElement).value).toBe('다시 문의');
  });

  it('422 ownerUserId INVALID_CHOICE는 사유 오류와 함께 각 칸 아래', async () => {
    const { u, d, server } = await lead();
    await waitFor(() => expect(ownerSelect(d)).toBeTruthy());
    await reason(u, d);
    await u.selectOptions(ownerSelect(d)!, 'u-a');
    server.failNext({ match: /actions\/reopen$/, status: 422, errors: [{ field: 'reason', code: 'REASON_REQUIRED' }, { field: 'ownerUserId', code: 'INVALID_CHOICE' }] });
    await u.click(submit(d));
    await waitFor(() => expect(d.querySelector('[data-field="ownerUserId"] [data-field-error]')).toBeTruthy());
    expect(d.querySelector('[data-field="reason"] [data-field-error]')).toBeTruthy();
    expect(ownerSelect(d)!.getAttribute('aria-invalid')).toBe('true');
  });

  it('412: 최신 내용을 불러온 뒤에도 사유와 고른 담당자가 남는다', async () => {
    const { u, d, server } = await lead();
    await waitFor(() => expect(ownerSelect(d)).toBeTruthy());
    await reason(u, d);
    await u.selectOptions(ownerSelect(d)!, 'u-a');
    server.failNext({ match: /actions\/reopen$/, status: 412, code: 'VERSION_CONFLICT' });
    await u.click(submit(d));
    await u.click(await within(d).findByRole('button', { name: '최신 내용 불러오기' }));
    await waitFor(() => expect(within(d).queryByRole('button', { name: '최신 내용 불러오기' })).toBeNull());
    expect(ownerSelect(d)!.value).toBe('u-a');
    expect((within(d).getByLabelText('재개 사유') as HTMLTextAreaElement).value).toBe('다시 문의');
  });
});

describe('영업기회 재개', () => {
  async function opportunity(u = user(), current: CurrentUser = MANAGER) {
    const server = lookup(createFakeOpportunityServer({ role: 'manager' }), { items: MEMBERS });
    server.opportunities.find((o) => o.id === 'op-0421')!.owner = GONE;
    renderOpportunity('/opportunities/op-0421', { user: current, server });
    await screen.findByRole('heading', { level: 2, name: '실패한 건' });
    await u.click(await within(document.querySelector<HTMLElement>('.c-rh-title')!).findByRole('button', { name: '재개' }));
    return { u, d: await screen.findByRole('dialog'), server };
  }

  it('비활성이면 영업기회 자격이 있는 사람만 — ownerUserId를 보낸다', async () => {
    const { u, d, server } = await opportunity();
    await waitFor(() => expect(ownerSelect(d)).toBeTruthy());
    expect(d.textContent).toContain(INACTIVE);
    expect(names(ownerSelect(d)!)).toEqual(['구성원 선택', '갑', '기회만']);
    await reason(u, d);
    await u.selectOptions(ownerSelect(d)!, 'u-opp');
    await u.click(submit(d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opportunityPosts(server, /actions\/reopen$/)[0]!.body).toEqual({ reason: '다시 문의', ownerUserId: 'u-opp' });
  });

  it('이관 권한이 없으면 권한 안내', async () => {
    const { d } = await opportunity(user(), without('opportunity.transfer'));
    await waitFor(() => expect(d.textContent).toContain(NO_PERMISSION));
    expect(ownerSelect(d)).toBeNull();
  });
});
