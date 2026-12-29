// @vitest-environment jsdom
/**
 * FE-04 로그인·세션·권한 메뉴 — 부트스트랩(인증됨·미인증·실패), 역할별 메뉴(문서 권한표에서 만든 `/auth/me` 응답),
 * 로그인 성공·실패·잠금·429, 세션 만료 모달(입력 유지), 로그아웃(캐시 정리).
 * 네트워크는 fetch 대역(백엔드 없음). 실제 백엔드 대조는 tests/live-backend.test.ts(ci.sh live).
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, createQueryClient, setCsrfToken } from '../src/api';
import type { MeOut } from '../src/api/generated';
import { flattenMenu, visibleMenu } from '../src/app/menu';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { safeReturnPath } from '../src/auth/LoginPage';
import { formatRemaining, loginNotice, LOGIN_TEXT } from '../src/auth/loginForm';
import { initialsOf, sessionFromMe } from '../src/auth/me';
import { accessLevelOf, ROLE_LABEL, type RoleKey } from '../src/auth/user';
import { HOME_LIMIT, HOME_RESOURCE } from '../src/home/api';
import { PERMISSION_REFRESH_FAILED } from '../src/shell/AppShell';
import { fakeFetch, json, problem, type Recorded } from './helpers/fakeFetch';
import { SESSION } from './helpers/session';
import { ROLES, grantsFor } from './helpers/permissionTable';

// ---------------------------------------------------------------- 응답 만들기

const COMPANY = { id: '0192a8f0-0000-7000-8000-000000000001', name: '테스트 기업' };
const NAMES: Record<RoleKey, string> = { SALES_REP: '지은솔', SALES_MANAGER: '한도윤', ADMIN: '서하린', INTEGRATION_OPERATOR: '문재희' };

function meFor(role: RoleKey, csrf = 'csrf-1', userId = `user-${role}`): MeOut {
  return {
    user: { id: userId, email: `${role.toLowerCase()}@example.invalid`, displayName: NAMES[role] },
    company: COMPANY,
    roles: [role],
    roleRefs: [{ code: role, name: ROLE_LABEL[role] }],
    permissions: grantsFor(role),
    session: SESSION,
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [
      { stageKey: 'PROPOSAL', label: '제안', category: 'OPEN', allowsQuoteSend: true, sortOrder: 20 },
      { stageKey: 'PROSPECT', label: '발굴', category: 'OPEN', allowsQuoteSend: false, sortOrder: 10 },
    ],
    csrfToken: csrf,
    mustChangePassword: false,
  };
}

const LABELS: Record<RoleKey, string[]> = {
  SALES_REP: ['홈', '대시보드', 'Lead', '영업기회', '고객사', '담당자', 'Task', '활동 기록', '견적 목록', '상품'],
  SALES_MANAGER: ['홈', '대시보드', 'Lead', '영업기회', '고객사', '담당자', 'Task', '활동 기록', '견적 목록', '승인함', '상품'],
  ADMIN: ['고객사', '담당자', '상품', '사용자', '역할·권한', '기업 설정', '공통 코드', '파이프라인 단계', 'Audit Log'],
  INTEGRATION_OPERATOR: ['홈', '상품', 'ERP 연동 요청', 'ERP 매핑 점검'],
};

const LOCK_DETAIL = '로그인 시도가 많아 잠시 잠겼습니다.';
const unauth = (code = 'UNAUTHENTICATED') => problem(401, code, { detail: code === 'SESSION_EXPIRED' ? '세션이 만료되었습니다.' : '인증이 필요합니다.' });

// ---------------------------------------------------------------- 하네스

let qc: QueryClient;

/** 테스트용 화면: 입력칸 + 보호된 요청 버튼(`/probe`). 개발 셸 경로 자리에 끼워 넣는다 */
function ProbeScreen() {
  const [text, setText] = useState('');
  const [result, setResult] = useState('');
  return (
    <div>
      <label>
        메모
        <textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button
        type="button"
        onClick={() => {
          api.get('/probe').then(
            () => setResult('성공'),
            (e: { code?: string | null }) => setResult(`실패 ${e.code ?? ''}`),
          );
        }}
      >
        요청 보내기
      </button>
      <output>{result}</output>
    </div>
  );
}

const probeRoute: RouteObject = { path: 'probe-screen', Component: ProbeScreen, handle: { title: '프로브' } };

function setup(path: string, handler: (req: Recorded) => Response | Promise<Response>) {
  const f = fakeFetch(handler);
  vi.stubGlobal('fetch', f.fetch);
  qc = createQueryClient();
  const router = createMemoryRouter(buildRoutes([], [probeRoute]), { initialEntries: [path] });
  const utils = render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { router, calls: f.calls, ...utils };
}

const path = (r: Recorded) => new URL(r.url, 'http://x').pathname;
const nav = () => screen.getByRole('navigation', { name: '주 메뉴' });
const navLabels = () => within(nav()).queryAllByRole('link', { hidden: true }).map((a) => a.getAttribute('aria-label'));
const probeOutput = () => document.querySelector('output')!.textContent;

beforeEach(() => {
  // 탭의 주인(사용자 id)이 시험 사이에 남으면 다음 시험의 로그인이 "다른 사용자"가 된다
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  setCsrfToken(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function typeLogin(user: ReturnType<typeof userEvent.setup>, email: string, password: string) {
  await user.type(screen.getByLabelText(/이메일/), email);
  await user.type(screen.getByLabelText(/비밀번호/), password);
}

// ---------------------------------------------------------------- 단위

describe('me.ts — /auth/me → 화면용 세션', () => {
  it('권한: FULL 행만 메뉴·화면 권한이 되고, 전체 행은 grants에 남는다(영업 담당자 O + S 두 행)', () => {
    const s = sessionFromMe(meFor('SALES_REP'));
    expect(s.user.permissions).toContain('account.read');
    expect(s.user.grants!.filter((g) => g.permission === 'account.read')).toEqual([
      { permission: 'account.read', scope: 'OWN', accessLevel: 'FULL' },
      { permission: 'account.read', scope: 'COMPANY', accessLevel: 'SUMMARY' },
    ]);
    expect(accessLevelOf(s.user, 'account.read')).toBe('FULL');
    const op = sessionFromMe(meFor('INTEGRATION_OPERATOR'));
    expect(op.user.permissions).not.toContain('account.read'); // 요약(SUMMARY)뿐
    expect(accessLevelOf(op.user, 'account.read')).toBe('SUMMARY');
    expect(accessLevelOf(op.user, 'lead.read')).toBeNull();
  });

  it('기업·설정·단계(sortOrder 순)·CSRF 토큰·이메일을 그대로 싣는다', () => {
    const s = sessionFromMe(meFor('ADMIN', 'tok-9'));
    expect(s.user).toMatchObject({ name: '서하린', initials: '하린', email: 'admin@example.invalid', companyName: '테스트 기업', roles: ['ADMIN'] });
    expect(s.settings).toEqual({ baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' });
    expect(s.stages.map((x) => x.stageKey)).toEqual(['PROSPECT', 'PROPOSAL']);
    expect(s.csrfToken).toBe('tok-9');
  });

  it('아바타 글자: 한글은 성을 뺀 두 글자, 그 밖은 앞 두 글자', () => {
    expect(initialsOf('지은솔')).toBe('은솔');
    expect(initialsOf('김수')).toBe('김수');
    expect(initialsOf('Kim Lee')).toBe('KI');
    expect(initialsOf('  ')).toBe('?');
  });
});

describe('역할별 메뉴 — 문서 권한표(§3.2)에서 만든 /auth/me 응답', () => {
  for (const role of ROLES) {
    it(`${role}: 메뉴 ${LABELS[role].length}개`, () => {
      const labels = flattenMenu(visibleMenu(sessionFromMe(meFor(role)).user)).map((l) => l.label);
      expect(labels).toEqual(LABELS[role]);
    });
  }
  it('상품 메뉴는 연동 운영자에게도 보인다(읽기 전용, PM 결정)', () => {
    expect(flattenMenu(visibleMenu(sessionFromMe(meFor('INTEGRATION_OPERATOR')).user)).map((l) => l.label)).toContain('상품');
  });
});

describe('로그인 안내 문구', () => {
  const err = (res: Response) => import('../src/api').then(async ({ errorFromResponse }) => errorFromResponse(res, { method: 'POST', url: '/api/v1/auth/login' }));

  it('401은 이유를 구분하지 않는 한 문장', async () => {
    expect(loginNotice(await err(unauth())).message).toBe(LOGIN_TEXT.badCredentials);
  });
  it('429 잠금: 잠금 문구 + 서버가 준 남은 초(단계의 횟수·시간은 문구에 없다)', async () => {
    const n = loginNotice(await err(problem(429, 'ACCOUNT_LOCKED', { detail: LOCK_DETAIL }, { 'Retry-After': '45' })));
    expect(n).toMatchObject({ kind: 'locked', retryAfterSeconds: 45 });
    expect(n.message).toBe(LOGIN_TEXT.locked);
    expect(LOGIN_TEXT.locked + LOGIN_TEXT.tooManyRequests).not.toMatch(/(5|10|15|20)회|(?<!\d)(1|5|15)분/);
  });
  it('429 IP 제한: 요청이 많습니다', async () => {
    const n = loginNotice(await err(problem(429, 'RATE_LIMITED', { detail: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { 'Retry-After': '7' })));
    expect(n).toMatchObject({ kind: 'tooManyRequests', retryAfterSeconds: 7, message: '요청이 많습니다. 잠시 후 다시 시도하세요.' });
  });
  it('알 수 없는 429 코드: 깨지지 않고 IP 제한 문구', async () => {
    expect(loginNotice(await err(problem(429, 'SOMETHING_NEW', { detail: 'x' }, { 'Retry-After': '5' })))).toMatchObject({ kind: 'tooManyRequests', retryAfterSeconds: 5 });
  });
  it('Retry-After가 없거나 숫자가 아니면 남은 시간 없음', async () => {
    expect(loginNotice(await err(problem(429, 'ACCOUNT_LOCKED', { detail: LOCK_DETAIL }))).retryAfterSeconds).toBeNull();
    expect(loginNotice(await err(problem(429, 'ACCOUNT_LOCKED', { detail: LOCK_DETAIL }, { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }))).retryAfterSeconds).toBeNull();
  });
  it('남은 시간 표기', () => {
    expect(formatRemaining(45)).toBe('45초');
    expect(formatRemaining(60)).toBe('1분');
    expect(formatRemaining(95)).toBe('1분 35초');
    expect(formatRemaining(0)).toBe('0초');
  });
});

describe('로그인 뒤 돌아갈 경로', () => {
  it('앱 안 경로만 받는다', () => {
    expect(safeReturnPath('/accounts?x=1#r=2')).toBe('/accounts?x=1#r=2');
    expect(safeReturnPath('//evil.example')).toBe('/');
    expect(safeReturnPath('/\\evil.example')).toBe('/');
    expect(safeReturnPath('https://evil.example')).toBe('/');
    expect(safeReturnPath('/login')).toBe('/');
    expect(safeReturnPath('/login?x')).toBe('/');
    expect(safeReturnPath(undefined)).toBe('/');
    expect(safeReturnPath(42)).toBe('/');
  });
});

// ---------------------------------------------------------------- 부트스트랩

describe('세션 부트스트랩', () => {
  it('인증됨: /auth/me로 사용자·권한을 받아 셸을 그린다(역할 메뉴·기업명·CSRF)', async () => {
    const { calls } = setup('/accounts', (r) => (path(r) === '/api/v1/auth/me' ? json(meFor('SALES_MANAGER')) : json({})));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(calls[0]).toMatchObject({ method: 'GET', credentials: 'same-origin' });
    expect(path(calls[0]!)).toBe('/api/v1/auth/me');
    expect(navLabels()).toContain('승인함');
    expect(within(nav()).getByText('테스트 기업')).toBeTruthy();
    expect(screen.getByRole('button', { name: /사용자 메뉴: 한도윤/ })).toBeTruthy();
  });

  it('확인하는 동안 로딩 문구, 셸은 아직 없다', async () => {
    let release!: (r: Response) => void;
    setup('/accounts', () => new Promise<Response>((res) => (release = res)));
    expect(screen.getByText('세션을 확인하는 중입니다.')).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();
    await act(async () => release(json(meFor('SALES_REP'))));
    await screen.findByRole('navigation', { name: '주 메뉴' });
  });

  it('미인증(401): /login으로 보내고 원래 경로를 넘긴다 — 모달은 뜨지 않는다', async () => {
    const { router } = setup('/opportunities?view=kanban', () => unauth());
    await screen.findByRole('heading', { name: '로그인' });
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.state).toEqual({ from: '/opportunities?view=kanban' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('실패(500): 오류와 다시 시도 — 누르면 다시 받는다', async () => {
    let n = 0;
    // /accounts는 실제 화면(V1-FE)이라 `/auth/me` 밖의 요청(목록 조회)도 온다 — 세션 확인 횟수만 센다
    setup('/accounts', (req) => {
      if (path(req) !== '/api/v1/auth/me') return json({ items: [], page: 1, pageSize: 50, total: 0 });
      return ++n === 1 ? problem(500, 'INTERNAL_ERROR') : json(meFor('SALES_REP'));
    });
    await screen.findByText('서버에 연결하지 못했습니다.');
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(n).toBe(2);
  });

  it('네트워크 오류도 같은 오류 화면', async () => {
    const f = fakeFetch(new Error('offline'));
    vi.stubGlobal('fetch', f.fetch);
    qc = createQueryClient();
    const router = createMemoryRouter(buildRoutes([], []), { initialEntries: ['/'] });
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('서버에 연결하지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });

  it('권한이 없는 화면은 서버 판단 전에도 막는다(영업 담당자 → /admin/users)', async () => {
    setup('/admin/users', () => json(meFor('SALES_REP')));
    await screen.findByText('이 화면을 볼 권한이 없습니다.');
  });

  it('볼 영역이 없는 사용자가 주소로 홈에 들어오면 튕기지 않고 빈 안내', async () => {
    const none = { available: false, count: null, items: null };
    const summary = { asOf: '2026-12-25T03:00:00Z', asOfDate: '2026-12-25', timezone: 'Asia/Seoul', limit: 5, today: none, overdue: none, pendingApproval: none, actionRequired: none };
    const { router } = setup('/', (r) => json(path(r) === '/api/v1/auth/me' ? meFor('ADMIN') : summary));
    await screen.findByText('홈에 표시할 업무가 없습니다.');
    expect(router.state.location.pathname).toBe('/');
    expect(navLabels()).not.toContain('홈');
  });

  it('연동 운영자: 상품 화면이 열린다(읽기 전용 메뉴), 고객사는 막힌다(요약 권한뿐)', async () => {
    setup('/products', () => json(meFor('INTEGRATION_OPERATOR')));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(screen.queryByText('이 화면을 볼 권한이 없습니다.')).toBeNull();
    expect(navLabels()).toContain('상품');
    cleanup();
    setup('/accounts', () => json(meFor('INTEGRATION_OPERATOR')));
    await screen.findByText('이 화면을 볼 권한이 없습니다.');
  });
});

// ---------------------------------------------------------------- 로그인

describe('로그인 화면', () => {
  function loginServer(onLogin: (body: { email: string; password: string }, req: Recorded) => Response) {
    let authed = false;
    return (r: Recorded) => {
      const p = path(r);
      if (p === '/api/v1/auth/me') return authed ? json(meFor('SALES_REP')) : unauth();
      if (p === '/api/v1/auth/login') {
        const res = onLogin(JSON.parse(r.body ?? '{}'), r);
        if (res.ok) authed = true;
        return res;
      }
      return json({});
    };
  }

  it('성공: 이메일·비밀번호를 보내고(멱등 키·If-Match 없음) 원래 가려던 경로로 돌아간다', async () => {
    const user = userEvent.setup();
    const { router, calls } = setup('/accounts', loginServer(() => json(meFor('SALES_REP'))));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'S3cret-pw-for-test');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(router.state.location.pathname).toBe('/accounts');
    const login = calls.find((c) => path(c) === '/api/v1/auth/login')!;
    expect(login.method).toBe('POST');
    expect(JSON.parse(login.body!)).toEqual({ email: 'rep@example.invalid', password: 'S3cret-pw-for-test' });
    expect(login.headers.has('Idempotency-Key')).toBe(false);
    expect(login.headers.has('If-Match')).toBe(false);
    expect(login.credentials).toBe('same-origin');
  });

  it('성공 뒤 상태 변경 요청에 로그인 응답의 CSRF 토큰이 실린다', async () => {
    const user = userEvent.setup();
    const { calls } = setup('/login', loginServer(() => json(meFor('SALES_REP', 'csrf-from-login'))));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    await api.post('/calculate', {});
    const post = calls.filter((c) => c.method === 'POST' && path(c) === '/api/v1/calculate').at(-1)!;
    expect(post.headers.get('X-CSRF-Token')).toBe('csrf-from-login');
  });

  it('필수가 비면 로그인 버튼이 비활성이고 이유를 보여 준다', async () => {
    setup('/login', () => unauth());
    await screen.findByRole('heading', { name: '로그인' });
    const btn = screen.getByRole('button', { name: '로그인' }) as HTMLButtonElement;
    // 칸이 등록된 뒤(효과) 필수 검사가 돈다 — 느린 환경에서도 기다린다
    await waitFor(() => expect(btn.disabled).toBe(true));
    expect(document.querySelector('[data-slot="submit-reason"]')!.textContent).toContain('필수 항목(이메일, 비밀번호)');
  });

  it('실패(401): 이유를 밝히지 않는 문구, 이메일은 남고 비밀번호는 비워진다', async () => {
    const user = userEvent.setup();
    setup('/login', loginServer(() => unauth()));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'wrong-password-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('이메일 또는 비밀번호가 올바르지 않습니다.');
    expect((screen.getByLabelText(/이메일/) as HTMLInputElement).value).toBe('rep@example.invalid');
    expect((screen.getByLabelText(/비밀번호/) as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull(); // 로그인 화면의 401은 세션 만료 모달이 아니다
    expect(document.body.textContent).not.toContain('wrong-password-1');
  });

  it('계정 잠금(429): 잠금 문구 + 서버가 준 남은 시간(문구에 수치 고정 없음)', async () => {
    const user = userEvent.setup();
    setup('/login', loginServer(() => problem(429, 'ACCOUNT_LOCKED', { detail: LOCK_DETAIL }, { 'Retry-After': '45' })));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(LOGIN_TEXT.locked);
    expect(document.querySelector('[data-slot="login-retry"]')!.textContent).toBe('45초 후 다시 시도할 수 있습니다.');
    expect(document.body.textContent).not.toMatch(/(5|10|15|20)회/);
  });

  it('IP 제한(429): 요청이 많습니다 + 남은 시간', async () => {
    const user = userEvent.setup();
    setup('/login', loginServer(() => problem(429, 'RATE_LIMITED', { detail: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { 'Retry-After': '30' })));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('요청이 많습니다. 잠시 후 다시 시도하세요.');
    expect(alert.textContent).not.toContain('잠겼습니다');
    expect(document.querySelector('[data-slot="login-retry"]')!.textContent).toBe('30초 후 다시 시도할 수 있습니다.');
  });

  it('남은 시간이 1초마다 줄고 0이 되면 다시 시도할 수 있다는 문구', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup('/login', loginServer(() => problem(429, 'ACCOUNT_LOCKED', { detail: LOCK_DETAIL }, { 'Retry-After': '3' })));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const retry = () => document.querySelector('[data-slot="login-retry"]')!.textContent;
    await waitFor(() => expect(retry()).toBe('3초 후 다시 시도할 수 있습니다.'));
    await act(async () => void vi.advanceTimersByTime(2000));
    expect(retry()).toBe('1초 후 다시 시도할 수 있습니다.');
    await act(async () => void vi.advanceTimersByTime(1500));
    expect(retry()).toBe(LOGIN_TEXT.retryReady);
  });

  it('네트워크 오류: 입력을 유지하고 다시 시도할 수 있다', async () => {
    const user = userEvent.setup();
    let fail = true;
    setup('/login', (r) => {
      const p = path(r);
      if (p === '/api/v1/auth/me') return unauth();
      if (fail) {
        fail = false;
        throw new TypeError('network down');
      }
      return json(meFor('SALES_REP'));
    });
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('서버에 연결하지 못했습니다');
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('navigation', { name: '주 메뉴' });
  });

  it('이미 로그인한 채 /login을 열면 홈으로 보낸다', async () => {
    const { router } = setup('/login', () => json(meFor('SALES_REP')));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(router.state.location.pathname).toBe('/');
  });
});

// ---------------------------------------------------------------- 로그인 뒤 첫 화면(screen-spec §2) — 역할 이름이 아니라 영역 권한 조합

describe('로그인 뒤 첫 화면: 볼 영역이 있으면 홈, 없으면 첫 메뉴', () => {
  const grants = (perms: string[]) => perms.map((permission) => ({ permission, scope: 'COMPANY', accessLevel: 'FULL' }));
  const none = { available: false, count: null, items: null };
  const some = { available: true, count: 0, items: [] };
  it.each<[string, string[], string, string[]]>([
    ['전부', ['task.read', 'quotation.approve', 'quotation.read', 'integration.read', 'account.read'], '/', ['today', 'overdue', 'pendingApproval', 'actionRequired']],
    ['조치 필요만', ['integration.read', 'account.read'], '/', ['actionRequired']],
    ['승인 대기만', ['quotation.approve', 'quotation.read', 'account.read'], '/', ['pendingApproval']],
    ['없음', ['account.read'], '/accounts', []],
    ['승인 권한만 있고 견적 조회가 없으면 없음', ['quotation.approve', 'account.read'], '/accounts', []],
  ])('%s', async (_name, perms, landing, areas) => {
    const user = userEvent.setup({ delay: null });
    const me = { ...meFor('SALES_REP'), permissions: grants(perms) } as MeOut;
    const area = (k: string) => (areas.includes(k) ? some : none);
    const summary = { asOf: '2026-12-25T03:00:00Z', asOfDate: '2026-12-25', timezone: 'Asia/Seoul', limit: 5, today: area('today'), overdue: area('overdue'), pendingApproval: area('pendingApproval'), actionRequired: area('actionRequired') };
    let signedIn = false;
    const { router } = setup('/login', (r) => {
      const p = path(r);
      if (p === '/api/v1/auth/me') return signedIn ? json(me) : unauth();
      if (p === '/api/v1/auth/login') {
        signedIn = true;
        return json(me);
      }
      if (p === '/api/v1/home/summary') return json(summary);
      return json({ items: [], page: 1, pageSize: 50, total: 0 });
    });
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(landing));
    if (landing !== '/') return;
    await waitFor(() => expect(document.querySelectorAll('[data-area]').length).toBe(areas.length));
    expect([...document.querySelectorAll('[data-area]')].map((e) => e.getAttribute('data-area'))).toEqual(areas);
    expect(navLabels()).toContain('홈');
  });
});

// ---------------------------------------------------------------- 세션 만료

describe('세션 만료 → 로그인 모달 → 입력 유지', () => {
  function expiringServer() {
    let valid = true;
    let csrf = 'csrf-1';
    const probeCalls: Recorded[] = [];
    const handler = (r: Recorded) => {
      const p = path(r);
      if (p === '/api/v1/auth/me') return json(meFor('SALES_REP', csrf));
      if (p === '/api/v1/auth/login') {
        valid = true;
        csrf = 'csrf-2';
        const body = JSON.parse(r.body ?? '{}') as { email: string };
        return json({ ...meFor('SALES_REP', csrf), user: { ...meFor('SALES_REP').user, id: body.email.startsWith('other') ? 'user-other' : 'user-SALES_REP', email: body.email } });
      }
      if (p === '/api/v1/probe') {
        probeCalls.push(r);
        return valid ? json({}) : unauth('SESSION_EXPIRED');
      }
      return json({});
    };
    return { handler, expire: () => (valid = false), probeCalls, csrf: () => csrf };
  }

  async function openProbe(srv = expiringServer()) {
    const ctx = setup('/probe-screen', srv.handler);
    const memo = (await screen.findByLabelText('메모')) as HTMLTextAreaElement;
    return { ...ctx, srv, memo };
  }

  it('401을 받으면 현재 화면 위에 로그인 모달, 화면·입력·경로는 그대로', async () => {
    const user = userEvent.setup();
    const { srv, memo, router } = await openProbe();
    await user.type(memo, '고객과 통화한 내용 초안');
    srv.expire();
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    const dialog = await screen.findByRole('dialog', { name: '로그인이 필요합니다. 다시 로그인해주세요.' });
    expect(router.state.location.pathname).toBe('/probe-screen');
    expect(memo.value).toBe('고객과 통화한 내용 초안');
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeTruthy(); // 셸도 그대로
    expect(within(dialog).getByLabelText(/이메일/)).toHaveProperty('value', 'sales_rep@example.invalid');
    // 초점은 비밀번호 칸(이메일은 채워져 있다)
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText(/비밀번호/)));
    expect(probeOutput()).toBe('실패 SESSION_EXPIRED');
  });

  it('다시 로그인하면 모달이 내려가고 입력이 남으며, 원 요청은 자동 재전송되지 않고 CSRF 토큰이 갱신된다', async () => {
    const user = userEvent.setup();
    const { srv, memo, router, calls } = await openProbe();
    await user.type(memo, '입력 중이던 내용');
    srv.expire();
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/비밀번호/), 'pw-for-test-1');
    await user.click(within(dialog).getByRole('button', { name: '로그인' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(memo.value).toBe('입력 중이던 내용');
    expect(router.state.location.pathname).toBe('/probe-screen');
    expect(srv.probeCalls).toHaveLength(1); // 자동 재전송 없음
    // 새 CSRF 토큰으로 다음 변경 요청
    await api.post('/calculate', {});
    const post = calls.filter((c) => c.method === 'POST' && path(c) === '/api/v1/calculate').at(-1)!;
    expect(post.headers.get('X-CSRF-Token')).toBe('csrf-2');
    // 사용자가 다시 실행하면 성공
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(probeOutput()).toBe('성공'));
    expect(srv.probeCalls).toHaveLength(2);
  });

  it('모달에서 비밀번호가 틀리면 모달이 남고 안내가 보인다', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const srv = expiringServer();
    const handler = (r: Recorded) => (path(r) === '/api/v1/auth/login' && ++attempts === 1 ? unauth() : srv.handler(r));
    const { memo } = await openProbe({ ...srv, handler });
    srv.expire();
    await user.type(memo, 'x');
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/비밀번호/), 'wrong-pw-123');
    await user.click(within(dialog).getByRole('button', { name: '로그인' }));
    await within(dialog).findByText('이메일 또는 비밀번호가 올바르지 않습니다.');
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(memo.value).toBe('x');
  });

  it('Esc로 닫히지 않는다 — 나가려면 `로그인 화면으로`(원래 경로를 넘긴다)', async () => {
    const user = userEvent.setup();
    const { srv, router } = await openProbe();
    srv.expire();
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '로그인 화면으로' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.state).toEqual({ from: '/probe-screen' });
  });

  it('다른 사용자로 다시 로그인하면 이전 사용자의 캐시를 비우고 홈으로 보낸다', async () => {
    const user = userEvent.setup();
    const base = expiringServer();
    // 홈 요약은 사용자마다 다른 내용: 남아 있는 응답이 누구 것인지 데이터로 가른다
    let owner = '이전사용자';
    const summary = (who: string) => {
      const none = { available: false, count: null, items: null };
      const task = { id: `t-${who}`, title: `${who}의 할 일`, dueAt: '2026-12-25T15:00:00Z', dueDate: '2026-12-25', dueDateOnly: true, target: null };
      return { asOf: '2026-12-25T03:00:00Z', asOfDate: '2026-12-25', timezone: 'Asia/Seoul', limit: 5, today: { available: true, count: 1, items: [task] }, overdue: none, pendingApproval: none, actionRequired: none };
    };
    const handler = (r: Recorded) => {
      if (path(r) === '/api/v1/home/summary') return json(summary(owner));
      if (path(r) === '/api/v1/auth/login') owner = '새사용자';
      return base.handler(r);
    };
    const { memo, router, calls } = await openProbe({ ...base, handler });
    qc.setQueryData([HOME_RESOURCE, HOME_LIMIT], { data: summary('이전사용자') });
    qc.setQueryData(['accounts', 'list', []], { data: '이전사용자의 목록' });
    qc.setQueryData(['opportunities', 'detail', 'o-1'], { data: '이전사용자의 상세' });
    const before = new Set(qc.getQueryCache().getAll());
    const clear = vi.spyOn(qc, 'clear');

    base.expire();
    await user.type(memo, '내용');
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    const dialog = await screen.findByRole('dialog');
    const email = within(dialog).getByLabelText(/이메일/);
    await user.clear(email);
    await user.type(email, 'other@example.invalid');
    await user.type(within(dialog).getByLabelText(/비밀번호/), 'pw-for-test-1');
    await user.click(within(dialog).getByRole('button', { name: '로그인' }));
    // 새 사용자의 홈이 새 응답을 그린 뒤에 본다
    await screen.findByText('새사용자의 할 일');
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(clear).toHaveBeenCalledTimes(1);

    const left = qc.getQueryCache().getAll();
    // (가) 이전 사용자 때의 응답 데이터가 캐시 어디에도 없다
    expect(JSON.stringify(left.map((q) => q.state.data ?? null))).not.toContain('이전사용자');
    // (나) 남은 조회는 모두 로그인 뒤에 새로 만들어 요청한 것
    expect(left.filter((q) => before.has(q))).toEqual([]);
    const login = calls.findIndex((c) => path(c) === '/api/v1/auth/login');
    expect(calls.slice(login + 1).filter((c) => path(c) === '/api/v1/home/summary')).toHaveLength(1);
  });

  it('인증 전(부트스트랩) 401은 모달을 띄우지 않는다', async () => {
    setup('/probe-screen', () => unauth());
    await screen.findByRole('heading', { name: '로그인' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// ---------------------------------------------------------------- 로그아웃

describe('로그아웃', () => {
  function server(logout: () => Response = () => new Response(null, { status: 204 })) {
    return (r: Recorded) => {
      const p = path(r);
      if (p === '/api/v1/auth/me') return json(meFor('SALES_MANAGER', 'csrf-1'));
      if (p === '/api/v1/auth/logout') return logout();
      return json({});
    };
  }

  it('내비의 로그아웃: 서버 세션 종료(CSRF 토큰 포함) → TanStack Query 캐시 정리 → /login(되돌아갈 경로 없음)', async () => {
    const user = userEvent.setup();
    const { router, calls } = setup('/accounts', server());
    await screen.findByRole('navigation', { name: '주 메뉴' });
    qc.setQueryData(['accounts', 'list', []], { data: '이전 사용자 데이터' });
    expect(qc.getQueryCache().getAll().length).toBeGreaterThan(0);
    await user.click(within(nav()).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    const out = calls.find((c) => path(c) === '/api/v1/auth/logout')!;
    expect(out.method).toBe('POST');
    expect(out.headers.get('X-CSRF-Token')).toBe('csrf-1');
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.state).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    // 이후 요청에 이전 토큰이 남지 않는다
    await api.post('/calculate', {}).catch(() => {});
    expect(calls.filter((c) => path(c) === '/api/v1/calculate').at(-1)!.headers.has('X-CSRF-Token')).toBe(false);
  });

  it('아바타 메뉴의 로그아웃도 같다', async () => {
    const user = userEvent.setup();
    const { router, calls } = setup('/accounts', server());
    await screen.findByRole('navigation', { name: '주 메뉴' });
    await user.click(screen.getByRole('button', { name: /사용자 메뉴/ }));
    await user.click(within(screen.getByRole('dialog', { name: '사용자 메뉴' })).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(calls.some((c) => path(c) === '/api/v1/auth/logout')).toBe(true);
    expect(router.state.location.pathname).toBe('/login');
  });

  it('서버 요청이 실패해도(만료·네트워크) 이 브라우저의 상태는 정리된다 — 만료 모달은 뜨지 않는다', async () => {
    const user = userEvent.setup();
    setup('/accounts', server(() => unauth('SESSION_EXPIRED')));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    qc.setQueryData(['accounts', 'list', []], { data: 'x' });
    await user.click(within(nav()).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('로그아웃 뒤 다시 로그인하면 이전 사용자의 마지막 화면이 아니라 홈으로 간다', async () => {
    const user = userEvent.setup();
    let authed = true;
    const { router } = setup('/admin/users', (r) => {
      const p = path(r);
      if (p === '/api/v1/auth/me') return authed ? json(meFor('ADMIN')) : unauth();
      if (p === '/api/v1/auth/logout') {
        authed = false;
        return new Response(null, { status: 204 });
      }
      if (p === '/api/v1/auth/login') {
        authed = true;
        return json(meFor('SALES_REP'));
      }
      return json({});
    });
    await screen.findByRole('navigation', { name: '주 메뉴' });
    await user.click(within(nav()).getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('heading', { name: '로그인' });
    await typeLogin(user, 'rep@example.invalid', 'pw-for-test-1');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    expect(router.state.location.pathname).toBe('/');
  });
});

// ---------------------------------------------------------------- 개발 전용 전환 장치

describe('가짜 사용자 전환은 실제 세션 아래에 없다', () => {
  it('실제 세션(AuthProvider·/auth/me)에서는 전환 컨트롤이 없고 사용자·메뉴는 /auth/me 값 그대로다', async () => {
    const user = userEvent.setup();
    setup('/accounts', () => json(meFor('SALES_REP')));
    await screen.findByRole('navigation', { name: '주 메뉴' });
    const before = navLabels();
    await user.click(screen.getByRole('button', { name: /사용자 메뉴/ }));
    expect(screen.queryByLabelText('개발용 · 가짜 사용자')).toBeNull();
    expect(screen.getByText('다른 역할로 보려면 로그아웃 후 해당 계정으로 로그인하세요.')).toBeTruthy();
    expect(navLabels()).toEqual(before);
    expect(within(nav()).queryByRole('button', { name: '관리' })).toBeNull();
  });
});

// ---------------------------------------------------------------- P6 A-6: 403 뒤 /auth/me 다시 읽기

describe('403 FORBIDDEN 뒤 /auth/me 다시 읽기', () => {
  const without = (me: MeOut, ...gone: string[]): MeOut => ({ ...me, permissions: me.permissions.filter((p) => !gone.includes(p.permission)) });

  /** ADMIN으로 시작. `state.me`가 지금 서버의 권한, `/probe`는 `state.probe` 코드의 403 */
  function server(at = '/probe-screen') {
    const state = { me: meFor('ADMIN'), probe: 'FORBIDDEN' };
    const utils = setup(at, (req) => {
      const p = path(req);
      if (p.endsWith('/auth/me')) return json(state.me);
      if (p.endsWith('/probe')) return problem(403, state.probe);
      return problem(403, 'FORBIDDEN');
    });
    const meCalls = () => utils.calls.filter((c) => path(c).endsWith('/auth/me')).length;
    return { state, meCalls, ...utils };
  }
  const send = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(probeOutput()).toMatch(/^실패/));
  };

  it('메뉴가 새 권한으로 바뀌고, 최소 간격 안의 403은 다시 읽지 않는다. 입력은 그대로', async () => {
    const user = userEvent.setup();
    const { state, meCalls } = server();
    await screen.findByRole('textbox', { name: '메모' });
    expect(navLabels()).toContain('사용자');
    await user.type(screen.getByRole('textbox', { name: '메모' }), '작성 중');
    state.me = without(meFor('ADMIN'), 'admin.user.manage');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await send(user);
    await waitFor(() => expect(navLabels()).not.toContain('사용자'));
    expect(meCalls()).toBe(2);
    await send(user);
    await send(user);
    expect(meCalls()).toBe(2);
    expect((screen.getByRole('textbox', { name: '메모' }) as HTMLTextAreaElement).value).toBe('작성 중');
    clock.mockReturnValue(1_000_000 + 10_000);
    await send(user);
    await waitFor(() => expect(meCalls()).toBe(3));
    clock.mockRestore();
  });

  it('다른 403(PASSWORD_CHANGE_REQUIRED 제외한 CSRF_FAILED)은 다시 읽지 않는다', async () => {
    const user = userEvent.setup();
    const { state, meCalls } = server();
    await screen.findByRole('textbox', { name: '메모' });
    state.probe = 'CSRF_FAILED';
    await send(user);
    expect(meCalls()).toBe(1);
  });

  it('권한이 줄었을 때만 조회 캐시를 비운다', async () => {
    const user = userEvent.setup();
    const { state, meCalls } = server();
    await screen.findByRole('textbox', { name: '메모' });
    qc.setQueryData(['cached'], 1);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await send(user); // 권한 그대로
    await waitFor(() => expect(meCalls()).toBe(2));
    expect(qc.getQueryData(['cached'])).toBe(1);
    state.me = without(meFor('ADMIN'), 'audit.read');
    clock.mockReturnValue(1_000_000 + 20_000);
    await send(user);
    await waitFor(() => expect(qc.getQueryData(['cached'])).toBeUndefined());
    clock.mockRestore();
  });

  it('화면 조회가 403이면: /auth/me 한 번 → 메뉴가 빠지고 그 화면은 권한 없음 안내(반복 없음)', async () => {
    const state = { me: meFor('ADMIN') };
    const utils = setup('/admin/users', (req) => {
      if (path(req).endsWith('/auth/me')) {
        const res = json(state.me);
        state.me = without(meFor('ADMIN'), 'admin.user.manage'); // 첫 응답 직후 권한이 빠진다
        return res;
      }
      return problem(403, 'FORBIDDEN');
    });
    expect(await screen.findByText(/권한이 없습니다/)).toBeTruthy();
    await waitFor(() => expect(navLabels()).not.toContain('사용자'));
    expect(utils.calls.filter((c) => path(c).endsWith('/auth/me'))).toHaveLength(2);
    expect(document.querySelector('[data-action="new-user"]')).toBeNull();
  });
});

describe('403 뒤: 단계 관리 화면', () => {
  it('다른 관리자가 admin.pipeline.manage를 뺀 뒤 저장 → 403 → 재조회 → 메뉴에서 빠지고 권한 없음 안내', async () => {
    const user = userEvent.setup();
    const state = { me: meFor('ADMIN') };
    const stage = { id: 's1', stageKey: 'PROPOSAL', label: '제안', category: 'OPEN', sortOrder: 10, allowsQuoteSend: true, isActive: true, openOpportunityCount: 0, availableActions: [{ action: 'update', enabled: true, reasonCode: null }] };
    const utils = setup('/admin/pipeline', (req) => {
      if (path(req).endsWith('/auth/me')) return json(state.me);
      if (path(req).endsWith('/admin/pipeline')) return json({ id: 'pl-1', name: '기본', version: 1, stages: [stage] });
      return problem(403, 'FORBIDDEN');
    });
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(navLabels()).toContain('파이프라인 단계');
    const input = await screen.findByLabelText(/표시명/);
    await user.type(input, ' 수정');
    state.me = { ...state.me, permissions: state.me.permissions.filter((p) => p.permission !== 'admin.pipeline.manage') };
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeTruthy();
    await waitFor(() => expect(navLabels()).not.toContain('파이프라인 단계'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(utils.calls.filter((c) => path(c).endsWith('/auth/me'))).toHaveLength(2);
    expect(utils.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });
});

describe('403 뒤 다시 읽기의 결과별 동작', () => {
  /** ADMIN(u-first)으로 시작. 첫 응답 뒤의 `/auth/me`는 `state.again`이 정한다. `/probe`는 403 FORBIDDEN */
  function server(again: () => Response) {
    const state = { again, first: true };
    const utils = setup('/probe-screen', (req) => {
      const p = path(req);
      if (p.endsWith('/auth/me')) {
        if (!state.first) return state.again();
        state.first = false;
        return json(meFor('ADMIN', 'csrf-1', 'u-first'));
      }
      if (p.endsWith('/probe')) return problem(403, 'FORBIDDEN');
      return problem(404, 'NOT_FOUND');
    });
    const count = (tail: string) => utils.calls.filter((c) => path(c).endsWith(tail)).length;
    return { state, count, ...utils };
  }
  async function start(utils: ReturnType<typeof server>) {
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: '메모' }), '작성 중');
    qc.setQueryData(['cached'], 1);
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    return { user, ...utils };
  }
  const memo = () => screen.queryByRole('textbox', { name: '메모' }) as HTMLTextAreaElement | null;

  it.each([
    { role: 'SALES_REP' as const, landing: '/' },
    { role: 'ADMIN' as const, landing: '/accounts' },
  ])('다른 사용자($role): 이전 화면·캐시를 내리고 $landing 로 간다', async ({ role, landing }) => {
    const { router } = await start(server(() => json(meFor(role, 'csrf-2', 'u-second'))));
    await waitFor(() => expect(router.state.location.pathname).toBe(landing));
    expect(memo()).toBeNull();
    expect(qc.getQueryData(['cached'])).toBeUndefined();
    expect(document.querySelector('[data-state-region="toast"]')?.textContent ?? '').toBe('');
  });

  it('다른 사용자이고 권한이 더 적어도 홈 조회는 한 번(캐시 정리가 겹치지 않는다)', async () => {
    const { router, count } = await start(server(() => json(meFor('SALES_REP', 'csrf-2', 'u-second'))));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    await waitFor(() => expect(count('/home/summary')).toBe(1));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(count('/home/summary')).toBe(1);
  });

  it('401: 다른 401과 같이 화면을 가리고 로그인 창 — 화면은 떼지 않는다(PM 결정 2026-12-27)', async () => {
    const { router } = await start(server(() => unauth('SESSION_EXPIRED')));
    await waitFor(() => expect(document.querySelector('[data-slot="session-expired-form"]')).toBeTruthy());
    expect(router.state.location.pathname).not.toBe('/login');
    expect(memo()).not.toBeNull();
    expect(document.querySelector('[data-covered]')).toBeTruthy();
  });

  it.each([
    { name: '500', fail: () => problem(500, 'INTERNAL_ERROR') },
    { name: '504 시간 초과', fail: () => problem(504, 'GATEWAY_TIMEOUT') },
    {
      name: '네트워크 오류',
      fail: (): Response => {
        throw new TypeError('Failed to fetch');
      },
    },
  ])('$name: 화면·권한·캐시는 그대로 두고 알리며, 최소 간격 뒤의 403에서 다시 읽는다', async ({ fail }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const utils = server(fail);
    const { user, router, state, count } = await start(utils);
    expect(await screen.findByText(PERMISSION_REFRESH_FAILED)).toBeTruthy();
    expect(probeOutput()).toBe('실패 FORBIDDEN');
    expect(router.state.location.pathname).toBe('/probe-screen');
    expect(memo()!.value).toBe('작성 중');
    expect(navLabels()).toContain('사용자');
    expect(qc.getQueryData(['cached'])).toBe(1);

    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    expect(count('/auth/me')).toBe(2);

    state.again = () => json({ ...meFor('ADMIN', 'csrf-1', 'u-first'), permissions: grantsFor('ADMIN').filter((g) => g.permission !== 'admin.user.manage') });
    clock.mockReturnValue(1_000_000 + 10_000);
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    await waitFor(() => expect(navLabels()).not.toContain('사용자'));
    expect(count('/auth/me')).toBe(3);
    expect(memo()!.value).toBe('작성 중');
    clock.mockRestore();
  });
});

// ---------------------------------------------------------------- P6: 헤더 사용자 메뉴의 역할 이름(roleRefs)

describe('사용자 메뉴의 역할 이름', () => {
  async function menuText(me: MeOut) {
    const user = userEvent.setup();
    setup('/probe-screen', (req) => (path(req).endsWith('/auth/me') ? json(me) : problem(404, 'NOT_FOUND')));
    await user.click(await screen.findByRole('button', { name: /사용자 메뉴/ }));
    return screen.getByRole('dialog', { name: '사용자 메뉴' }).querySelector('.c-who .p-hint')!.textContent;
  }

  it('새 역할과 이름이 바뀐 시스템 역할을 서버 이름으로', async () => {
    const roleRefs = [
      { code: 'SALES_REP', name: '국내 영업' },
      { code: 'CUSTOM_1', name: '지역 영업' },
    ];
    expect(await menuText({ ...meFor('SALES_REP'), roles: ['SALES_REP', 'CUSTOM_1'], roleRefs })).toBe('국내 영업, 지역 영업 · 테스트 기업');
  });

  it('roleRefs·roles는 메뉴 권한에 영향이 없다', () => {
    const base = sessionFromMe(meFor('SALES_REP'));
    const renamed = sessionFromMe({ ...meFor('SALES_REP'), roles: ['ADMIN'], roleRefs: [{ code: 'ADMIN', name: '운영 관리자' }] });
    expect(renamed.user.permissions).toEqual(base.user.permissions);
  });
});
