// @vitest-environment jsdom
/**
 * P6 ERP 요청 상태 자동 갱신 — 훅(규칙 전부)과 견적·영업기회 화면(입력·초점 유지, 칩·안내). 가짜 타이머, 가짜 응답 계층.
 */
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_REQUEST_HEADER, createApiClient } from '../src/api/client';
import { onSessionExpired } from '../src/api/session';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { ERP_POLL_LIMIT_MS, ERP_TEXT, useErpStatusRefresh, type IntegrationSummary } from '../src/quotation-accept';
import { renderOpportunity } from './helpers/opportunityEnv';
import { QID, callsOf, cleanupAll, createQuotationServer, makeLine, renderQuotation } from './helpers/quotationEnv';
import { json, problem } from './helpers/fakeFetch';

type Status = IntegrationSummary['status'];
const summary = (status: Status, over: Partial<IntegrationSummary> = {}): IntegrationSummary => ({ requestId: 'req-1', status, actionCode: null, externalOrderRef: null, isMock: false, ...over });

let hidden = false;
beforeEach(() => {
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
});
afterEach(() => {
  cleanupAll();
  cleanup();
  vi.useRealTimers();
  delete (document as unknown as Record<string, unknown>).hidden;
});

const setHidden = (v: boolean) => {
  hidden = v;
  fireEvent(document, new Event('visibilitychange'));
};
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const mark = (h: HeadersInit | undefined) => new Headers(h).get(BACKGROUND_REQUEST_HEADER);

// ---------------------------------------------------------------- 훅

const KEY = ['quotations', 'detail', 'q1'] as const;

/** `replies`를 차례로 주고, 다 쓰면 마지막을 반복한다 */
function setup(initial: IntegrationSummary | null, replies: Array<Status | number> = ['PENDING'], opts: { strict?: boolean; headers?: Record<string, string>; sessionSignal?: boolean } = {}) {
  const calls: number[] = [];
  const marks: (string | null)[] = [];
  const signals: AbortSignal[] = [];
  const fetchFake = (async (_: RequestInfo | URL, init?: RequestInit) => {
    calls.push(Date.now());
    signals.push(init!.signal!);
    marks.push(mark(init!.headers));
    const r = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    if (typeof r === 'number') return problem(r, 'X', {}, opts.headers);
    return json({ version: 99, note: '서버의 다른 값', integration: summary(r) });
  }) as typeof fetch;
  // sessionSignal: 앱과 같은 기본 401 처리(session.ts 신호)
  const api = createApiClient({ fetch: fetchFake, ...(opts.sessionSignal ? {} : { onUnauthenticated: () => {} }) });
  const qc = new QueryClient();
  const seed = { data: { version: 3, note: '화면 값', integration: initial }, version: 3, etag: '"3"', traceId: null };
  qc.setQueryData(KEY, seed);
  const wrapper = ({ children }: { children: ReactNode }) => {
    const tree = <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    return opts.strict ? <StrictMode>{tree}</StrictMode> : tree;
  };
  const h = renderHook(
    () => {
      const q = useQuery<typeof seed>({ queryKey: KEY, queryFn: () => seed, enabled: false });
      return { data: q.data!.data, ...useErpStatusRefresh({ api, integration: q.data!.data.integration, queryKey: KEY, path: '/quotations/q1' }) };
    },
    { wrapper },
  );
  return { ...h, calls, marks, signals, qc, start: Date.now() };
}

describe('useErpStatusRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it.each(['SUCCEEDED', 'ACTION_REQUIRED'] as const)('끝난 상태(%s)·수락 전(null)은 조회하지 않는다', async (status) => {
    const a = setup(summary(status));
    const b = setup(null);
    await advance(ERP_POLL_LIMIT_MS * 2);
    expect(a.calls).toHaveLength(0);
    expect(b.calls).toHaveLength(0);
    expect(a.result.current.stopped).toBeNull();
  });

  it.each(['PENDING', 'PROCESSING', 'RETRYABLE_FAILURE'] as const)('끝나지 않은 상태(%s)는 3초 뒤 조회하고 간격이 늘어난다', async (status) => {
    const t = setup(summary(status), [status]);
    await advance(2999);
    expect(t.calls).toHaveLength(0);
    await advance(1);
    expect(t.calls).toHaveLength(1);
    await advance(120_000);
    expect(t.calls.map((c) => c - t.start).slice(0, 8)).toEqual([3000, 6000, 11_000, 16_000, 26_000, 41_000, 71_000, 101_000]);
  });

  it('끝난 상태로 바뀌면 멈추고, integration만 덮어쓴다(version·ETag·다른 값 유지)', async () => {
    const t = setup(summary('PENDING'), ['PROCESSING', 'ACTION_REQUIRED']);
    // 응답 본문 해석·TanStack 알림(setTimeout 0)까지 기다린다
    const until = (status: Status) => act(() => vi.waitFor(() => expect(t.result.current.data.integration?.status).toBe(status)));
    await advance(3000);
    await until('PROCESSING');
    expect(t.result.current.announcement).toBe('');
    await advance(3000);
    await until('ACTION_REQUIRED');
    expect(t.result.current.announcement).toBe('ERP 요청 상태가 조치 필요로 바뀌었습니다.');
    expect(t.result.current.data).toMatchObject({ version: 3, note: '화면 값' });
    expect(t.qc.getQueryData<{ etag: string }>(KEY)!.etag).toBe('"3"');
    await advance(ERP_POLL_LIMIT_MS * 2);
    expect(t.calls).toHaveLength(2);
    expect(t.result.current.stopped).toBeNull();
  });

  it('숨은 탭에서는 멈추고(진행 중 요청도 끊고), 다시 보이면 바로 1번 조회한 뒤 이어 간다', async () => {
    const t = setup(summary('PENDING'));
    await advance(3000);
    setHidden(true);
    await advance(ERP_POLL_LIMIT_MS * 3);
    expect(t.calls).toHaveLength(1);
    setHidden(false);
    await advance(0);
    expect(t.calls).toHaveLength(2);
    await advance(3000);
    expect(t.calls).toHaveLength(3);
    expect(t.result.current.stopped).toBeNull();
  });

  it('숨은 탭에서 연 화면은 보일 때까지 조회하지 않는다', async () => {
    hidden = true;
    const t = setup(summary('PENDING'));
    await advance(60_000);
    expect(t.calls).toHaveLength(0);
    setHidden(false);
    await advance(0);
    expect(t.calls).toHaveLength(1);
  });

  it('보이는 동안 10분이 지나면 멈추고, 수동 새로 고침은 바로 조회하고 다시 시작한다', async () => {
    const t = setup(summary('PENDING'));
    await advance(ERP_POLL_LIMIT_MS);
    expect(t.result.current.stopped).toBe('limit');
    const n = t.calls.length;
    await advance(ERP_POLL_LIMIT_MS);
    setHidden(true);
    setHidden(false);
    await advance(60_000);
    expect(t.calls).toHaveLength(n);
    act(() => t.result.current.resume());
    await advance(0);
    expect(t.calls).toHaveLength(n + 1);
    expect(t.result.current.stopped).toBeNull();
    await advance(3000);
    expect(t.calls).toHaveLength(n + 2);
  });

  it('주기 조회와 창 복귀 조회는 배경 요청, 수동 새로 고침의 조회만 아니다', async () => {
    const t = setup(summary('PENDING'));
    await advance(6000);
    setHidden(true);
    setHidden(false);
    await advance(0);
    await advance(3000);
    expect(t.marks).toEqual(['1', '1', '1', '1']);
    await advance(ERP_POLL_LIMIT_MS);
    const n = t.marks.length;
    act(() => t.result.current.resume());
    await advance(0);
    expect(t.marks.slice(n)).toEqual([null]);
    await advance(3000);
    setHidden(true);
    setHidden(false);
    await advance(0);
    expect(t.marks.slice(n)).toEqual([null, '1', '1']);
  });

  it.each(['주기 조회', '창 복귀 조회'])('%s의 401은 공통 세션 만료 신호를 낸다', async (kind) => {
    const expired = vi.fn();
    const off = onSessionExpired(expired);
    if (kind === '창 복귀 조회') hidden = true;
    const t = setup(summary('PENDING'), [401], { sessionSignal: true });
    if (kind === '창 복귀 조회') setHidden(false);
    await advance(kind === '주기 조회' ? 3000 : 0);
    await act(() => vi.waitFor(() => expect(expired).toHaveBeenCalledTimes(1)));
    expect(t.marks).toEqual(['1']);
    expect(t.result.current.stopped).toBe('error');
    off();
  });

  it.each([401, 403, 404])('%i는 한 번에 멈춘다', async (status) => {
    const t = setup(summary('PENDING'), [status]);
    await advance(ERP_POLL_LIMIT_MS);
    expect(t.calls).toHaveLength(1);
    expect(t.result.current.stopped).toBe('error');
  });

  it('5xx는 간격을 늘려 다시 하고 연속 3번이면 멈춘다', async () => {
    const t = setup(summary('PENDING'), [500]);
    await advance(ERP_POLL_LIMIT_MS);
    expect(t.calls.map((c) => c - t.start)).toEqual([3000, 9000, 29_000]);
    expect(t.result.current.stopped).toBe('error');
  });

  it('실패 뒤 성공하면 연속 실패 수가 초기화된다', async () => {
    const t = setup(summary('PENDING'), [500, 500, 'PENDING', 500, 500, 'PENDING']);
    await advance(200_000);
    expect(t.result.current.stopped).toBeNull();
    expect(t.calls.length).toBeGreaterThan(6);
  });

  it('429는 Retry-After보다 빨리 다시 하지 않는다', async () => {
    const t = setup(summary('PENDING'), [429, 'PENDING'], { headers: { 'Retry-After': '120' } });
    await advance(3000);
    await advance(119_999);
    expect(t.calls).toHaveLength(1);
    await advance(1);
    expect(t.calls).toHaveLength(2);
  });

  it('StrictMode 이중 실행에도 타이머는 하나, 언마운트하면 정리된다', async () => {
    const t = setup(summary('PENDING'), ['PENDING'], { strict: true });
    await advance(3000);
    expect(t.calls).toHaveLength(1);
    t.unmount();
    expect(t.signals[0]!.aborted).toBe(true);
    setHidden(false);
    await advance(ERP_POLL_LIMIT_MS);
    expect(t.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- 화면

describe('견적 화면', () => {
  /** 단건 GET에 연동 요약을 끼운다 — 상태는 `state.status`를 그때그때 읽는다 */
  function server(state: { status: Status; fail?: number }) {
    const base = createQuotationServer([{ revisionNo: 1, status: 'DRAFT', lines: [makeLine(1)] }]);
    const polls: number[] = [];
    const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname.replace('/api/v1', '');
      const single = path === `/quotations/${QID}` && (init?.method ?? 'GET') === 'GET';
      if (single) polls.push(Date.now());
      if (single && state.fail) return problem(state.fail, 'X');
      const res = await base.fetch(input, init);
      if (!single) return res;
      return json({ ...(await res.json()), integration: summary(state.status) }, 200, { ETag: res.headers.get('ETag')! });
    }) as typeof fetch;
    return { fetch: fetchFake, base, polls };
  }

  it('품목을 고치는 중에 상태가 바뀌어도 입력·초점은 그대로이고, 칩·배너만 바뀐다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const state = { status: 'PENDING' as Status };
    const s = server(state);
    renderQuotation(s, `/quotes/${QID}`);
    await waitFor(() => expect(document.querySelector('[data-slot="lines-edit"] input')).toBeTruthy());
    const input = document.querySelector<HTMLInputElement>('[data-slot="lines-edit"] tbody input')!;
    await user.clear(input);
    await user.type(input, '77');
    const typed = input.value;
    expect(document.activeElement).toBe(input);
    state.status = 'ACTION_REQUIRED';
    await advance(3500);
    await waitFor(() => expect(document.querySelector('[data-slot="erp-action-banner"]')).toBeTruthy());
    expect(document.querySelector('[data-chip="erp"]')?.getAttribute('data-erp-status')).toBe('ACTION_REQUIRED');
    expect(document.querySelector('[data-slot="lines-edit"] tbody input')).toBe(input);
    expect(input.value).toBe(typed);
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole('status').filter((e) => e.textContent === 'ERP 요청 상태가 조치 필요로 바뀌었습니다.')).toHaveLength(1);
    const after = s.polls.length;
    await advance(120_000);
    expect(s.polls).toHaveLength(after);
  });

  it('배경 요청 표시는 자동 조회에만: 화면 진입·저장·새로 고침 요청에는 없다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const state: { status: Status; fail?: number } = { status: 'PENDING' };
    const s = server(state);
    renderQuotation(s, `/quotes/${QID}`);
    await waitFor(() => expect(document.querySelector('[data-slot="lines-edit"] tbody input')).toBeTruthy());
    const marked = () => s.base.calls.filter((c) => c.headers.has(BACKGROUND_REQUEST_HEADER));
    expect(s.base.calls.length).toBeGreaterThan(0);
    expect(marked()).toHaveLength(0);

    await advance(3500);
    await waitFor(() => expect(marked().length).toBeGreaterThan(0));
    expect(marked().every((c) => c.method === 'GET' && c.path === `/quotations/${QID}`)).toBe(true);

    const input = document.querySelector<HTMLInputElement>('[data-slot="lines-edit"] tbody input')!;
    await user.clear(input);
    await user.type(input, '7');
    await user.click(screen.getByRole('button', { name: '임시 저장' }));
    await waitFor(() => expect(callsOf(s.base, 'PUT', /\/lines$/)).toHaveLength(1));
    expect(s.base.calls.filter((c) => c.method !== 'GET' && c.headers.has(BACKGROUND_REQUEST_HEADER))).toHaveLength(0);

    state.fail = 403;
    await advance(31_000);
    await waitFor(() => expect(document.querySelector('[data-slot="erp-stopped"]')).toBeTruthy());
    state.fail = undefined;
    state.status = 'SUCCEEDED';
    const before = s.base.calls.length;
    await user.click(screen.getByRole('button', { name: '새로고침' }));
    await waitFor(() => expect(document.querySelector('[data-chip="erp"]')?.getAttribute('data-erp-status')).toBe('SUCCEEDED'));
    const clicked = s.base.calls.slice(before);
    expect(clicked.length).toBeGreaterThan(0);
    expect(clicked.filter((c) => c.headers.has(BACKGROUND_REQUEST_HEADER))).toHaveLength(0);
  });

  it('조회가 거부되면 멈추고 안내 + 새로 고침, 누르면 다시 조회해 안내가 사라진다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const state: { status: Status; fail?: number } = { status: 'PENDING' };
    const s = server(state);
    renderQuotation(s, `/quotes/${QID}`);
    await waitFor(() => expect(document.querySelector('[data-chip="erp"]')).toBeTruthy());
    state.fail = 403;
    await advance(3500);
    await waitFor(() => expect(document.querySelector('[data-slot="erp-stopped"]')?.textContent).toBe(ERP_TEXT.stoppedError));
    state.fail = undefined;
    state.status = 'SUCCEEDED';
    await user.click(screen.getByRole('button', { name: '새로고침' }));
    await waitFor(() => expect(document.querySelector('[data-chip="erp"]')?.getAttribute('data-erp-status')).toBe('SUCCEEDED'));
    expect(document.querySelector('[data-slot="erp-stopped"]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-slot="erp-live"]'));
  });
});

describe('영업기회 상세', () => {
  it('같은 훅: 관련 패널의 칩이 바뀌고, 화면을 떠나면 조회가 멈춘다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const state = { status: 'PENDING' as Status };
    const polls: string[] = [];
    const base = createFakeOpportunityServer({ role: 'rep' });
    let id = '';
    const fake = {
      ...base,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), 'http://x').pathname.replace('/api/v1', '');
        if (path === '/quotations') {
          const item = { id: 'q1', quoteNumber: 'Q-0098', latestRevisionNo: 1, effectiveStatus: 'ACCEPTED', validUntil: '2026-12-31', currency: 'KRW', latestSubtotal: '1000', latestGrandTotal: '1100' };
          return json({ items: [item], page: 1, pageSize: 5, total: 1 });
        }
        const res = await base.fetch(input, init);
        if (path !== `/opportunities/${id}` || (init?.method ?? 'GET') !== 'GET') return res;
        polls.push(path);
        const body = await res.json();
        return json({ ...body, integration: summary(state.status), relatedCounts: { ...body.relatedCounts, quotations: 1 } }, 200, { ETag: res.headers.get('ETag')! });
      }) as typeof fetch,
    };
    const list = await (await base.fetch('/api/v1/opportunities?page=1&pageSize=1')).json();
    id = list.items[0].id;
    const t = renderOpportunity(`/opportunities/${id}`, { server: fake });
    await waitFor(() => expect(document.querySelector('[data-chip="erp"]')).toBeTruthy());
    state.status = 'RETRYABLE_FAILURE';
    await advance(3500);
    await waitFor(() => expect(document.querySelector('[data-chip="erp"]')?.getAttribute('data-erp-status')).toBe('RETRYABLE_FAILURE'));
    t.unmount();
    const n = polls.length;
    await advance(ERP_POLL_LIMIT_MS);
    expect(polls).toHaveLength(n);
  });
});
