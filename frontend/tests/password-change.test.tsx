// @vitest-environment jsdom
/**
 * P4-C-FE 첫 로그인 비밀번호 변경 강제 — 진입 차단(부트스트랩·로그인·직접 주소), 변경 화면, 제출(204 → 서버 재조회 → 원래 화면),
 * 422 다중 필드, 확인 칸 불일치, 이중 제출, 로그아웃, 일반 화면의 403 PASSWORD_CHANGE_REQUIRED 안전망, 비밀번호가 남지 않음.
 * 네트워크는 fetch 대역(백엔드 없음). 실서버 대조는 Backend 최종 HEAD 뒤.
 * 비밀번호는 전부 가상 값이다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, createQueryClient, setCsrfToken } from '../src/api';
import type { MeOut } from '../src/api/generated';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { PASSWORD_CHANGE_TEXT } from '../src/auth/PasswordChangePage';
import { MIN, advance, fakeClock } from './helpers/expiryEnv';
import { fakeFetch, json, problem, type Recorded } from './helpers/fakeFetch';
import { SESSION } from './helpers/session';
import { grantsFor } from './helpers/permissionTable';

const OLD_PW = 'old-virtual-pw-0001';
const NEW_PW = 'new-virtual-pw-0002';

function meOf(mustChangePassword: boolean): MeOut {
  return {
    user: { id: 'user-1', email: 'new.user@example.invalid', displayName: '새 사용자' },
    company: { id: '0192a8f0-0000-7000-8000-000000000001', name: '테스트 기업' },
    roles: ['SALES_REP'],
    roleRefs: [{ code: 'SALES_REP', name: '영업 담당자' }],
    permissions: grantsFor('SALES_REP'),
    session: SESSION,
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [{ stageKey: 'PROSPECT', label: '발굴', category: 'OPEN', allowsQuoteSend: false, sortOrder: 10 }],
    csrfToken: 'csrf-pw',
    mustChangePassword,
  };
}

/** 서버 대역: 상태(mustChange·로그인 여부)를 들고 있고, 플래그가 켜져 있으면 허용 경로 밖은 403 PASSWORD_CHANGE_REQUIRED */
function fakeServer(opts: { mustChange: boolean; authenticated?: boolean }) {
  const s = { mustChange: opts.mustChange, authenticated: opts.authenticated ?? true, passwordReply: null as null | (() => Response), remaining: SESSION.idleRemainingSeconds };
  const handler = (req: Recorded): Response => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p.endsWith('/auth/login')) {
      s.authenticated = true;
      return json(meOf(s.mustChange));
    }
    if (!s.authenticated && !p.endsWith('/auth/logout')) return problem(401, 'UNAUTHENTICATED', { detail: '인증이 필요합니다.' });
    if (p.endsWith('/auth/me')) return json({ ...meOf(s.mustChange), session: { ...SESSION, idleRemainingSeconds: s.remaining } });
    if (p.endsWith('/auth/logout')) {
      s.authenticated = false;
      return new Response(null, { status: 204 });
    }
    if (p.endsWith('/auth/password')) {
      if (s.passwordReply) return s.passwordReply();
      s.mustChange = false;
      return new Response(null, { status: 204 });
    }
    if (s.mustChange) return problem(403, 'PASSWORD_CHANGE_REQUIRED', { detail: '비밀번호를 먼저 바꿔야 합니다.' });
    if (p.endsWith('/home/summary')) {
      const area = { available: true, count: 0, items: [] };
      return json({ asOf: '2026-12-25T03:00:00Z', asOfDate: '2026-12-25', timezone: 'Asia/Seoul', limit: 5, today: area, overdue: area, pendingApproval: area, actionRequired: area });
    }
    return json({ items: [], page: 1, pageSize: 50, total: 0 });
  };
  return { s, handler };
}

function ProbeScreen() {
  const [result, setResult] = useState('');
  return (
    <div>
      <button type="button" onClick={() => api.get('/probe').then(() => setResult('성공'), (e: { code?: string | null }) => setResult(`실패 ${e.code ?? ''}`))}>
        요청 보내기
      </button>
      <output>{result}</output>
    </div>
  );
}
const probeRoute: RouteObject = { path: 'probe-screen', Component: ProbeScreen, handle: { title: '프로브' } };

function setup(path: string, srv: ReturnType<typeof fakeServer>) {
  const f = fakeFetch(srv.handler);
  vi.stubGlobal('fetch', f.fetch);
  const router = createMemoryRouter(buildRoutes([], [probeRoute]), { initialEntries: [path] });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { router, calls: f.calls };
}

const pathOf = (r: Recorded) => new URL(r.url, 'http://x').pathname;
const apiPaths = (calls: Recorded[]) => calls.map((c) => `${c.method} ${pathOf(c).replace('/api/v1', '')}`);
const field = (re: RegExp) => screen.getByLabelText(re) as HTMLInputElement;
const submitBtn = () => screen.getByRole('button', { name: '비밀번호 변경' }) as HTMLButtonElement;
const changeCalls = (calls: Recorded[]) => calls.filter((c) => pathOf(c).endsWith('/auth/password'));

async function fillAll(user: ReturnType<typeof userEvent.setup>, current = OLD_PW, next = NEW_PW, confirm = next) {
  await user.type(field(/^현재 비밀번호/), current);
  await user.type(field(/^새 비밀번호(?! 확인)/), next);
  await user.type(field(/새 비밀번호 확인/), confirm);
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  setCsrfToken(null);
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('진입 차단', () => {
  it('mustChangePassword=true: 어떤 주소로 들어와도 셸 없이 변경 화면, 업무 API는 부르지 않는다(/auth/me뿐)', async () => {
    for (const start of ['/', '/accounts?q=a', '/probe-screen']) {
      const srv = fakeServer({ mustChange: true });
      const { router, calls } = setup(start, srv);
      expect(await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title })).toBeTruthy();
      expect(router.state.location.pathname).toBe('/password-change');
      expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
      expect(document.querySelector('[data-testid="app-shell"]')).toBeNull();
      expect(apiPaths(calls)).toEqual(['GET /auth/me']);
      cleanup();
    }
  });

  it('새로 고침(부트스트랩 다시)에도 같다 — 변경 화면 주소를 직접 열어도 mustChange면 그대로', async () => {
    const { router } = setup('/password-change', fakeServer({ mustChange: true }));
    expect(await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/password-change');
  });

  it('mustChangePassword=false: 기존과 같다 — 셸이 뜨고, 변경 화면 주소를 열면 홈으로 돌려보낸다', async () => {
    const { router, calls } = setup('/password-change', fakeServer({ mustChange: false }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(await screen.findByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: PASSWORD_CHANGE_TEXT.title })).toBeNull();
    expect(apiPaths(calls)[0]).toBe('GET /auth/me');
  });

  it('미인증이면 변경 화면 주소도 로그인으로', async () => {
    const { router } = setup('/password-change', fakeServer({ mustChange: true, authenticated: false }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('로그인 응답이 mustChangePassword=true면 변경 화면으로(원래 가려던 경로는 보존), 업무 API 없음', async () => {
    const user = userEvent.setup();
    const { router, calls } = setup('/accounts', fakeServer({ mustChange: true, authenticated: false }));
    await screen.findByRole('heading', { name: '로그인' });
    await user.type(screen.getByLabelText(/이메일/), 'new.user@example.invalid');
    await user.type(screen.getByLabelText(/비밀번호/), OLD_PW);
    await user.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/password-change');
    expect((router.state.location.state as { from?: string }).from).toBe('/accounts');
    expect(apiPaths(calls).filter((p) => !p.includes('/auth/'))).toEqual([]);
  });
});

describe('변경 화면', () => {
  it('구성: 이유 한 줄·현재/새/확인 칸(가려짐·autocomplete)·주 버튼·로그아웃, 초점은 현재 비밀번호', async () => {
    setup('/', fakeServer({ mustChange: true }));
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    expect(document.querySelector('[data-slot="password-change-why"]')?.textContent).toBe(PASSWORD_CHANGE_TEXT.why);
    const cur = field(/^현재 비밀번호/);
    const next = field(/^새 비밀번호(?! 확인)/);
    const conf = field(/새 비밀번호 확인/);
    for (const el of [cur, next, conf]) expect(el.type).toBe('password');
    expect(cur.autocomplete).toBe('current-password');
    expect(next.autocomplete).toBe('new-password');
    expect(conf.autocomplete).toBe('new-password');
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy();
    expect(submitBtn().disabled).toBe(true); // 필수가 비었다
    await waitFor(() => expect(document.activeElement).toBe(cur));
    expect(document.body.textContent).not.toMatch(/[*#`]{2}/); // 화면 문구에 마크다운 기호 없음
  });

  it('확인 칸 불일치는 화면에서 막는다: 요청 없이 확인 칸 아래 안내·초점', async () => {
    const user = userEvent.setup();
    const { calls } = setup('/', fakeServer({ mustChange: true }));
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user, OLD_PW, NEW_PW, `${NEW_PW}x`);
    await user.click(submitBtn());
    expect(await screen.findByText(PASSWORD_CHANGE_TEXT.mismatch)).toBeTruthy();
    expect(changeCalls(calls)).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(field(/새 비밀번호 확인/)));
    expect(field(/^현재 비밀번호/).value).toBe(OLD_PW); // 입력 유지
  });

  it('성공: 본문·CSRF(If-Match·멱등 키 없음) → /auth/me 재조회 → 원래 화면 + 성공 알림, 변경 화면은 사라진다', async () => {
    const user = userEvent.setup();
    const { router, calls } = setup('/probe-screen?x=1', fakeServer({ mustChange: true }));
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    await waitFor(() => expect(router.state.location.pathname).toBe('/probe-screen'));
    expect(router.state.location.search).toBe('?x=1');
    const c = changeCalls(calls);
    expect(c).toHaveLength(1);
    expect(c[0]!.method).toBe('POST');
    expect(JSON.parse(c[0]!.body!)).toEqual({ currentPassword: OLD_PW, newPassword: NEW_PW });
    expect(c[0]!.headers.get('X-CSRF-Token')).toBe('csrf-pw');
    expect(c[0]!.headers.get('If-Match')).toBeNull();
    expect(c[0]!.headers.get('Idempotency-Key')).toBeNull();
    // 204 뒤 서버 응답으로 갱신: 변경 요청 다음에 /auth/me가 한 번 더
    const seq = apiPaths(calls);
    expect(seq.slice(seq.indexOf('POST /auth/password'))).toEqual(['POST /auth/password', 'GET /auth/me']);
    expect(await screen.findByText(PASSWORD_CHANGE_TEXT.done)).toBeTruthy();
    expect(screen.queryByLabelText(/현재 비밀번호/)).toBeNull();
    expect(document.body.innerHTML).not.toContain(NEW_PW);
  });

  it('원래 경로가 없으면(로그인 뒤 바로) 홈으로', async () => {
    const user = userEvent.setup();
    const { router } = setup('/', fakeServer({ mustChange: true }));
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(await screen.findByRole('navigation', { name: '주 메뉴' })).toBeTruthy();
  });

  it('이중 제출 방지: 버튼 연타·Enter 연타에도 변경 요청은 한 번', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const base = srv.handler;
    const f = fakeFetch(async (req) => {
      if (pathOf(req).endsWith('/auth/password')) await gate;
      return base(req);
    });
    vi.stubGlobal('fetch', f.fetch);
    const router = createMemoryRouter(buildRoutes([], [probeRoute]), { initialEntries: ['/'] });
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.dblClick(submitBtn());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(changeCalls(f.calls)).toHaveLength(1));
    expect((screen.getByRole('button', { name: /변경 중/ }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(changeCalls(f.calls)).toHaveLength(1);
  });
});

describe('오류', () => {
  it('422 다중 필드: 한 번에 필드 아래, 입력 유지, 첫 오류 칸(현재 비밀번호)으로 초점, 화면은 그대로', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () =>
      problem(422, 'VALIDATION_ERROR', {
        detail: '입력을 확인해 주세요.',
        errors: [
          { field: 'currentPassword', code: 'INVALID_VALUE', message: '현재 비밀번호가 올바르지 않습니다.' },
          { field: 'newPassword', code: 'INVALID_VALUE', message: '새 비밀번호는 현재 비밀번호와 달라야 합니다.' },
        ],
      });
    const { router, calls } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    const e1 = await screen.findByText('현재 비밀번호가 올바르지 않습니다.');
    const e2 = await screen.findByText('새 비밀번호는 현재 비밀번호와 달라야 합니다.');
    expect(e1.closest('[data-field="currentPassword"]')).toBeTruthy();
    expect(e2.closest('[data-field="newPassword"]')).toBeTruthy();
    expect(screen.getByText('2개 항목을 확인해주세요.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/password-change');
    expect(field(/^현재 비밀번호/).value).toBe(OLD_PW);
    expect(field(/^새 비밀번호(?! 확인)/).value).toBe(NEW_PW);
    await waitFor(() => expect(document.activeElement).toBe(field(/^현재 비밀번호/)));
    expect(apiPaths(calls).filter((p) => p === 'GET /auth/me')).toHaveLength(1); // 실패 뒤 재조회 없음
  });

  it('401(세션 만료): 인증 상태를 다시 읽어 로그인으로, 입력 칸은 비워진다', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () => {
      srv.s.authenticated = false;
      return problem(401, 'SESSION_EXPIRED', { detail: '세션이 만료되었습니다.' });
    };
    const { router } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('429 등 서버가 거절한 그 밖의 실패: 비밀번호 칸을 비우고(로그인 화면과 같음) 배너로 알린다', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () => problem(429, 'RATE_LIMITED', { detail: '요청이 많습니다.' }, { 'Retry-After': '5' });
    setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => expect(field(/^현재 비밀번호/).value).toBe(''));
    expect(field(/^새 비밀번호(?! 확인)/).value).toBe('');
    expect(field(/새 비밀번호 확인/).value).toBe('');
  });

  it('429 ACCOUNT_LOCKED: 그 자리에서 변경 잠금 문구 하나만(전역 문구·로그인 잠금 문구 없음), 남은 시간, 입력 비움, 초점은 배너, 세션·화면 유지', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () => problem(429, 'ACCOUNT_LOCKED', { detail: PASSWORD_CHANGE_TEXT.locked, nextAction: 'RETRY_LATER' }, { 'Retry-After': '45' });
    const { router, calls } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(PASSWORD_CHANGE_TEXT.locked);
    expect(document.body.textContent).not.toContain('요청이 많습니다');
    expect(document.body.textContent).not.toContain('로그인 시도');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(document.querySelector('[data-slot="login-retry"]')!.textContent).toBe('45초 후 다시 시도할 수 있습니다.');
    expect(router.state.location.pathname).toBe('/password-change');
    expect(apiPaths(calls).filter((p) => p === 'GET /auth/me')).toHaveLength(1); // 세션 재조회·로그인 이동 없음
    await waitFor(() => expect(field(/^현재 비밀번호/).value).toBe(''));
    expect(field(/^새 비밀번호(?! 확인)/).value).toBe('');
    expect(field(/새 비밀번호 확인/).value).toBe('');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(document.body.textContent).not.toContain(OLD_PW);
  });

  it('429 RATE_LIMITED(일반 속도 제한): 전역 문구 + 남은 시간, 화면 유지', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () => problem(429, 'RATE_LIMITED', { detail: '요청이 많습니다.' }, { 'Retry-After': '30' });
    const { router } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('요청이 많습니다. 잠시 후 다시 시도하세요.');
    expect(alert.textContent).not.toContain(PASSWORD_CHANGE_TEXT.locked);
    expect(document.querySelector('[data-slot="login-retry"]')!.textContent).toBe('30초 후 다시 시도할 수 있습니다.');
    expect(router.state.location.pathname).toBe('/password-change');
  });

  it('429 잠금 동안 로그아웃 가능, 남은 시간이 줄어 0이 되면 안내가 바뀌고 다시 제출하면 성공한다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const srv = fakeServer({ mustChange: true });
      srv.s.passwordReply = () => problem(429, 'ACCOUNT_LOCKED', { detail: PASSWORD_CHANGE_TEXT.locked }, { 'Retry-After': '3' });
      const { router } = setup('/', srv);
      await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
      await fillAll(user);
      await user.click(submitBtn());
      const retry = () => document.querySelector('[data-slot="login-retry"]')!.textContent;
      await waitFor(() => expect(retry()).toBe('3초 후 다시 시도할 수 있습니다.'));
      expect((screen.getByRole('button', { name: '로그아웃' }) as HTMLButtonElement).disabled).toBe(false);
      await act(async () => void vi.advanceTimersByTime(3500));
      expect(retry()).toBe('지금 다시 시도할 수 있습니다.');
      srv.s.passwordReply = null; // 잠금 해제 — 서버는 이제 204
      await fillAll(user);
      await user.click(submitBtn());
      await waitFor(() => expect(router.state.location.pathname).toBe('/'));
      expect(screen.queryByRole('heading', { name: PASSWORD_CHANGE_TEXT.title })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('429 잠금 중에도 로그아웃 출구가 동작한다', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () => problem(429, 'ACCOUNT_LOCKED', { detail: PASSWORD_CHANGE_TEXT.locked }, { 'Retry-After': '40' });
    const { router, calls } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(apiPaths(calls)).toContain('POST /auth/logout');
  });

  it('204 뒤 /auth/me 재조회가 실패하면 완료로 보지 않고 다시 확인을 권한다', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    let meFails = false;
    const base = srv.handler;
    const f = fakeFetch((req) => {
      if (pathOf(req).endsWith('/auth/password')) meFails = true;
      if (meFails && pathOf(req).endsWith('/auth/me')) return problem(500, 'INTERNAL_ERROR');
      return base(req);
    });
    vi.stubGlobal('fetch', f.fetch);
    const router = createMemoryRouter(buildRoutes([], [probeRoute]), { initialEntries: ['/'] });
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    expect(await screen.findByText(PASSWORD_CHANGE_TEXT.refreshFailed)).toBeTruthy();
    expect(router.state.location.pathname).toBe('/password-change');
    meFails = false;
    await user.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('로그아웃', () => {
  it('막힌 사용자의 출구: 로그아웃 → 서버 세션 종료 요청 → 로그인 화면', async () => {
    const user = userEvent.setup();
    const { router, calls } = setup('/', fakeServer({ mustChange: true }));
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(apiPaths(calls)).toContain('POST /auth/logout');
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeTruthy();
  });
});

describe('안전망 — 일반 화면의 403 PASSWORD_CHANGE_REQUIRED', () => {
  it('다른 탭·CLI로 플래그가 켜진 뒤 요청이 403이면 인증 상태를 다시 읽어 변경 화면으로 보낸다', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: false });
    const { router, calls } = setup('/probe-screen', srv);
    await user.click(await screen.findByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(document.querySelector('output')!.textContent).toBe('성공'));
    // 이제 서버에서 플래그가 켜졌다
    srv.s.mustChange = true;
    const meBefore = apiPaths(calls).filter((p) => p === 'GET /auth/me').length;
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    expect(await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/password-change');
    expect((router.state.location.state as { from?: string }).from).toBe('/probe-screen');
    expect(apiPaths(calls).filter((p) => p === 'GET /auth/me').length).toBe(meBefore + 1);
    expect(screen.queryByRole('navigation', { name: '주 메뉴' })).toBeNull();
  });

  it('플래그가 안 켜졌으면(다른 이유의 403) 화면은 그대로 둔다', async () => {
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: false });
    const f = fakeFetch((req) => (pathOf(req).endsWith('/probe') ? problem(403, 'PASSWORD_CHANGE_REQUIRED', { detail: 'x' }) : srv.handler(req)));
    vi.stubGlobal('fetch', f.fetch);
    const router = createMemoryRouter(buildRoutes([], [probeRoute]), { initialEntries: ['/probe-screen'] });
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(document.querySelector('output')!.textContent).toBe('실패 PASSWORD_CHANGE_REQUIRED'));
    // /auth/me를 다시 읽었지만 서버 플래그가 꺼져 있으니 화면은 그대로(서버 응답이 판단한다)
    await waitFor(() => expect(f.calls.filter((c) => pathOf(c).endsWith('/auth/me')).length).toBe(2));
    expect(router.state.location.pathname).toBe('/probe-screen');
  });
});

describe('비밀번호가 남지 않는다', () => {
  it('성공·실패 모두 저장소·URL·콘솔에 없다', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const user = userEvent.setup();
    const srv = fakeServer({ mustChange: true });
    srv.s.passwordReply = () => problem(422, 'VALIDATION_ERROR', { errors: [{ field: 'currentPassword', code: 'INVALID_VALUE', message: '현재 비밀번호가 올바르지 않습니다.' }] });
    const { router } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await user.click(submitBtn());
    await screen.findByText('현재 비밀번호가 올바르지 않습니다.');
    srv.s.passwordReply = null;
    await user.click(submitBtn());
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    const all = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + router.state.location.pathname + router.state.location.search + router.state.location.hash + JSON.stringify(router.state.location.state);
    for (const pw of [OLD_PW, NEW_PW]) {
      expect(all).not.toContain(pw);
      for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(pw);
      expect(document.body.innerHTML).not.toContain(pw);
    }
  });
});

describe('자동 만료 (P7 §2) — 이 화면은 가리고 로그인 창을 띄우는 대상이 아니다', () => {
  afterEach(() => vi.useRealTimers());

  it('남은 시간이 끝나면 제출 없이 /login으로(replace), 입력한 비밀번호는 어디에도 남지 않는다', async () => {
    fakeClock();
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const srv = fakeServer({ mustChange: true });
    srv.s.remaining = 600;
    const { router, calls } = setup('/', srv);
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    await fillAll(user);
    await advance(9 * MIN);
    expect(router.state.location.pathname).toBe('/password-change');
    srv.s.authenticated = false; // 서버에서도 유휴 만료
    await advance(MIN + 5_000);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(changeCalls(calls)).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([...document.querySelectorAll('input')].map((i) => i.value).filter((v) => v === OLD_PW || v === NEW_PW)).toEqual([]);
    expect(document.body.innerHTML).not.toContain(OLD_PW);
    expect(JSON.stringify([router.state.location, { ...localStorage }, { ...sessionStorage }])).not.toContain('virtual-pw');
    await act(async () => {
      await router.navigate(-1);
    });
    expect(router.state.location.pathname).toBe('/login');

    // 다시 로그인하면 변경 화면은 빈 칸으로 새로 열린다
    await user.type(screen.getByLabelText(/^이메일/), 'new.user@example.invalid');
    await user.type(screen.getByLabelText(/^비밀번호/), OLD_PW);
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await screen.findByRole('heading', { name: PASSWORD_CHANGE_TEXT.title });
    expect([field(/^현재 비밀번호/).value, field(/^새 비밀번호(?! 확인)/).value, field(/새 비밀번호 확인/).value]).toEqual(['', '', '']);
  });
});
