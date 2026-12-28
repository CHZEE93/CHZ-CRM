// @vitest-environment jsdom
/**
 * 미저장 안내는 입력 묶음 단위다(QA2-P7-10, PM 결정): 저장 결과는 그 저장이 보낸 입력에만 적용한다. 견적 화면의 품목 표와
 * 견적 조건 창으로 본다. 가짜 서버로만 본 것이며 거절·저장·다시 읽기는 늦게 온다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/api';
import { buildRoutes } from '../src/app/routes';
import { AuthProvider } from '../src/auth/AuthProvider';
import { INPUT_LOST_TEXT } from '../src/forms/unsaved';
import { json, problem } from './helpers/fakeFetch';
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
const el = async (selector: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(selector);
    expect(found, selector).toBeTruthy();
    return found!;
  });

interface Plan {
  /** 다음 저장의 답. 없으면 가짜 서버가 늦게 성공한다 */
  fail: 500 | 404 | null;
  writeMs: number;
  /** 견적이 다른 사람에게 넘어갔다 */
  gone: boolean;
}

async function boot() {
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const inner = createQuotationServer().fetch;
  const plan: Plan = { fail: null, writeMs: 50, gone: false };
  const writes: string[] = [];
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const method = init?.method ?? 'GET';
    if (p.endsWith('/auth/me'))
      return json({ user: { id: 'u-eunsol', email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: ['SALES_REP'], roleRefs: [], permissions: grantsFor('SALES_REP'), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
    const save = method !== 'GET' && !p.endsWith('/calculate');
    if (save) {
      const { fail, writeMs } = plan;
      await wait(writeMs);
      writes.push(`${method} ${p.split('/').pop()} ${fail ?? 'ok'}`);
      if (fail === 404) return problem(404, 'NOT_FOUND');
      if (fail === 500) return problem(500, 'INTERNAL_ERROR');
    }
    if (plan.gone && method === 'GET' && p.includes(`/quotations/${QID}`)) {
      await wait(30);
      return problem(404, 'NOT_FOUND');
    }
    return inner(input, init);
  }) as typeof fetch);
  const qc = createQueryClient();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={createMemoryRouter(buildRoutes(), { initialEntries: [`/quotes/${QID}`] })} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  const lineField = async () => (await el('[data-slot="quotation-document"] input[inputmode]')) as HTMLInputElement;
  await lineField();

  /** A: 품목 표를 고친다 */
  const typeLines = async () => {
    await user.type(await lineField(), '7');
    await pause(30);
  };
  const saveLines = async () => {
    const button = await waitFor(() => {
      const b = document.querySelector<HTMLButtonElement>('[data-action="save-lines"]')!;
      expect(b.disabled).toBe(false);
      return b;
    });
    await user.click(button);
  };
  /** B: 견적 조건 창을 열어 고친다 */
  const typeConditions = async () => {
    await user.click(await el('[data-action="update"]'));
    await user.type(await el('.c-layer textarea'), 'QAINPUT');
  };
  const saveConditions = async () => void (await user.click(await el('.c-layer [data-action="submit"]')));
  /** 다른 세션의 이관 뒤 창에 돌아온다 */
  const leave = async () => {
    plan.gone = true;
    await act(async () => void qc.invalidateQueries());
  };
  const lost = async () => {
    await waitFor(() => expect(document.querySelector('[data-slot="quotation-document"]')).toBeNull(), { timeout: 2000 });
    await pause(600);
    return document.body.textContent!.includes(INPUT_LOST_TEXT);
  };
  return { plan, writes, typeLines, saveLines, typeConditions, saveConditions, leave, lost };
}

describe('품목을 적은 채 견적 조건 저장이 성공한다', () => {
  it('그 뒤 다시 읽혀 화면이 내려가면 미저장 줄이 있다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.typeConditions();
    await t.saveConditions();
    await pause(400);
    expect(t.writes).toHaveLength(1);
    await t.leave();
    expect(await t.lost()).toBe(true);
  });

  it('그 뒤 품목 저장이 404면 미저장 줄이 있다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.typeConditions();
    await t.saveConditions();
    await pause(400);
    t.plan.fail = 404;
    t.plan.gone = true;
    await t.saveLines();
    expect(await t.lost()).toBe(true);
  });

  it.each([null, 500] as const)('조건 저장(결과 %s)의 답을 기다리는 중에 내려가도 미저장 줄이 있다', async (fail) => {
    const t = await boot();
    await t.typeLines();
    await t.typeConditions();
    t.plan.writeMs = 500;
    t.plan.fail = fail;
    await t.saveConditions();
    await t.leave();
    expect(await t.lost()).toBe(true);
    expect(t.writes).toHaveLength(1);
  });
});

describe('두 묶음을 잇달아 저장해 하나만 성공한다', () => {
  it('조건 저장은 실패, 품목 저장은 성공 — 조건을 적은 채 내려가면 줄이 있다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.saveLines();
    await pause(500);
    await t.typeConditions();
    t.plan.fail = 500;
    await t.saveConditions();
    await pause(300);
    await t.leave();
    await waitFor(() => expect(document.querySelector('.c-layer')).toBeNull(), { timeout: 2000 });
    expect(await t.lost()).toBe(true);
  });

  it('조건 저장은 성공, 품목 저장은 실패 — 품목을 적은 채 내려가면 줄이 있다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.typeConditions();
    await t.saveConditions();
    await pause(400);
    t.plan.fail = 500;
    await t.saveLines();
    await pause(300);
    await t.leave();
    expect(await t.lost()).toBe(true);
    expect(t.writes.map((w) => w.split(' ').pop())).toEqual(['ok', '500']);
  });

  it('둘 다 성공하면 줄이 없다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.typeConditions();
    await t.saveConditions();
    await pause(400);
    await t.saveLines();
    await pause(500);
    await t.leave();
    expect(await t.lost()).toBe(false);
  });
});

describe('품목 저장의 성공은 적어 둔 조건에 쓰이지 않는다', () => {
  it('품목을 저장한 뒤 조건을 적고 내려가면 줄이 있다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.saveLines();
    await pause(500);
    await t.typeConditions();
    await t.leave();
    expect(await t.lost()).toBe(true);
  });
});

describe('같은 묶음을 두 번 저장한다', () => {
  it('첫 저장 성공 뒤 다시 적고 내려가면 줄이 있다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.saveLines();
    await pause(500);
    expect(t.writes).toHaveLength(1);
    await t.typeLines();
    await t.leave();
    expect(await t.lost()).toBe(true);
  });

  it('두 번째 저장의 답을 기다리다 내려가고 그 저장이 성공하면 줄이 없다', async () => {
    const t = await boot();
    await t.typeLines();
    await t.saveLines();
    await pause(500);
    await t.typeLines();
    t.plan.writeMs = 500;
    await t.saveLines();
    await t.leave();
    expect(await t.lost()).toBe(false);
    expect(t.writes).toHaveLength(2);
  });
});
