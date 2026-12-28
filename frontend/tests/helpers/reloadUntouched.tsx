// 「412 → 최신 내용 불러오기 → 저장」에서 사용자가 고치지 않은 칸은 최신 값으로 바뀌거나 보내지 않는다(PM 규칙).
// 남의 저장은 다시 읽는 응답의 칸을 바꾸고 version에 OTHERS를 더해 흉내 낸다. 쓰기는 늘 412로 답하고 보낸 본문만 본다.
import { act, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { json, problem } from './fakeFetch';
import { open, type Surface } from './lostInput';
import { grantsFor } from './permissionTable';
import { SESSION } from './session';

const OTHERS = 1000;
const RELOAD = '최신 내용 불러오기';
const SUBMIT = '[data-action="submit"], [data-action="save-company"], [data-action="update-permissions"], [data-action="move-confirm"]';

export type Body = Record<string, unknown>;

export type ReloadSurface = Surface & {
  /** 사용자가 고치는 칸(선택자, 적을 값). 값이 없으면 누른다. 빈 배열이면 고치지 않고 저장한다 */
  mine: readonly (readonly [string, string?])[];
  /** 남이 바꾼 것 — 다시 읽는 응답의 객체마다 부른다 */
  others: (o: Body) => void;
  /** 불러온 뒤의 저장 본문 */
  check: (body: Body) => void;
  /** 불러온 뒤 그 칸을 원래 값으로 되돌려 놓는다(되돌린 칸은 고치지 않은 것이다) */
  revert?: readonly [string, string];
  /** 불러오기 전에 그대로 한 번 더 누른다(처음 version이어야 한다) */
  pressAgain?: boolean;
  /** 불러온 뒤에도 남아 있어야 하는 적은 값(선택자, 값) */
  kept?: readonly [string, string];
};

const pause = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) await act(() => new Promise<void>((r) => setTimeout(r, 10)));
};

const apply = (v: unknown, others: (o: Body) => void): void => {
  if (!v || typeof v !== 'object') return;
  const o = v as Body;
  Object.values(o).forEach((x) => apply(x, others));
  if (Array.isArray(o)) return;
  others(o);
  if (typeof o.version === 'number' && o.version < OTHERS) o.version += OTHERS;
};

export function describeReloadUntouched(surfaces: readonly ReloadSurface[]) {
  const cases = surfaces.flatMap((s) => (['바로 옴', '늦게 옴'] as const).map((when) => [s.name, when, s] as const));
  it.each(cases)('%s — 다시 읽은 응답이 %s: 고치지 않은 칸은 최신 값이거나 보내지 않는다', async (_name, when, s) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
    sessionStorage.clear();
    const inner = s.server();
    const role = s.role ?? 'SALES_MANAGER';
    let changed = false;
    let gate: Promise<void> | null = null;
    const writes: { body: Body; ifMatch: number }[] = [];
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://x').pathname.replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      if (p.endsWith('/auth/me')) return json({ user: { id: s.userId ?? (role === 'SALES_REP' ? 'u-eunsol' : 'u-manager'), email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: [role], roleRefs: [], permissions: grantsFor(role), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
      if (method !== 'GET' && !p.endsWith('/calculate')) {
        writes.push({ body: JSON.parse(String(init?.body ?? '{}')) as Body, ifMatch: Number(new Headers(init?.headers).get('If-Match')?.replace(/\D/g, '')) });
        return problem(412, 'VERSION_CONFLICT', { currentVersion: OTHERS + 1 });
      }
      const res = await inner(input, init);
      if (method !== 'GET') return res;
      if (gate) await gate;
      if (!changed || !res.ok) return res;
      const body = await res.clone().json();
      apply(body, s.others);
      const headers = new Headers(res.headers);
      const tag = headers.get('ETag');
      if (tag) headers.set('ETag', `"${(Number(tag.replace(/\D/g, '')) % OTHERS) + OTHERS}"`);
      return new Response(JSON.stringify(body), { status: res.status, headers });
    }) as typeof fetch);

    await open(s);
    const user = userEvent.setup();
    const scope = () => [...document.querySelectorAll<HTMLElement>('.c-layer')].at(-1) ?? document.querySelector<HTMLElement>('main')!;
    const find = async (selector: string) =>
      waitFor(() => {
        const found = scope().querySelector<HTMLInputElement>(selector);
        expect(found, selector).toBeTruthy();
        return found!;
      });
    const enter = async (selector: string, value?: string) => {
      const field = await find(selector);
      if (value === undefined) return user.click(field);
      if (field.tagName === 'SELECT') return user.selectOptions(field, value);
      await user.clear(field);
      if (value) await user.type(field, value);
    };
    await find(SUBMIT);
    for (const [selector, value] of s.mine) await enter(selector, value);
    await pause(30);
    const submit = async () => {
      const button = await find(SUBMIT);
      await waitFor(() => expect((button as unknown as HTMLButtonElement).disabled, '저장 버튼').toBe(false));
      fireEvent.click(button);
      // 저장 전 확인 창(권한이 넓어짐 등)
      await pause(30);
      const confirm = document.querySelector<HTMLButtonElement>('[data-action="widen-confirm"]');
      if (confirm) fireEvent.click(confirm);
    };

    changed = true;
    await submit();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.ifMatch, '처음 저장은 연 때의 version').toBeLessThan(OTHERS);
    if (s.pressAgain) {
      await pause(60);
      await submit();
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1]!.ifMatch, '불러오기 전에 다시 누름').toBeLessThan(OTHERS);
      await pause(60);
    }
    const sentBefore = writes.length;
    const reload = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === RELOAD);
      expect(found, RELOAD).toBeTruthy();
      return found!;
    });
    let release = () => {};
    if (when === '늦게 옴') gate = new Promise<void>((r) => (release = r));
    fireEvent.click(reload);
    await pause(when === '늦게 옴' ? 150 : 30);
    await act(async () => release());
    gate = null;
    await pause(300);
    if (s.revert) {
      await enter(...s.revert);
      await pause(30);
      const button = scope().querySelector<HTMLButtonElement>(SUBMIT)!;
      if (button.disabled) return; // 보내지 않는다
    }
    if (s.kept) expect((await find(s.kept[0])).value, '적은 값').toBe(s.kept[1]);
    await submit();
    await waitFor(() => expect(writes).toHaveLength(sentBefore + 1));
    expect(writes.at(-1)!.ifMatch, '불러온 뒤의 version').toBeGreaterThanOrEqual(OTHERS);
    s.check(writes.at(-1)!.body);
  }, 20000);
}
