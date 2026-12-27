// @vitest-environment jsdom
/**
 * 읽을 수 없는 Lead·영업기회의 연결 (P7 §5, C-7): 이름 자리에 링크 없이 "접근 권한이 없는 거래". 화면은 `restricted`만 본다.
 * 수정 폼은 연결을 건드리지 않고 저장한다. 가짜 응답 기준(계약 v1.0.36).
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linksOf } from '../src/activity/Timeline';
import { ActivityTab } from '../src/activity/ActivityTab';
import type { HomeSummary } from '../src/api/generated';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { PERM } from '../src/auth/user';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { taskLinks } from '../src/task/tasks';
import { FIXED_NOW, newServer, renderPiece, timelineLoaded } from './helpers/activityEnv';
import { renderAppAt, setupDom } from './helpers/appEnv';
import { RESTRICTED, restrict, restrictLinks } from './helpers/restrict';
import { REP, patches, renderTasks, rowsLoaded } from './helpers/taskEnv';

beforeEach(setupDom);
afterEach(() => cleanup());

/** 가짜 자료의 Lead·영업기회 id */
const DEAL_ID = /\b(l|op)-\d{4}\b/;
/** 서랍(dialog) 위에 열린 창 */
const topDialog = () =>
  waitFor(() => {
    const all = screen.getAllByRole('dialog');
    expect(all.length).toBeGreaterThan(1);
    return all.at(-1)!;
  });
const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-row-id="${id}"]`)!;
const taskServer = () => restrictLinks(createFakeTaskServer({ role: 'rep' }));
const dealLinks = (root: ParentNode) => [...root.querySelectorAll('a')].filter((a) => /^\/(leads|opportunities)\//.test(a.getAttribute('href') ?? ''));

describe('Task', () => {
  it('연결 정의: 가려진 거래는 이름 대신 안내, 링크 없음 — 고객사는 그대로', () => {
    const links = taskLinks({ opportunity: { id: 'o', name: null, opportunityNumber: null, restricted: true }, lead: { id: 'l', companyName: null, restricted: true }, account: { id: 'a', accountNumber: 'A', name: '고객' } });
    expect(links.map((l) => [l.label, l.to])).toEqual([
      [RESTRICTED, undefined],
      [RESTRICTED, undefined],
      ['고객', '/accounts/a'],
    ]);
  });

  it('목록: 안내가 보이고 거래로 가는 링크가 없다', async () => {
    renderTasks('/tasks', { server: taskServer() });
    await rowsLoaded();
    expect(row('t-2').textContent).toContain(RESTRICTED);
    expect(dealLinks(document.querySelector('table')!)).toEqual([]);
  });

  it('서랍: 연결에 안내, 링크 없음', async () => {
    renderTasks('/tasks?task=t-2', { server: taskServer() });
    await waitFor(() => expect(document.querySelector('[data-slot="links"]')?.textContent).toContain(RESTRICTED));
    expect(dealLinks(document.querySelector('.c-drawer')!)).toEqual([]);
  });

  it('수정: 연결을 건드리지 않고 저장한다', async () => {
    const u = userEvent.setup({ delay: null });
    const server = taskServer();
    renderTasks('/tasks?task=t-2', { server, user: REP });
    await u.click(await screen.findByRole('button', { name: '더보기' }));
    await u.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '수정' }));
    const d = await topDialog();
    await u.type(within(d).getByLabelText(/제목/), ' 확인');
    await u.click(within(d).getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(patches(server)).toHaveLength(1));
    expect(Object.keys(patches(server)[0]!.body as object)).toEqual(['title']);
    // 수정 응답으로 화면이 갱신돼도 가려진 채다. 거래 id는 화면·속성(주소·title·aria)에 없다
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(1));
    expect(document.querySelector('[data-slot="links"]')!.textContent).toContain(RESTRICTED);
    expect(dealLinks(document.body)).toEqual([]);
    expect(document.body.innerHTML).not.toMatch(DEAL_ID);
  });

  it('후속 Task: 고정 연결에도 안내를 보인다(null 없음)', async () => {
    const u = userEvent.setup({ delay: null });
    const server = taskServer();
    renderTasks('/tasks?task=t-2', { server, user: REP });
    await waitFor(() => expect(document.querySelector('.c-drawer [data-action="complete"]')).toBeTruthy());
    await u.click(document.querySelector<HTMLElement>('.c-drawer [data-action="complete"]')!);
    const d = await topDialog();
    await u.click(within(d).getByRole('checkbox', { name: /후속 Task/ }));
    await u.click(within(d).getByRole('button', { name: /완료/ }));
    await waitFor(() => expect(document.querySelector('[data-slot="links-fixed"]')?.textContent).toContain(RESTRICTED));
    expect(document.querySelector('[data-slot="links-fixed"]')!.textContent).not.toContain('null');
  });
});

describe('활동', () => {
  const target = { kind: 'account' as const, id: 'a-0031', label: '세림전자' };
  const withDeal = () => {
    const server = newServer({ base: 'customer' });
    Object.assign(server.activities[0]!, { account: { id: 'a-0031', accountNumber: 'A-0031', name: '세림전자' }, occurredAt: '2026-11-30T05:00:00Z', opportunity: { id: 'op-0412', name: '라인 증설', opportunityNumber: 'OP-0412', restricted: false } });
    return restrictLinks(server);
  };

  it('연결 정의: 가려진 거래는 링크 없이 안내', () => {
    const links = linksOf({ opportunity: { id: 'o', name: null, opportunityNumber: null, restricted: true }, lead: null, account: null, contact: null } as never);
    expect(links.map((l) => [l.text, l.to])).toEqual([[RESTRICTED, undefined]]);
  });

  it('타임라인: 영업기회 조회 권한이 없어도 안내는 보인다, 링크 없음', async () => {
    renderPiece(<ActivityTab target={target} now={FIXED_NOW} />, { server: withDeal(), user: { ...REP, permissions: REP.permissions.filter((p) => p !== PERM.opportunityRead) } });
    await timelineLoaded();
    await waitFor(() => expect(document.body.textContent).toContain(RESTRICTED));
    expect(dealLinks(document.body)).toEqual([]);
    // 상세 서랍도 같다
    await userEvent.setup({ delay: null }).click(document.querySelector<HTMLElement>('[data-activity-id] [data-activity-open]')!);
    await waitFor(() => expect(document.querySelector('.c-drawer [data-slot="links"]')?.textContent).toContain(RESTRICTED));
    expect(dealLinks(document.body)).toEqual([]);
  });

  it('상세 → 수정 창: 연결에 안내(null 없음)', async () => {
    const u = userEvent.setup({ delay: null });
    const server = withDeal();
    const id = server.activities[0]!.id;
    renderPiece(<ActivityTab target={target} now={FIXED_NOW} />, { server, user: { ...REP, id: server.activities[0]!.author.id } });
    await timelineLoaded();
    await u.click(await waitFor(() => document.querySelector<HTMLElement>(`[data-activity-open="${id}"]`)!));
    await u.click(await screen.findByRole('button', { name: '수정' }));
    await waitFor(() => expect(document.querySelector('[data-slot="link-fixed"]')?.textContent).toContain(RESTRICTED));
    expect(document.querySelector('[data-slot="link-fixed"]')!.textContent).not.toContain('null');
  });
});

describe('홈', () => {
  it('할 일의 연결: 안내, 링크 없음', async () => {
    const task = { id: 't-1', title: '견적 회신 확인', dueAt: '2026-12-25T15:00:00Z', dueDate: '2026-12-25', dueDateOnly: true, target: { type: 'OPPORTUNITY', id: 'o-1', label: '설비 교체' } };
    const none = { available: false, count: null, items: null };
    const summary = restrict({ asOf: '2026-12-25T03:00:00Z', asOfDate: '2026-12-25', timezone: 'Asia/Seoul', limit: 5, today: { available: true, count: 1, items: [task] }, overdue: none, pendingApproval: none, actionRequired: none }) as HomeSummary;
    renderAppAt('/', () => ({ status: 200, headers: {}, body: JSON.stringify(summary) }), FAKE_USERS.SALES_MANAGER);
    await waitFor(() => expect(document.querySelector('[data-area="today"]')?.textContent).toContain(RESTRICTED));
    expect(dealLinks(document.querySelector('[data-area="today"]')!)).toEqual([]);
  });
});

describe('문서에 없는 조합(이름 null인데 restricted false) — 깨지지 않게만', () => {
  const odd = { opportunity: { id: 'o', name: null, opportunityNumber: null, restricted: false }, lead: { id: 'l', companyName: null, restricted: false } };

  it('이름 자리는 —, "null"이나 빈 링크가 아니다', () => {
    expect(taskLinks({ ...odd, account: null }).map((l) => l.label)).toEqual(['—', '—']);
    expect(linksOf({ ...odd, account: null, contact: null } as never).map((l) => l.text)).toEqual(['—', '—']);
  });
});
