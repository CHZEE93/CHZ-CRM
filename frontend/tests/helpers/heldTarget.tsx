// 「남이 먼저 저장 → 화면이 다시 읽음 → 내가 저장」(forms/basis.ts) — 저장은 창을 열거나 입력을 시작할 때의 대상·version으로만 나간다.
// 남의 저장은 응답의 version에 OTHERS를 더해 흉내 낸다. 쓰기는 늘 412로 답하고, 서버에 닿은 If-Match만 본다.
import { act, fireEvent, waitFor } from '@testing-library/react';
import type { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { json, problem } from './fakeFetch';
import { fill, type Surface } from './lostInput';
import { grantsFor } from './permissionTable';
import { SESSION } from './session';

const OTHERS = 1000;
const RELOAD = '최신 내용 불러오기';

export type HeldSurface = Surface & {
  noInput?: boolean;
  /** 412를 받으면 창이 닫힌다(다시 고르게 한다) */
  closes?: boolean;
  /** 남이 새 개정을 만든 것으로 흉내 낸다 — 개정 번호만 바뀌고 version 숫자는 옛 것과 같다 */
  newRevision?: boolean;
};

const change = (v: unknown, s: HeldSurface): void => {
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if (s.newRevision) {
    for (const k of ['revisionNo', 'latestRevisionNo']) if (typeof o[k] === 'number' && (o[k] as number) < 100) o[k] = (o[k] as number) + 100;
  } else if (typeof o.version === 'number' && o.version < OTHERS) o.version += OTHERS;
  Object.values(o).forEach((x) => change(x, s));
};

// 긴 act 하나로 기다리면 화면 반영이 끝날 때까지 밀려 「창이 먼저 닫히고 응답이 나중에」 순서가 나오지 않는다 — 짧게 나눠 기다린다
const pause = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) await act(() => new Promise<void>((r) => setTimeout(r, 10)));
};

export function describeHeldTarget(surfaces: readonly HeldSurface[]) {
  const cases = surfaces.flatMap((s) => (['다시 읽은 뒤 저장', '다시 읽기 응답이 입력 뒤에 늦게 옴'] as const).map((when) => [s.name, when, s] as const));
  it.each(cases)('%s — %s: 처음 읽은 대상·version으로만 저장한다', async (_name, when, s) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
    sessionStorage.clear();
    const inner = s.server();
    const role = s.role ?? 'SALES_MANAGER';
    let others = false;
    let armed = false;
    let holding = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let changedReads = 0;
    const writes: { path: string; ifMatch: number; body: string }[] = [];
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://x').pathname.replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      if (p.endsWith('/auth/me')) return json({ user: { id: s.userId ?? (role === 'SALES_REP' ? 'u-eunsol' : 'u-manager'), email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: [role], roleRefs: [], permissions: grantsFor(role), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false });
      if (armed && method !== 'GET' && !p.endsWith('/calculate')) {
        writes.push({ path: p, ifMatch: Number(new Headers(init?.headers).get('If-Match')?.replace(/\D/g, '')), body: String(init?.body ?? '') });
        return problem(412, 'VERSION_CONFLICT', { currentVersion: OTHERS + 1 });
      }
      const wait = holding && method === 'GET';
      const res = await inner(input, init);
      if (wait) await gate;
      if (!others || !res.ok || method !== 'GET') return res;
      const body = await res.clone().json();
      const before = JSON.stringify(body);
      change(body, s);
      if (JSON.stringify(body) === before) return res;
      changedReads += 1;
      const headers = new Headers(res.headers);
      const tag = headers.get('ETag');
      if (tag && !s.newRevision) headers.set('ETag', `"${Number(tag.replace(/\D/g, '')) + OTHERS}"`);
      return new Response(JSON.stringify(body), { status: res.status, headers });
    }) as typeof fetch);

    const reread = (qc: QueryClient) => qc.refetchQueries({ type: 'active' });
    let reading: Promise<unknown> | undefined;
    const f = await fill(s, s.noInput, when === '다시 읽은 뒤 저장' ? undefined : async (qc) => {
      // 첫 읽기가 끝나 화면이 선 다음에 붙잡는다
      await waitFor(() => expect(document.querySelector('.c-layer button, main input:not(:disabled), main select:not(:disabled)')).toBeTruthy());
      await waitFor(() => expect(qc.isFetching()).toBe(0));
      others = true;
      holding = true;
      reading = reread(qc);
      await pause(20);
      holding = false;
    });
    if (reading) {
      await act(async () => {
        release();
        await reading;
      });
    } else {
      others = true;
      await act(() => reread(f.qc));
    }
    await pause(60);
    expect(changedReads, '다시 읽지 않았다').toBeGreaterThan(0);

    armed = true;
    const press = async () => {
      const sent = writes.length;
      // 412 뒤에도 남아 있는 저장 전 확인 창(넓어지는 권한)은 그 창의 버튼을 다시 누른다
      const confirm = document.querySelector<HTMLButtonElement>('[data-action="widen-confirm"]');
      if (confirm) fireEvent.click(confirm);
      else await f.submit(() => writes.length > sent);
      await waitFor(() => expect(writes.length).toBeGreaterThan(sent));
      await pause(60);
    };
    await press();
    const first = writes[0]!;
    expect(first.ifMatch, `${first.path} If-Match`).toBeLessThan(OTHERS);
    if (s.newRevision) {
      expect(first.path).not.toMatch(/revisions\/1\d\d/);
      expect(first.body).not.toMatch(/RevisionNo":1\d\d/);
      return;
    }
    if (s.closes) return;

    // 412 뒤 그대로 다시 눌러도 같은 version — 조용히 덮어쓰지 않는다(버튼을 잠그는 화면도 있다)
    expect(f.button.isConnected, '412 뒤에도 창의 저장 버튼이 있다').toBe(true);
    if (!(f.button as HTMLButtonElement).disabled) {
      await press();
      expect(writes.at(-1)!.ifMatch, '412 뒤 다시 저장').toBeLessThan(OTHERS);
    }
    // 최신 내용을 불러온 뒤에만 새 version
    const reload = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === RELOAD);
    expect(reload, RELOAD).toBeTruthy();
    fireEvent.click(reload!);
    await pause(250);
    await press();
    expect(writes.at(-1)!.ifMatch, '불러온 뒤 저장').toBeGreaterThanOrEqual(OTHERS);
  }, 20000);
}
