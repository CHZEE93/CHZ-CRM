// @vitest-environment jsdom
/** QA2-P7-14: 412 뒤 불러오기에서 주소 목록은 한 칸이다 — 고친 목록은 내 것 그대로(줄 수 포함), 안 고친 목록은 최신 값 */
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { problem } from './helpers/fakeFetch';
import { openSurface } from './helpers/lostInput';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Line = Record<string, unknown> & { line1: string };
const addr = (line1: string, extra: Partial<Line> = {}): Line => ({ type: 'BILLING', postalCode: '', line1, line2: '', city: '', country: 'KR', isDefault: false, ...extra });
const type_ = async (at: string, value: string) => {
  const user = userEvent.setup();
  const el = document.querySelector<HTMLInputElement>(`.c-layer [name="${at}"]`)!;
  expect(el, at).toBeTruthy();
  await user.clear(el);
  if (value) await user.type(el, value);
};
const click = (selector: string) => act(async () => void fireEvent.click(document.querySelector(`.c-layer ${selector}`)!));
const shown = () => [...document.querySelectorAll<HTMLElement>('.c-layer [data-address-row]')].map((r) => r.querySelector<HTMLInputElement>('input[name$=".line1"]')!.value);
const save = () => document.querySelector<HTMLButtonElement>('.c-layer [data-action="submit"]')!;
const text = () => document.querySelector('.c-layer')!.textContent!;

async function start(opening: Line[], others: Line[], late: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  let changed = false;
  let gate: Promise<void> | null = null;
  const patches: { body: { name?: string; addresses?: Line[] }; ifMatch: string }[] = [];
  const server = () => {
    const inner = createFakeCustomerServer({ role: 'manager' }).fetch;
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://x').pathname.replace('/api/v1', '');
      if (p === '/accounts/a-0031' && init?.method === 'PATCH') {
        patches.push({ body: JSON.parse(String(init.body)), ifMatch: new Headers(init.headers).get('If-Match')! });
        return problem(412, 'VERSION_CONFLICT', { currentVersion: 99 });
      }
      const res = await inner(input, init);
      if (p !== '/accounts/a-0031' || !res.ok) return res;
      if (gate) await gate;
      const body = await res.clone().json();
      body.addresses = changed ? others : opening;
      if (changed) body.version = 99;
      const headers = new Headers(res.headers);
      if (changed && headers.get('ETag')) headers.set('ETag', '"99"');
      return new Response(JSON.stringify(body), { status: res.status, headers });
    }) as typeof fetch;
  };
  await openSurface({ name: '고객사 수정', path: '/accounts/a-0031', open: ['수정'], server, read: 'account.read', target: /accounts/ });
  await waitFor(() => expect(shown()).toEqual(opening.map((a) => a.line1)));
  return {
    patches,
    /** 저장(412) → `최신 내용 불러오기`가 끝날 때까지 */
    async reload() {
      changed = true;
      const before = patches.length;
      await waitFor(() => expect(save().disabled).toBe(false));
      await click('[data-action="submit"]');
      await waitFor(() => expect(patches).toHaveLength(before + 1));
      const button = await waitFor(() => {
        const b = [...document.querySelectorAll<HTMLButtonElement>('.c-layer button')].find((x) => x.textContent === '최신 내용 불러오기')!;
        expect(b).toBeTruthy();
        return b;
      });
      let open = () => {};
      if (late) gate = new Promise<void>((r) => (open = r));
      await act(async () => void fireEvent.click(button));
      if (late) {
        expect(save().disabled, '불러오는 동안').toBe(true);
        gate = null;
        await act(async () => open());
      }
      await waitFor(() => expect(text()).toContain('다른 사용자가 바꾼 최신 값'));
    },
    async saveAgain() {
      const before = patches.length;
      expect(text()).not.toContain('필수 항목');
      await waitFor(() => expect(save().disabled, '불러온 뒤 저장 단추').toBe(false));
      await click('[data-action="submit"]');
      await waitFor(() => expect(patches).toHaveLength(before + 1));
      expect(patches.at(-1)!.ifMatch).toBe('"99"');
      return patches.at(-1)!.body;
    },
  };
}

const ONE = [addr('처음 1')];
const TWO = [addr('처음 1'), addr('처음 2')];
const lines = (b: { addresses?: Line[] }) => b.addresses?.map((a) => a.line1);

interface Case {
  name: string;
  opening: Line[];
  others: Line[];
  mine: () => Promise<void>;
  expected: string[];
}

const EDITED: Case[] = [
  { name: '내가 고침, 남이 고치고 줄을 더함(QA 사례)', opening: ONE, others: [addr('남의 1'), addr('남의 2')], mine: () => type_('addresses.0.line1', '내 1'), expected: ['내 1'] },
  { name: '내가 고침, 남이 줄만 더함', opening: ONE, others: [addr('처음 1'), addr('남의 2')], mine: () => type_('addresses.0.line1', '내 1'), expected: ['내 1'] },
  { name: '내가 고침, 남이 줄을 지움', opening: TWO, others: [addr('남의 1')], mine: () => type_('addresses.1.line1', '내 2'), expected: ['처음 1', '내 2'] },
  { name: '내가 고침, 남이 다 지움', opening: ONE, others: [], mine: () => type_('addresses.0.line1', '내 1'), expected: ['내 1'] },
  {
    name: '내가 줄을 더함, 남이 고침', opening: ONE, others: [addr('남의 1')],
    mine: async () => {
      await click('[data-action="add-address"]');
      await type_('addresses.1.line1', '내 2');
    },
    expected: ['처음 1', '내 2'],
  },
  { name: '내가 줄을 지움, 남이 고치고 더함', opening: TWO, others: [addr('남의 1'), addr('남의 2'), addr('남의 3')], mine: () => click('[aria-label="주소 2 삭제"]'), expected: ['처음 1'] },
];

describe.each([['바로 옴', false], ['늦게 옴', true]] as const)('다시 읽은 응답이 %s', (_w, late) => {
  it.each(EDITED)('$name: 내 목록이 그대로 보이고 그대로 저장된다', async (c) => {
    const s = await start(c.opening, c.others, late);
    await c.mine();
    await s.reload();
    await waitFor(() => expect(shown()).toEqual(c.expected));
    expect(lines(await s.saveAgain())).toEqual(c.expected);
  });

  it('불러온 뒤 내 줄을 다시 적고 지워도 보이는 것과 보내는 것이 같다', async () => {
    const s = await start(ONE, [addr('남의 1'), addr('남의 2')], late);
    await click('[data-action="add-address"]');
    await type_('addresses.1.line1', '내 2');
    await s.reload();
    await type_('addresses.1.line1', '다시 2');
    await click('[aria-label="주소 1 삭제"]');
    expect(shown()).toEqual(['다시 2']);
    expect(lines(await s.saveAgain())).toEqual(['다시 2']);
  });

  it.each([
    ['남이 고치고 더함', ONE, [addr('남의 1'), addr('남의 2')]],
    ['남이 지움', TWO, [addr('남의 1')]],
  ] as const)('안 고친 목록(%s): 최신 목록을 보이고 보내지 않는다', async (_n, opening, others) => {
    const s = await start([...opening], [...others], late);
    await type_('name', '내 표시명');
    await s.reload();
    await waitFor(() => expect(shown()).toEqual(others.map((a) => a.line1)));
    expect(await s.saveAgain()).toEqual({ name: '내 표시명' });
  });
});
