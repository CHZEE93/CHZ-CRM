// @vitest-environment jsdom
/**
 * 자동 만료 뒤 화면 가리기 (P7 §2, screen-spec §10). 서버의 session 남은 초로 화면이 스스로 가린다 — 요청이 없어도.
 * 가짜 응답 기준(계약 v1.0.36)이며 실서버의 session 값은 아직 자리값이다.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '../src/api';
import { COVER_TEXT, MIN, advance, coverDialog, covered, expiryServer, fakeClock, nameInput, openCompany, renderCompany, waitCovered } from './helpers/expiryEnv';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fakeClock();
});
afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function typed() {
  const srv = expiryServer();
  const utils = await openCompany(srv);
  await utils.user.clear(nameInput());
  await utils.user.type(nameInput(), '바꾼 이름');
  return { srv, ...utils };
}

async function signInAgain(user: Awaited<ReturnType<typeof typed>>['user']) {
  const dlg = coverDialog()!;
  await user.type(within(dlg).getByLabelText(/비밀번호/), 'virtual-pw-0001');
  await user.click(within(dlg).getByRole('button', { name: '로그인' }));
  await waitFor(() => expect(covered()).toBe(false));
}

describe('만료 시점에 가린다', () => {
  it('유휴 시간이 지나면 요청이 없어도 화면·제목을 가리고, 로그인 창은 가린 영역 밖에 뜬다. 입력은 메모리에 남는다', async () => {
    const { srv, container } = await typed();
    srv.state.expired = true;
    document.title = '데모 기업 · CHZ CRM';
    await advance(31 * MIN);
    await waitFor(() => expect(coverDialog()?.textContent).toContain(COVER_TEXT));
    expect(container.hasAttribute('data-covered')).toBe(true);
    expect(container.hasAttribute('inert')).toBe(true);
    expect(container.contains(coverDialog())).toBe(false);
    expect(document.title).toBe('CHZ CRM');
    expect(nameInput().value).toBe('바꾼 이름');
  });

  it('같은 사용자가 다시 로그인하면 가림이 풀리고 입력이 남아 새 CSRF 토큰으로 저장된다', async () => {
    const { srv, user, container } = await typed();
    srv.state.expired = true;
    await advance(31 * MIN);
    await waitFor(() => expect(coverDialog()?.querySelector('input[type="password"]')).toBeTruthy());
    await signInAgain(user);
    expect(container.hasAttribute('inert')).toBe(false);
    expect(nameInput().value).toBe('바꾼 이름');
    await user.click(screen.getByRole('button', { name: '변경사항 저장' }));
    const confirm = screen.queryByRole('dialog');
    if (confirm) await user.click(within(confirm).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(srv.state.calls.find((c) => c.method === 'PATCH')?.csrf).toBe('csrf-2'));
  });

  it('절대 만료는 입력·요청으로 늘지 않는다', async () => {
    const srv = expiryServer();
    srv.state.absolute = 600;
    const { user } = await openCompany(srv);
    srv.state.absolute = 0;
    srv.state.idle = 0;
    await advance(8 * MIN);
    await user.type(nameInput(), '글');
    srv.state.expired = true;
    await advance(3 * MIN);
    await waitCovered();
  });

  it('다른 탭이 세션을 늘렸으면 백그라운드 /auth/me로 확인하고 가림을 푼다', async () => {
    const { srv } = await typed();
    const before = srv.state.calls.filter((c) => c.path === '/auth/me').length;
    srv.state.idle = 1200;
    await advance(31 * MIN);
    await waitFor(() => expect(srv.state.calls.filter((c) => c.path === '/auth/me').length).toBeGreaterThan(before));
    expect(srv.state.calls.filter((c) => c.path === '/auth/me').at(-1)!.background).toBe(true);
    await waitFor(() => expect(covered()).toBe(false));
    expect(coverDialog()).toBeNull();
    expect(nameInput().value).toBe('바꾼 이름');
  });

  it('확인할 수 없으면 가린 채 안내와 `다시 확인` — 연결이 돌아오면 푼다', async () => {
    const { srv, user } = await typed();
    srv.state.offline = true;
    await advance(31 * MIN);
    await waitFor(() => expect(coverDialog()?.textContent).toContain('로그인 상태를 확인하지 못했습니다'));
    expect(covered()).toBe(true);
    srv.state.offline = false;
    await user.click(within(coverDialog()!).getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(covered()).toBe(false));
  });

  it('숨어 있던 탭은 다시 보이는 순간 먼저 만료를 검사한다(타이머가 늦어도)', async () => {
    const { srv } = await typed();
    srv.state.expired = true;
    vi.setSystemTime(Date.now() + 31 * MIN); // 타이머는 돌지 않았다
    document.dispatchEvent(new Event('visibilitychange'));
    await waitCovered();
  });

  it('가려진 동안에는 창 복귀로 조회가 나가지 않는다', async () => {
    const { srv, qc } = await typed();
    srv.state.expired = true;
    await advance(31 * MIN);
    await waitFor(() => expect(coverDialog()).toBeTruthy());
    const before = srv.state.calls.length;
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    void qc.invalidateQueries();
    await advance(1000);
    expect(srv.state.calls.length).toBe(before);
  });
});

describe('글을 쓰는 중이면 사용 중이다(C-2)', () => {
  it('만료 1분 전, 최근 5분 안의 입력이 있으면 일반 /auth/me를 한 번 보내 늘린다', async () => {
    const { srv, user } = await typed();
    await advance(27 * MIN);
    await user.type(nameInput(), '!');
    const before = srv.state.calls.length;
    await advance(2.2 * MIN);
    await waitFor(() => expect(srv.state.calls.slice(before).filter((c) => c.path === '/auth/me' && !c.background)).toHaveLength(1));
    await advance(5 * MIN);
    expect(covered()).toBe(false);
  });

  it('입력이 없으면 보내지 않고 만료 시점에 가린다', async () => {
    const { srv } = await typed();
    await advance(6 * MIN);
    srv.state.expired = true;
    const before = srv.state.calls.length;
    await advance(25 * MIN);
    await waitCovered();
    expect(srv.state.calls.slice(before).filter((c) => !c.background)).toEqual([]);
  });
});

describe('백그라운드 판정은 클라이언트 한 곳', () => {
  it('최근 10초 안에 입력이 없는 GET은 X-Background-Request, 입력 뒤의 GET과 GET이 아닌 요청은 일반', async () => {
    const { srv, user, qc } = await typed();
    await advance(20_000);
    await qc.invalidateQueries();
    expect(srv.state.calls.filter((c) => c.method === 'GET').at(-1)!.background).toBe(true);
    await user.click(nameInput());
    await qc.invalidateQueries();
    expect(srv.state.calls.filter((c) => c.method === 'GET').at(-1)!.background).toBe(false);
  });
});

describe('어떤 401이든 같은 처리 (PM 결정 2026-12-27)', () => {
  it('403 뒤 내 정보 재조회가 401이면 가리고 로그인 창 — 같은 사용자면 입력 유지', async () => {
    const { srv, user, router } = await typed();
    srv.state.forbidSave = true;
    const original = srv.fetch;
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await original(input, init);
      if (res.status === 403) srv.state.expired = true;
      return res;
    }) as typeof fetch);
    await user.click(screen.getByRole('button', { name: '변경사항 저장' }));
    const confirm = screen.queryByRole('dialog');
    if (confirm) await user.click(within(confirm).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(coverDialog()?.querySelector('input[type="password"]')).toBeTruthy());
    expect(router.state.location.pathname).toBe('/admin/company');
    expect(nameInput().value).toBe('바꾼 이름');
  });

  it('`로그인 화면으로`: 입력이 있으면 이탈 확인이 가림 위에 뜨고 눌러 나갈 수 있다', async () => {
    const { srv, user, router } = await typed();
    srv.state.expired = true;
    await advance(31 * MIN);
    await waitFor(() => expect(coverDialog()).toBeTruthy());
    await user.click(within(coverDialog()!).getByRole('button', { name: '로그인 화면으로' }));
    const leave = await screen.findByRole('button', { name: '나가기' });
    expect(leave.closest('[data-over-cover]')).toBeTruthy();
    await user.click(leave);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(covered()).toBe(false);
  });
});

describe('서버의 남은 시간을 그대로 따른다(BE-2)', () => {
  it('절대 남은 시간이 유휴보다 짧으면 작은 쪽에 가린다', async () => {
    const srv = expiryServer();
    srv.state.absolute = 120;
    await openCompany(srv);
    srv.state.expired = true;
    await advance(1.5 * MIN);
    expect(covered()).toBe(false);
    await advance(MIN);
    await waitCovered();
  });

  it('남은 시간 0이 오면 바로 확인한다', async () => {
    const srv = expiryServer();
    srv.state.absolute = 0; // 유휴는 화면의 일반 요청이 다시 늘리므로 절대 시간으로 본다
    await openCompany(srv);
    const before = srv.state.calls.filter((c) => c.path === '/auth/me').length;
    srv.state.expired = true;
    await advance(2000);
    await waitCovered();
    expect(srv.state.calls.filter((c) => c.path === '/auth/me').length).toBeGreaterThan(before);
  });

  it('백그라운드 확인이 줄어든 값을 주면 그 값으로 다시 잡는다(30분으로 되돌리지 않는다)', async () => {
    const { srv } = await typed();
    srv.state.idle = 120;
    await advance(31 * MIN);
    await waitFor(() => expect(covered()).toBe(false));
    srv.state.expired = true;
    await advance(3 * MIN);
    await waitCovered();
  });
});

describe('만료 시각은 요청을 시작한 시각 기준(§2-2) — 응답이 늦어도 서버보다 늦게 가리지 않는다', () => {
  /** `/auth/me`를 붙든 채 화면을 연다 */
  async function openSlow(absolute: number, heldMs: number, holdNext = false) {
    const srv = expiryServer();
    srv.state.absolute = absolute;
    let release!: () => void;
    srv.state.hold = { path: '/auth/me', release: new Promise<void>((r) => (release = r)) };
    renderCompany(srv);
    await advance(heldMs);
    // `holdNext`면 뒤의 확인 요청은 답이 오지 않는다(서버의 401 없이 화면이 스스로 가리는지 본다)
    srv.state.hold = holdNext ? { path: '/auth/me', release: new Promise<void>(() => {}) } : null;
    release();
    return srv;
  }

  it('늦게 온 /auth/me의 남은 시간은 요청 시작부터 센다', async () => {
    const srv = await openSlow(120, 50_000);
    await screen.findByDisplayValue('데모 기업');
    srv.state.expired = true;
    await advance(65_000);
    expect(covered()).toBe(false);
    await advance(6_000);
    expect(covered()).toBe(true);
  });

  it('응답이 오기 전에 이미 만료 시각이 지났으면 받자마자 가린다', async () => {
    await openSlow(10, 20_000, true);
    await advance(50);
    expect(covered()).toBe(true);
  });

  it('유휴 연장도 요청 시작부터 센다', async () => {
    const srv = expiryServer();
    const { user } = await openCompany(srv);
    await user.type(nameInput(), '1');
    let release!: () => void;
    srv.state.hold = { path: '/admin/company', release: new Promise<void>((r) => (release = r)) };
    await user.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await advance(100_000);
    srv.state.hold = null;
    release();
    await advance(100);
    srv.state.expired = true;
    await advance(1_800_000 - 100_000 + 1_000);
    expect(covered()).toBe(true);
  });
});

describe('남은 초가 0·1이어도 잇따라 확인하지 않는다 (QA2-P7-02)', () => {
  const meCount = (srv: ReturnType<typeof expiryServer>) => srv.state.calls.filter((c) => c.path === '/auth/me').length;

  /** 화면 갱신이 요청 사이에 그려지도록 잘게 흘린다 */
  const run = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) await advance(10);
  };
  /** 입력 칸에 초점을 둔 채 만료를 맞는다(가림 창이 초점을 옮겼다 돌려놓는다). 확인 응답은 20ms 뒤에 온다 */
  async function atBoundary(seconds: number) {
    const srv = expiryServer();
    srv.state.absolute = 600;
    const { user } = await openCompany(srv);
    await user.click(nameInput());
    srv.state.absolute = seconds;
    srv.state.idle = seconds;
    srv.state.delayMe = 20;
    await advance(10 * MIN - 1000);
    return srv;
  }
  /** 가림이 한 번이라도 풀린 횟수 */
  function uncovers() {
    let n = 0;
    const seen = new MutationObserver((list) => {
      for (const m of list) if (!(m.target as Element).hasAttribute('data-covered')) n += 1;
    });
    seen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-covered'] });
    return () => n;
  }

  it('0초라고 하며 살아 있다고 하면 가린 채 1초에 한 번만 묻고, 401이 오면 로그인 창', async () => {
    const srv = await atBoundary(0);
    await run(1100);
    await waitCovered();
    const count = uncovers();
    const before = meCount(srv);
    await run(5000);
    expect(meCount(srv) - before).toBeLessThanOrEqual(5);
    expect(covered()).toBe(true);
    expect(count()).toBe(0);
    srv.state.expired = true;
    await run(1100);
    await waitFor(() => expect(coverDialog()?.querySelector('input[type="password"]')).toBeTruthy());
  });

  it('1초라고 하면 제때 가리되 확인은 1초 넘게 띄운다', async () => {
    const srv = await atBoundary(1);
    await run(1100);
    const before = meCount(srv);
    await run(5000);
    expect(meCount(srv) - before).toBeGreaterThan(0);
    expect(meCount(srv) - before).toBeLessThanOrEqual(5);
  });

  it('만료 확인 직후에 남은 시간이 다시 0이 돼도 가림은 늦지 않는다', async () => {
    const srv = await atBoundary(2);
    await run(2100);
    await waitFor(() => expect(covered()).toBe(false));
    srv.state.expired = true;
    await run(2100);
    expect(covered()).toBe(true);
  });
});
