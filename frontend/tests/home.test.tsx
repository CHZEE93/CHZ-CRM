// @vitest-environment jsdom
/**
 * P6-FE-b 홈 (screen-spec §2, api-conventions §10.1): 영역 표시·숨김(available) · 빈 상태 · `전체 보기`(건수 > 항목 수) · 항목 이동 ·
 * 로딩·오류·401 · 날짜는 응답의 timezone·asOfDate 기준. 로그인 뒤 첫 화면은 tests/auth.test.tsx. 응답은 계약 기준 가짜 — 실서버 대조 아님.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as session from '../src/api/session';
import type { HomeSummary } from '../src/api/generated';
import { FAKE_USERS } from '../src/auth/fakeUsers';
import { renderAppAt, setupDom, type FakeRequest } from './helpers/appEnv';

beforeEach(setupDom);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const none = { available: false, count: null, items: null };
const task = (id: string, title: string, extra: object = {}) => ({ id, title, dueAt: '2026-12-25T15:00:00Z', dueDate: '2026-12-25', dueDateOnly: true, target: null, ...extra });
const FULL: HomeSummary = {
  asOf: '2026-12-25T03:00:00Z',
  asOfDate: '2026-12-25',
  timezone: 'America/New_York',
  limit: 5,
  today: { available: true, count: 7, items: [task('t-1', '견적 회신 확인', { target: { type: 'OPPORTUNITY', id: 'o-1', label: '설비 교체' }, dueDateOnly: false, dueDate: null, dueAt: '2026-12-25T23:30:00Z' })] },
  overdue: { available: true, count: 1, items: [task('t-2', '자료 보내기', { dueDate: '2026-12-20' })] },
  pendingApproval: { available: true, count: 1, items: [{ id: 'q-1', quoteNumber: 'Q-0007', accountId: 'a-1', accountName: '한빛정밀', submittedAt: '2026-12-24T02:00:00Z', expiresAt: '2027-01-31T04:00:00Z' }] },
  actionRequired: { available: true, count: 9, items: [{ id: 'ir-1', quoteNumber: 'Q-0003', customerName: '서해중공업', actionCode: 'UNMAPPED_CUSTOMER', updatedAt: '2026-12-23T12:00:00Z' }] },
};

const ok = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) });
const problem = (status: number, code: string) => ({ status, headers: {}, body: JSON.stringify({ type: 'about:blank', title: code, status, code, traceId: '0123456789abcdef0123456789abcdef' }) });

function open(summary: () => ReturnType<typeof ok> | Promise<ReturnType<typeof ok>> = () => ok(FULL), user = FAKE_USERS.SALES_MANAGER) {
  const calls: FakeRequest[] = [];
  const env = renderAppAt(
    '/',
    (r) => {
      calls.push(r);
      if (new URL(r.url, 'http://x').pathname === '/api/v1/home/summary') return summary();
      return ok({ items: [], page: 1, pageSize: 50, total: 0 });
    },
    user,
  );
  return { ...env, calls };
}
const area = (name: string) => document.querySelector<HTMLElement>(`[data-area="${name}"]`);
const ready = () => waitFor(() => expect(area('today')).toBeTruthy());
const summaryCalls = (calls: FakeRequest[]) => calls.filter((c) => c.url.includes('/home/summary'));

describe('영역', () => {
  it('네 영역: 건수, 응답 timezone 기준 날짜, 지남·오늘 표시, 조치 사유 문구', async () => {
    const { calls } = open();
    await ready();
    expect(summaryCalls(calls)[0]!.url).toContain('limit=5');
    expect(summaryCalls(calls)[0]!.headers['x-background-request']).toBeUndefined();
    expect([...document.querySelectorAll('[data-area]')].map((e) => e.getAttribute('data-area'))).toEqual(['today', 'overdue', 'pendingApproval', 'actionRequired']);
    expect(document.querySelector('[data-slot="as-of"]')!.textContent).toBe('기준 2026-12-25 22:00 (America/New_York)');
    expect(area('today')!.textContent).toContain('7건');
    expect(area('today')!.textContent).toContain('2026-12-25 18:30');
    expect(area('today')!.querySelector('[data-chip="today"]')).toBeTruthy();
    expect(area('overdue')!.textContent).toContain('2026-12-20');
    expect(area('overdue')!.querySelector('[data-chip="overdue"]')).toBeTruthy();
    expect(area('pendingApproval')!.textContent).toContain('2026-12-23');
    expect(area('actionRequired')!.textContent).toContain('고객 미매핑');
    expect(area('actionRequired')!.textContent).toContain('2026-12-23 07:00');
  });

  it('전체 보기는 건수가 항목 수보다 클 때만, 같은 조건의 목록으로', async () => {
    open();
    await ready();
    const link = (name: string) => area(name)!.querySelector('[data-action="view-all"]')?.getAttribute('href');
    expect(link('today')).toBe('/tasks?due=today');
    expect(link('actionRequired')).toBe('/admin/integrations?status=ACTION_REQUIRED');
    expect(link('overdue')).toBeUndefined();
    expect(link('pendingApproval')).toBeUndefined();
  });

  it('전체 보기 주소(나머지 두 영역)', async () => {
    open(() => ok({ ...FULL, overdue: { ...FULL.overdue, count: 3 }, pendingApproval: { ...FULL.pendingApproval, count: 3 } }));
    await ready();
    expect(area('overdue')!.querySelector('[data-action="view-all"]')!.getAttribute('href')).toBe('/tasks?due=overdue');
    expect(area('pendingApproval')!.querySelector('[data-action="view-all"]')!.getAttribute('href')).toBe('/quotes/approvals');
  });

  it('항목 링크: Task 서랍 · 대상 · 견적 · 연동 요청 서랍', async () => {
    open();
    await ready();
    const href = (name: string, text: string) => within(area(name)!).getByRole('link', { name: text }).getAttribute('href');
    expect(href('today', '견적 회신 확인')).toBe('/tasks?task=t-1');
    expect(href('today', '설비 교체')).toBe('/opportunities/o-1');
    expect(href('pendingApproval', 'Q-0007')).toBe('/quotes/q-1');
    expect(href('actionRequired', 'Q-0003')).toBe('/admin/integrations?request=ir-1');
  });

  it('available false인 영역은 숨기고, 항목이 없는 영역은 빈 문구', async () => {
    open(() => ok({ ...FULL, today: { available: true, count: 0, items: [] }, pendingApproval: none, actionRequired: none }), FAKE_USERS.SALES_REP);
    await ready();
    expect(area('pendingApproval')).toBeNull();
    expect(area('actionRequired')).toBeNull();
    expect(area('today')!.textContent).toContain('오늘 남은 할 일이 없습니다.');
    expect(area('today')!.querySelector('[data-state="empty"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('권한이 없습니다');
  });

  it('네 영역이 모두 없으면 화면 전체 빈 안내', async () => {
    open(() => ok({ ...FULL, today: none, overdue: none, pendingApproval: none, actionRequired: none }), FAKE_USERS.ADMIN);
    await screen.findByText('홈에 표시할 업무가 없습니다.');
    expect(document.querySelector('[data-area]')).toBeNull();
  });

  it('새로 고침 버튼으로 다시 읽는다', async () => {
    const u = userEvent.setup({ delay: null });
    const { calls } = open();
    await ready();
    expect(summaryCalls(calls)).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: '새로고침' }));
    await waitFor(() => expect(summaryCalls(calls)).toHaveLength(2));
  });

  it('로딩 표시', async () => {
    open(() => new Promise(() => {}));
    expect(document.querySelector('[data-state-region="home"][data-state="loading"]')!.textContent).toContain('홈 요약을 불러오는 중입니다.');
  });

  it('오류: 배너 + 요청 참조 + 다시 시도', async () => {
    const u = userEvent.setup({ delay: null });
    let fail = true;
    open(() => (fail ? problem(500, 'INTERNAL_ERROR') : ok(FULL)));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('홈 요약을 불러오지 못했습니다.');
    expect(alert.textContent).toContain('0123456789abcdef');
    fail = false;
    await u.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await ready();
  });

  it('401은 세션 만료 신호(로그인 모달)', async () => {
    const spy = vi.spyOn(session, 'notifySessionExpired').mockImplementation(() => {});
    open(() => problem(401, 'SESSION_EXPIRED'));
    await waitFor(() => expect(spy).toHaveBeenCalled());
  });
});
