// 「412 → 최신 내용 불러오기 → 저장」의 규칙(screen-spec §10 저장의 바탕):
//   (1) 고치지 않은 칸은 최신 값을 보이고 비교 기준도 최신 값이다 (2) 고친 칸은 입력이 남는다
//   (3) 불러온 뒤 적은 값은 연 때의 값과 같아도 최신 값과 다르면 보낸다 (4) 보이는 값과 저장되는 값이 다른 칸이 없다
//   (5) 불러오기를 누른 때부터 새 값이 화면에 닿을 때까지 저장이 막힌다(버튼·Enter). 그동안 적은 값은 고친 칸이다
//   (6) 불러오기가 실패하면 값·비교 기준·version 모두 그대로다(다시 저장하면 처음 version이라 412)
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
/** 저장 전 확인 창 */
const CONFIRM = '[data-action="widen-confirm"], [data-action="company-confirm"]';

export type Body = Record<string, unknown>;

export type ReloadSurface = Surface & {
  /** 사용자가 고치는 칸(선택자, 적을 값). 값이 없으면 누른다. 빈 배열이면 고치지 않고 저장한다 */
  mine: readonly (readonly [string, string?])[];
  /** 남이 바꾼 것 — 다시 읽는 응답의 객체마다 부른다 */
  others: (o: Body) => void;
  /** 불러온 뒤 더 손대지 않고 저장한 본문 — 내가 고친 칸이 실리는 것까지 본다 */
  check: (body: Body) => void;
  /**
   * 남이 바꾼 칸 하나. 더 손대지 않으면 `latest`가 보여야 하고, 연 때의 값을 다시 적으면 그 값이 보낸 본문에 있어야 한다.
   * `mine`에 있는 칸이면(칸이 하나뿐인 창) 내 입력이 남고, 다시 적는 경우만 본다.
   */
  field?: { at: string; latest: string; sent: (body: Body) => unknown; as?: (shown: string) => unknown };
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

const shownValue = (el: HTMLInputElement) => (el.type === 'checkbox' ? String(el.checked) : el.value);

export function describeReloadUntouched(surfaces: readonly ReloadSurface[]) {
  const cases: (readonly [string, '안 적음' | '다시 적음' | '불러오는 중' | '불러오기 실패', '바로 옴' | '늦게 옴' | '실패', ReloadSurface])[] = surfaces.flatMap((s) =>
    (['안 적음', '다시 적음'] as const)
      .filter((v) => (v === '다시 적음' ? !!s.field : !s.field || !s.mine.some(([at]) => at === s.field!.at)))
      .flatMap((variant) => (['바로 옴', '늦게 옴'] as const).map((when) => [s.name, variant, when, s] as const)),
  );
  cases.push(...surfaces.flatMap((s) => [[s.name, '불러오는 중', '늦게 옴', s] as const, [s.name, '불러오기 실패', '실패', s] as const]));
  it.each(cases)('%s(%s) — 다시 읽은 응답이 %s: 보이는 값과 저장하는 값이 같다', async (_name, variant, when, s) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
    sessionStorage.clear();
    const inner = s.server();
    const role = s.role ?? 'SALES_MANAGER';
    let changed = false;
    let gate: Promise<void> | null = null;
    let broken = false;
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
      if (broken) return problem(500, 'INTERNAL_ERROR');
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
      if (field.type === 'date' || field.type === 'datetime-local') return void fireEvent.change(field, { target: { value } });
      await user.clear(field);
      if (value) await user.type(field, value);
    };
    await find(SUBMIT);
    await pause(30);
    const opening = s.field ? shownValue(await find(s.field.at)) : '';
    if (s.field) expect(opening, '연 때의 값은 남이 바꿀 값과 다르다').not.toBe(s.field.latest);
    for (const [selector, value] of s.mine) await enter(selector, value);
    await pause(30);
    const submit = async () => {
      // 확인 창이 열린 채 412를 받았으면 그 창의 저장을 다시 누른다
      const open = document.querySelector<HTMLButtonElement>(CONFIRM);
      if (open) {
        await waitFor(() => expect(open.disabled, '확인 창의 저장 버튼').toBe(false));
        fireEvent.click(open);
        return pause(30);
      }
      const button = await find(SUBMIT);
      await waitFor(() => expect((button as unknown as HTMLButtonElement).disabled, '저장 버튼').toBe(false));
      fireEvent.click(button);
      await pause(30);
      const confirm = document.querySelector<HTMLButtonElement>(CONFIRM);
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
    /** 입력 칸을 다른 값으로 바꾸지 않고 다시 적는다(체크는 두 번 누른다) */
    const retype = async () => {
      const el = await find(s.field!.at);
      if (el.type === 'checkbox') {
        await user.click(el);
        await user.click(await find(s.field!.at));
      } else if (el.type === 'date') {
        // 날짜 고르기는 같은 값으로는 바뀌지 않는다 — 다른 날을 골랐다가 되돌린다
        const now = el.value;
        fireEvent.change(el, { target: { value: '2001-01-01' } });
        fireEvent.change(el, { target: { value: now } });
      } else await enter(s.field!.at, el.tagName === 'SELECT' ? el.value : el.value.replace(/,(?=\d{3})/g, ''));
      await pause(30);
      return shownValue(await find(s.field!.at));
    };
    const reloadGone = () => waitFor(() => expect([...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === RELOAD), '불러오기가 끝났다').toHaveLength(0));
    /** 버튼과 Enter(폼 제출) — 둘 다 아무것도 보내지 않아야 한다 */
    const pressBoth = async () => {
      const button = document.querySelector<HTMLButtonElement>(CONFIRM) ?? scope().querySelector<HTMLButtonElement>(SUBMIT);
      expect(button?.disabled, '불러오는 동안의 저장 버튼').toBe(true);
      fireEvent.click(button!);
      const form = button!.closest('form');
      if (form) fireEvent.submit(form);
      await pause(30);
      expect(writes, '불러오는 동안 나간 저장').toHaveLength(sentBefore);
    };
    if (variant === '불러오기 실패') {
      broken = true;
      fireEvent.click(reload);
      // 잠금이 풀릴 때까지(읽기가 실패로 끝날 때까지)
      await waitFor(() => expect((document.querySelector<HTMLButtonElement>(CONFIRM) ?? scope().querySelector<HTMLButtonElement>(SUBMIT))?.disabled).toBe(false));
      broken = false;
      if (s.field && !s.mine.some(([at]) => at === s.field!.at)) expect(shownValue(document.querySelector<HTMLInputElement>(s.field.at)!), '실패하면 연 때의 값').toBe(opening);
      await submit();
      await waitFor(() => expect(writes).toHaveLength(sentBefore + 1));
      expect(writes.at(-1)!.ifMatch, '실패한 뒤의 저장은 처음 version').toBeLessThan(OTHERS);
      return;
    }
    if (variant === '불러오는 중') {
      let release = () => {};
      gate = new Promise<void>((r) => (release = r));
      fireEvent.click(reload);
      await pressBoth();
      // 확인 창이 떠 있으면 뒤의 칸은 손댈 수 없다
      const typing = !!s.field && !document.querySelector(CONFIRM);
      const typed = typing ? await retype() : '';
      await pressBoth();
      await act(async () => release());
      gate = null;
      await reloadGone();
      await submit();
      await waitFor(() => expect(writes).toHaveLength(sentBefore + 1));
      expect(writes.at(-1)!.ifMatch, '불러온 뒤의 version').toBeGreaterThanOrEqual(OTHERS);
      if (typing) {
        const as = s.field!.as ?? ((v: string) => v);
        expect(as(String(s.field!.sent(writes.at(-1)!.body))), '불러오는 동안 적은 값은 고친 칸이다').toEqual(as(typed));
      } else s.check(writes.at(-1)!.body);
      return;
    }
    let release = () => {};
    if (when === '늦게 옴') gate = new Promise<void>((r) => (release = r));
    fireEvent.click(reload);
    await pause(when === '늦게 옴' ? 150 : 30);
    await act(async () => release());
    gate = null;
    await pause(300);
    if (s.kept) expect((await find(s.kept[0])).value, '적은 값').toBe(s.kept[1]);
    let typed = opening;
    if (s.field && variant === '다시 적음') {
      const el = await find(s.field.at);
      if (el.type === 'checkbox') await user.click(el);
      else await enter(s.field.at, el.tagName === 'SELECT' || el.type === 'date' ? opening : opening.replace(/,(?=\d{3})/g, ''));
      await pause(30);
      typed = shownValue(await find(s.field.at));
    } else if (s.field) {
      expect(shownValue(await find(s.field.at)), '고치지 않은 칸에 보이는 값').toBe(s.field.latest);
    }
    await submit();
    await waitFor(() => expect(writes).toHaveLength(sentBefore + 1));
    expect(writes.at(-1)!.ifMatch, '불러온 뒤의 version').toBeGreaterThanOrEqual(OTHERS);
    if (variant === '다시 적음') {
      const as = s.field!.as ?? ((v: string) => v);
      expect(as(String(s.field!.sent(writes.at(-1)!.body))), '다시 적은 값을 보낸다').toEqual(as(typed));
    } else s.check(writes.at(-1)!.body);
  }, 20000);
}
