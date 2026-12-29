// 입력 미저장 안내 확인 공통(lost-input-matrix, 관리·상품·연동 화면 시험) — 가짜 서버로만 본다. 바뀐 뒤의 응답은 늦게 온다.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../src/api';
import { buildRoutes } from '../../src/app/routes';
import { AuthProvider } from '../../src/auth/AuthProvider';
import { INPUT_LOST_TEXT } from '../../src/forms/unsaved';
import { json, problem } from './fakeFetch';
import { grantsFor } from './permissionTable';
import { SESSION } from './session';

type RoleCode = Parameters<typeof grantsFor>[0];

export interface Surface {
  name: string;
  path: string;
  server: () => typeof fetch;
  /** 차례로 누를 것(글자 앞부분, `[`가 있으면 CSS 선택자) */
  open: string[];
  read: string;
  /** 대상의 GET */
  target: RegExp;
  role?: RoleCode;
  /** 로그인한 사용자 id(기본은 역할에 맞춘 값) */
  userId?: string;
  /** 1100px 이상에서만 열리는 화면 */
  wide?: boolean;
  /** 대상 조회가 하나뿐인 문서(설정·단계 목록)라 404가 없다 */
  noDetail404?: boolean;
}

export const TRIGGERS = ['404', '403', '범위 축소(계속 보임)', '범위 축소(안 보임)'] as const;
export type Trigger = (typeof TRIGGERS)[number];

/** 적을 칸 — 글자 칸이 먼저, 없으면 날짜·금액·선택 칸 */
const FIELDS = [
  'textarea:not(:disabled):not([readonly])',
  'input:is([type="text"], :not([type])):not(:disabled):not([readonly]):not([role="combobox"]):not([inputmode])',
  'input[inputmode]:not(:disabled):not([readonly]):not([role="combobox"])',
  'input[type="date"]:not(:disabled)',
  'input[type="datetime-local"]:not(:disabled)',
  'select:not(:disabled)',
  'input[type="checkbox"]:not(:disabled)',
];
const textOf = (b: Element) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim();
const clickables = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="menu"] button, [role="menuitem"], main button, [data-activity-open]')];
// 긴 act 하나로 기다리면 화면 반영이 끝날 때까지 밀려 「창이 먼저 닫히고 응답이 나중에」 순서가 나오지 않는다 — 짧게 나눠 기다린다
const pause = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) await act(() => new Promise<void>((r) => setTimeout(r, 10)));
};

/** `saveStatus`를 주면 권한·대상을 바꾸지 않고, 입력한 뒤 저장을 눌러 그 상태로 거절한다(대상의 GET도 그 뒤로 같다) */
export async function run(s: Surface, trigger: Trigger | null, opts: { saveStatus?: 404 | 403; /** 403을 단건 재조회에서 받고 그 뒤 내 정보를 다시 읽는다(창 복귀) */ refetch?: boolean; meMs?: number;  /** 권한이 바뀌기 전에 사용자가 창을 닫는다(변경 확인 포함) */ closeFirst?: boolean } = {}) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const inner = s.server();
  let changed = false;
  let saving = false;
  const role: RoleCode = s.role ?? 'SALES_MANAGER';
  const me = () => ({
    user: { id: s.userId ?? (role === 'SALES_REP' ? 'u-eunsol' : 'u-manager'), email: 'a@example.invalid', displayName: '지' },
    company: { id: 'c', name: '테스트' },
    roles: [role],
    roleRefs: [],
    permissions: grantsFor(role)
      .filter((g) => !(changed && trigger === '403' && g.permission === s.read))
      // 처음에는 기업 전체로 둔다 — 원래 본인 범위인 역할은 좁혀도 바뀌는 것이 없어 시험이 비게 된다
      .map((g) => (g.permission === s.read ? { ...g, scope: changed && trigger?.startsWith('범위') ? 'OWN' : 'COMPANY' } : g)),
    session: SESSION,
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [],
    csrfToken: 't',
    mustChangePassword: false,
  });
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const get = (init?.method ?? 'GET') === 'GET';
    if (p.endsWith('/auth/me')) {
      if (changed && opts.meMs) await new Promise((r) => setTimeout(r, opts.meMs));
      return json(me());
    }
    if (p.endsWith('/probe')) return problem(403, 'FORBIDDEN');
    if (changed) await new Promise((r) => setTimeout(r, 60));
    if (changed && get && s.target.test(p)) {
      if (trigger === '404' || trigger === '범위 축소(안 보임)') return problem(404, 'NOT_FOUND');
      if (trigger === '403') return problem(403, 'FORBIDDEN');
    }
    if (saving && (!get || s.target.test(p))) return opts.saveStatus === 404 ? problem(404, 'NOT_FOUND') : problem(403, 'FORBIDDEN');
    return inner(input, init);
  }) as typeof fetch);
  const { api } = await import('../../src/api');
  const { user, qc, router } = await open(s);
  // 상단바의 사용자 메뉴도 role=dialog다 — 창·서랍(.c-layer)만 본다
  const scope = () => [...document.querySelectorAll<HTMLElement>('.c-layer')].at(-1) ?? document.querySelector<HTMLElement>('main')!;
  // 서랍 위에 창을 열 때 서랍 자체는 입력 창이 아니다 — 마지막 창에서 고른다
  const field = await waitFor(
    () => {
      const f = FIELDS.map((q) => scope().querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(q)).find(Boolean);
      expect(f, '적을 칸').toBeTruthy();
      return f!;
    },
    { timeout: 1500 },
  );
  if (field instanceof HTMLSelectElement) {
    const other = await waitFor(() => {
      const o = [...field.options].find((x) => !x.disabled && x.value !== '' && x.value !== field.value);
      expect(o, '고를 값').toBeTruthy();
      return o!;
    });
    await user.selectOptions(field, other.value);
  } else if (field.type === 'checkbox') await user.click(field);
  else if (field.type === 'date') fireEvent.change(field, { target: { value: '2099-01-02' } });
  else await user.type(field, field.getAttribute('inputmode') ? '7' : 'QAINPUT');
  await pause(50);
  const state = () => (field.type === 'checkbox' ? String((field as HTMLInputElement).checked) : field.value);
  const typed = state();
  if (opts.closeFirst) {
    await user.click(scope().querySelector<HTMLElement>('[data-action="cancel"]')!);
    await user.click(document.querySelector<HTMLElement>('[data-action="discard"]')!);
  }
  if (opts.saveStatus) {
    saving = true;
    await user.click(scope().querySelector<HTMLElement>('[data-action="submit"]')!);
    await pause(300);
    const alert = field.isConnected ? (field.closest('.c-layer')?.querySelector('[role="alert"]')?.textContent ?? '') : '';
    return { kept: field.isConnected && state() === typed, notice: false, alert, leaveAndReturn: async () => false };
  }
  changed = true;
  if (trigger === '404' || opts.refetch) await act(async () => void qc.invalidateQueries());
  else await act(async () => void api.get('/probe').catch(() => {}));
  await pause(700);
  const kept = field.isConnected && state() === typed;
  const notice = document.body.textContent!.includes(INPUT_LOST_TEXT);
  /** 다른 화면에 갔다가 뒤로 온다 — 그때도 줄이 보이는가 */
  const leaveAndReturn = async () => {
    await act(async () => void (await router.navigate('/')));
    await pause(100);
    await act(async () => void (await router.navigate(-1)));
    await pause(200);
    return document.body.textContent!.includes(INPUT_LOST_TEXT);
  };
  return { kept, notice, alert: '', leaveAndReturn };
}


/** 화면을 그리고 `open`의 것을 차례로 누른다. 가짜 서버(`fetch`)는 부르는 쪽이 건다 */
export async function open(s: Surface) {
  const qc = createQueryClient();
  const user = userEvent.setup();
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [s.path] });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  for (const label of s.open) {
    const el = await waitFor(() => {
      const found = label.includes('[') ? document.querySelector<HTMLElement>(label) : (clickables().find((b) => textOf(b) === label) ?? clickables().find((b) => textOf(b).startsWith(label)));
      expect(found, `여는 버튼 ${label}`).toBeTruthy();
      return found!;
    });
    await user.click(el);
    await pause(30);
  }
  return { user, qc, router };
}

/** 로그인한 채 그 창까지 연다(응답을 바꾸지 않는다) */
export async function openSurface(s: Surface) {
  const inner = s.server();
  const role: RoleCode = s.role ?? 'SALES_MANAGER';
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/auth/me') ? json({ user: { id: 'u-manager', email: 'a@example.invalid', displayName: '지' }, company: { id: 'c', name: '테스트' }, roles: [role], roleRefs: [], permissions: grantsFor(role), session: SESSION, companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' }, stages: [], csrfToken: 't', mustChangePassword: false }) : inner(input, init)) as typeof fetch);
  return open(s);
}

// ------------------------------------------------------------------ 저장이 거절된 뒤(QA2-P7-04)
/** 저장 뒤 그 대상의 조회가 어떻게 답하는가: 404 없어짐 · 403 볼 수 없음 · 200 그대로(하위 자료만 없거나 수정 권한만 없음) */
export type After = 404 | 403 | 200;

/**
 * 저장이 거절된 뒤 다시 읽은 200의 모양(QA2-P7-09). 실서버는 옛 내용을 그대로 돌려주지 않을 수 있다.
 *  - summary   조회 범위 밖의 고객사·담당자: AccountSummary·ContactSummary(backend modules/customer `get_account`·`get_contact`)
 *  - noActions 수정 권한이 빠짐: `availableActions`가 비어 온다
 *  - closed    상태가 바뀜: 상태 값이 바뀌고 모든 행위가 비활성
 */
export type Shape = 'summary' | 'noActions' | 'closed';

const CLOSED_STATUS: Record<string, string> = { 'account.read': 'ARCHIVED', 'contact.read': 'INACTIVE', 'lead.read': 'DISQUALIFIED', 'opportunity.read': 'LOST', 'task.read': 'CANCELLED', 'quotation.read': 'ACCEPTED', 'integration.read': 'SUCCEEDED', 'admin.user.read': 'INACTIVE' };
type Json = Record<string, unknown>;

function mapActions(v: unknown, f: (a: Json[]) => Json[]): void {
  if (!v || typeof v !== 'object') return;
  const o = v as Json;
  if (Array.isArray(o.availableActions)) o.availableActions = f(o.availableActions as Json[]);
  Object.values(o).forEach((x) => mapActions(x, f));
}

/** 바꿀 것이 없으면 null — 시험이 비지 않았는지 볼 수 있게 */
export function reshape(body: unknown, shape: Shape, read: string): unknown {
  const before = JSON.stringify(body);
  const o = JSON.parse(before) as Json;
  if (shape === 'summary') {
    if (o.accessLevel !== 'FULL') return null;
    const keys = read === 'contact.read' ? ['id', 'name', 'businessEmail', 'businessPhone'] : ['id', 'accountNumber', 'name', 'status'];
    return { accessLevel: 'SUMMARY', ...Object.fromEntries(keys.map((k) => [k, o[k]])) };
  }
  if (shape === 'noActions') mapActions(o, () => []);
  else {
    mapActions(o, (a) => a.map((x) => ({ ...x, enabled: false, reasonCode: 'INVALID_STATE_TRANSITION' })));
    const to = CLOSED_STATUS[read];
    for (const t of [o, o.latestRevision as Json | undefined]) {
      if (!t || !to) continue;
      if (typeof t.status === 'string') t.status = to;
      if (typeof t.effectiveStatus === 'string') t.effectiveStatus = to;
    }
  }
  return JSON.stringify(o) === before ? null : o;
}

export interface SaveCase {
  status: 404 | 403;
  after: After;
  /** after 200의 모양(없으면 그대로) */
  shape?: Shape;
  /** 입력이 없는 확인 창 — 적지 않고 바로 누른다 */
  noInput?: boolean;
  /** 저장의 거절이 늦게 오는 동안 더 적는다 */
  typeMore?: boolean;
  /** 저장 403 뒤 내 정보에서 조회 권한도 빠진다(권한 재확인 경로와 겹친다) */
  revokeRead?: boolean;
  /** 거절·다시 읽기의 지연(ms) */
  writeMs?: number;
  readMs?: number;
  meMs?: number;
}

export interface SaveResult {
  /** 창과 입력이 그대로인가(입력 없는 창은 창이 남았는가) */
  kept: boolean;
  notices: number;
  alert: boolean;
  /** 저장 뒤 대상을 다시 읽은 횟수 */
  reads: number;
  /** 그중 `shape`대로 바뀐 응답 수 */
  reshaped: number;
  /** 창이 내려간 뒤 다른 화면에 갔다가 뒤로 왔을 때 되살아난 것(없어야 한다) */
  back: string[];
}

const settle = (ms: number) => pause(ms);

export async function runSave(s: Surface, c: SaveCase): Promise<SaveResult> {
  window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const inner = s.server();
  const role: RoleCode = s.role ?? 'SALES_MANAGER';
  const { writeMs = 80, readMs = 120, meMs = 100 } = c;
  let refused = false;
  let reads = 0;
  let reshaped = 0;
  let id: string | undefined;
  const me = () => ({
    user: { id: s.userId ?? (role === 'SALES_REP' ? 'u-eunsol' : 'u-manager'), email: 'a@example.invalid', displayName: '지' },
    company: { id: 'c', name: '테스트' },
    roles: [role],
    roleRefs: [],
    permissions: grantsFor(role).filter((g) => !(refused && c.revokeRead && g.permission === s.read)),
    session: SESSION,
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [],
    csrfToken: 't',
    mustChangePassword: false,
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let arm = false;
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const get = (init?.method ?? 'GET') === 'GET';
    if (p.endsWith('/auth/me')) {
      if (refused) await wait(meMs);
      return json(me());
    }
    // 대상의 id — 캐시에 옛 내용이 남았는지 볼 때 쓴다(설정 같은 단일 문서는 id가 없다)
    if (get && s.target.test(p)) id ??= s.target.exec(p)![0].split('/').filter(Boolean)[1];
    if (arm && !get) {
      await wait(writeMs);
      refused = true;
      return c.status === 404 ? problem(404, 'NOT_FOUND') : problem(403, 'FORBIDDEN');
    }
    if (refused && s.target.test(p)) {
      reads += 1;
      await wait(readMs);
      if (c.after === 404) return problem(404, 'NOT_FOUND');
      if (c.after === 403) return problem(403, 'FORBIDDEN');
      if (c.shape && get) {
        const res = await inner(input, init);
        if (!res.ok) return res;
        const next = reshape(await res.clone().json(), c.shape, s.read);
        if (!next) return res;
        reshaped += 1;
        const headers = new Headers(res.headers);
        if (c.shape === 'summary') headers.delete('ETag');
        return new Response(JSON.stringify(next), { status: res.status, headers });
      }
    }
    return inner(input, init);
  }) as typeof fetch);
  const { user, qc, router, field, state, button, submit } = await fill(s, c.noInput);
  const typedBefore = state();
  const window_ = button!.closest('.c-layer') ?? button!;
  arm = true;
  await submit(() => refused);
  let typed = typedBefore;
  if (c.typeMore && field && !(field as HTMLInputElement).disabled && !field.closest('fieldset:disabled')) {
    await user.type(field, '+');
    typed = state();
  }
  await settle(writeMs + readMs + meMs + 500);
  expect(refused, '저장 요청이 나가지 않았다').toBe(true);
  const kept = field ? field.isConnected && state() === typed : window_.isConnected;
  const notices = document.body.textContent!.split(INPUT_LOST_TEXT).length - 1;
  // 창 안(창) 또는 화면 안 편집의 저장 줄 옆
  const alert = kept && !!document.querySelector('.c-layer [role="alert"], main [role="alert"]');
  const back: string[] = [];
  if (!kept && c.after !== 200) {
    const look = (when: string) => {
      if (window_.isConnected || (field?.isConnected ?? false)) back.push(`${when}: 옛 창`);
      if (typed.length >= 5 && [...document.querySelectorAll<HTMLInputElement>('input, textarea')].some((i) => i.value === typed)) back.push(`${when}: 입력값`);
      if (document.body.textContent!.includes(INPUT_LOST_TEXT)) back.push(`${when}: 미저장 줄`);
      const cached = qc.getQueryCache().findAll({ predicate: (q) => q.queryKey[1] === 'detail' && id !== undefined && q.queryKey[2] === id && q.state.data !== undefined });
      if (cached.length) back.push(`${when}: 캐시의 옛 내용`);
    };
    await act(async () => void (await router.navigate('/')));
    await settle(100);
    await act(async () => void (await router.navigate(-1)));
    look('돌아온 직후');
    await settle(readMs + 200);
    look('다시 읽은 뒤');
  }
  return { kept, notices, alert, reads, reshaped, back };
}

/** 창을 열고(이미 건 가짜 서버로) 필수 칸을 채워 제출할 수 있게 한다 */
export async function fill(s: Surface, noInput?: boolean, afterOpen?: (qc: import("@tanstack/react-query").QueryClient) => Promise<void>) {
  const { user, qc, router } = await open(s);
  await afterOpen?.(qc);
  const layers = () => document.querySelectorAll('.c-layer').length;
  const scope = () => [...document.querySelectorAll<HTMLElement>('.c-layer')].at(-1) ?? document.querySelector<HTMLElement>('main')!;
  const SUBMIT = '[data-action="submit"], [data-action="save-lines"], [data-action="save-company"], button[type="submit"]';
  const submitButton = () =>
    scope().querySelector<HTMLButtonElement>(SUBMIT) ?? [...scope().querySelectorAll<HTMLButtonElement>('button')].find((b) => /^(권한 저장|임시 저장)/.test(textOf(b)));
  await waitFor(() => expect(submitButton() ?? scope().querySelector(FIELDS.join(',')), '누를 버튼·적을 칸').toBeTruthy(), { timeout: 1500 });

  let field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | undefined;
  const state = () => (!field ? '' : field.type === 'checkbox' ? String((field as HTMLInputElement).checked) : field.value);
  if (!noInput) {
    field = await waitFor(
      () => {
        const f = FIELDS.map((q) => scope().querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(q)).find(Boolean);
        expect(f, '적을 칸').toBeTruthy();
        return f!;
      },
      { timeout: 1500 },
    );
    await enter(user, field);
  }
  // 남은 필수 칸을 채워 제출할 수 있게 한다
  for (let i = 0; i < 8 && submitButton()?.disabled; i += 1) {
    await settle(30);
    const radio = [...scope().querySelectorAll('[role="radiogroup"]')].find((g) => !g.querySelector('[aria-checked="true"]'))?.querySelector<HTMLElement>('[role="radio"]');
    if (radio) {
      await user.click(radio);
      continue;
    }
    const candidates = [...scope().querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(FIELDS.join(','))].filter((f) =>
      f.type === 'checkbox' ? !(f as HTMLInputElement).checked : f !== field && (f.value === '' || f.value === '0'),
    );
    const empty = candidates.find((f) => f.getAttribute('aria-required') === 'true') ?? candidates[0];
    if (empty) await enter(user, empty);
  }
  await settle(30);
  const button = submitButton();
  expect(button, '제출 버튼').toBeTruthy();
  expect(button!.disabled, '제출할 수 있어야 한다: ' + (scope().querySelector('[data-slot="submit-reason"]')?.textContent ?? '')).toBe(false);
  const submit = async (answered: () => boolean) => {
    const before = layers();
    await user.click(button!);
    await settle(20);
    // 저장 전 확인(넓어지는 권한 등)이 뜨면 이어서 누른다
    if (!answered() && layers() > before) {
      const confirm = scope().querySelector<HTMLButtonElement>(SUBMIT);
      if (confirm && !confirm.disabled) await user.click(confirm);
    }
  };
  return { user, qc, router, field, state, button: button!, submit };
}

async function enter(user: ReturnType<typeof userEvent.setup>, field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
  if (field instanceof HTMLSelectElement) {
    const other = await waitFor(() => {
      const o = [...field.options].find((x) => !x.disabled && x.value !== '' && x.value !== field.value);
      expect(o, '고를 값').toBeTruthy();
      return o!;
    });
    await user.selectOptions(field, other.value);
  } else if (field.type === 'checkbox') await user.click(field);
  else if (field.type === 'date') fireEvent.change(field, { target: { value: '2099-01-02' } });
  else if (field.type === 'datetime-local') fireEvent.change(field, { target: { value: '2026-12-01T10:00' } }); // 발송 뒤·지금 전(가짜 견적 서버의 발송 시각)
  else await user.type(field, field.getAttribute('inputmode') ? '7' : 'QAINPUT');
  await pause(30);
}

/**
 * 화면마다 저장 404·403의 결과를 단언한다. 대상이 없어졌거나 볼 수 없으면 창이 내려가고 안내는 하나(입력이 없던 창은 없음),
 * 대상이 그대로면 창·입력이 남고 창에 오류가 보인다. 거절·다시 읽기·내 정보는 늦게 답한다.
 */
/**
 * 다시 읽은 200이 전과 다른 모양인 경우(QA2-P7-09, PM 규칙): 전체 보기 그대로이고 행위만 빠지면(noActions·closed) 창과 입력이 남고
 * 창 안에 오류, 읽을 수 있는 범위가 줄면(summary) 창이 내려가고 미저장 줄은 하나(입력이 없던 창은 없음).
 */
export function describeSaveRefusedReshaped(surfaces: readonly (Surface & { noInput?: boolean })[], shapes: readonly Shape[] = ['noActions', 'closed']) {
  const CASES: readonly (SaveCase & { name: string })[] = shapes.flatMap((shape) =>
    ([404, 403] as const).map((status) => ({ name: `저장 ${status}, 대상 200(${shape})`, status, after: 200 as const, shape, writeMs: 150, readMs: 200 })),
  );
  describe.each(CASES)('$name', (c) => {
    it.each(surfaces)('$name', async (s) => {
      const r = await runSave(s, { ...c, noInput: s.noInput });
      process.stdout.write(`SHAPE\t${s.name}\t${c.name}\t${r.kept ? '창 남음' : '내려감'}\t오류 ${r.alert}\t조회 ${r.reads}\t바뀜 ${r.reshaped}\n`);
      if (c.shape === 'summary') {
        expect(r.kept, '창이 내려가야 한다').toBe(false);
        expect(r.notices).toBe(s.noInput ? 0 : 1);
        return;
      }
      expect(r.kept, '창과 입력이 남아야 한다').toBe(true);
      expect(r.alert, '창 안에 오류').toBe(true);
      expect(r.notices).toBe(0);
    });
  });
}

export function describeSaveRefused(surfaces: readonly (Surface & { noInput?: boolean })[]) {
  const CASES: readonly (SaveCase & { name: string })[] = [
    { name: '저장 404, 대상 조회 404', status: 404, after: 404 },
    { name: '저장 403, 대상 조회 404', status: 403, after: 404 },
    { name: '저장 403, 대상 조회 403', status: 403, after: 403 },
    { name: '저장 404, 대상 조회 200', status: 404, after: 200 },
    { name: '저장 403, 대상 조회 200', status: 403, after: 200 },
    { name: '저장 404가 늦고 그동안 더 적는다, 대상 조회가 더 늦게 404', status: 404, after: 404, typeMore: true, writeMs: 400, readMs: 600 },
    { name: '저장 403 + 조회 권한 제거: 내 정보가 먼저, 대상 조회 403이 나중', status: 403, after: 403, revokeRead: true, meMs: 20, readMs: 300 },
    { name: '저장 403 + 조회 권한 제거: 대상 조회 403이 먼저, 내 정보가 나중', status: 403, after: 403, revokeRead: true, meMs: 300, readMs: 20 },
  ];
  describe.each(CASES.filter((c) => surfaces.some((s) => !(s.noDetail404 && c.after === 404))))('$name', (c) => {
    it.each(surfaces.filter((s) => !(s.noDetail404 && c.after === 404)))('$name', async (s) => {
      const r = await runSave(s, { ...c, noInput: s.noInput });
      process.stdout.write(`SAVE\t${s.name}\t${c.name}\t${r.kept ? '창 남음' : '내려감'}\t안내 ${r.notices}\t조회 ${r.reads}\n`);
      if (c.after === 200) {
        expect(r.kept, '창과 입력이 남아야 한다').toBe(true);
        expect(r.alert, '창 안에 오류').toBe(true);
        expect(r.notices).toBe(0);
      } else {
        expect(r.kept, '옛 내용과 창이 내려가야 한다').toBe(false);
        expect(r.notices).toBe(s.noInput ? 0 : 1);
        expect(r.back, '갔다가 돌아와도 옛 내용·입력은 보이지 않는다').toEqual([]);
      }
    });
  });
}

/**
 * 조회 403 뒤 권한을 다시 읽어 바깥 틀이 권한 없음 화면을 새로 그려도 미저장 줄이 남고, 다른 화면에 갔다 오면 사라진다(QA2-P7-05).
 */
export function describeLostSurvivesRecheck(surfaces: readonly Surface[]) {
  describe.each([0, 150])('조회 403 → 권한 재확인(내 정보 지연 %ims) 뒤에도 미저장 줄이 남는다', (meMs) => {
    it.each(surfaces)('$name', async (s) => {
      const { notice, kept, leaveAndReturn } = await run(s, '403', { refetch: true, meMs });
      process.stdout.write(`RECHECK\t${s.name}\t${meMs}\t${kept ? '입력 남음' : notice ? '줄 남음' : '줄 없음'}\n`);
      expect(kept).toBe(false);
      expect(notice, '권한을 다시 읽은 뒤에도 줄이 남아야 한다').toBe(true);
      expect(await leaveAndReturn(), '다른 화면에 갔다 오면 사라진다').toBe(false);
    });
  });
}

// ------------------------------------------------------------------ 저장이 진행 중일 때 창이 내려간다(QA2-P7-08)
/** 내려가게 하는 것: 조회 범위 축소(계속 보임·다시 읽기) · 단건 404 · 조회 403 뒤 권한 재확인 */
export type Drop = 'scope' | 'gone' | 'recheck';
export interface DropCase {
  drop: Drop;
  /** 저장 결과: 성공 · 서버 거절(500) · 연결 끊김(결과를 모름) */
  outcome: 'ok' | 'fail' | 'lost';
  writeMs: number;
  readMs: number;
  meMs?: number;
}

export async function runDrop(s: Surface, c: DropCase) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: !!s.wide, addEventListener() {}, removeEventListener() {} });
  sessionStorage.clear();
  const inner = s.server();
  const role: RoleCode = s.role ?? 'SALES_MANAGER';
  const { drop, writeMs, readMs, meMs = 20 } = c;
  let changed = false;
  let arm = false;
  let sent = false;
  let status = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const me = () => ({
    user: { id: s.userId ?? (role === 'SALES_REP' ? 'u-eunsol' : 'u-manager'), email: 'a@example.invalid', displayName: '지' },
    company: { id: 'c', name: '테스트' },
    roles: [role],
    roleRefs: [],
    permissions: grantsFor(role)
      .filter((g) => !(changed && drop === 'recheck' && g.permission === s.read))
      .map((g) => (g.permission === s.read ? { ...g, scope: changed && drop === 'scope' ? 'OWN' : 'COMPANY' } : g)),
    session: SESSION,
    companySettings: { baseCurrency: 'KRW', currencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR' },
    stages: [],
    csrfToken: 't',
    mustChangePassword: false,
  });
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname;
    const get = (init?.method ?? 'GET') === 'GET';
    if (p.endsWith('/auth/me')) {
      if (changed) await wait(meMs);
      return json(me());
    }
    if (p.endsWith('/probe')) return problem(403, 'FORBIDDEN');
    if (arm && !get && !p.endsWith('/calculate')) {
      sent = true;
      await wait(writeMs);
      if (c.outcome === 'lost') {
        status = -1;
        throw new TypeError('Failed to fetch');
      }
      const res = c.outcome === 'ok' ? await inner(input, init) : problem(500, 'INTERNAL_ERROR');
      status = res.status;
      return res;
    }
    if (changed) await wait(readMs);
    if (changed && get && s.target.test(p)) {
      if (drop === 'gone') return problem(404, 'NOT_FOUND');
      if (drop === 'recheck') return problem(403, 'FORBIDDEN');
    }
    return inner(input, init);
  }) as typeof fetch);
  const { api } = await import('../../src/api');
  const { qc, button, submit } = await fill(s);
  const window_ = button.closest('.c-layer') ?? button;
  arm = true;
  await submit(() => sent);
  changed = true;
  if (drop === 'scope') await act(async () => void api.get('/probe').catch(() => {}));
  else await act(async () => void qc.invalidateQueries());
  await pause(writeMs + readMs + meMs + 600);
  expect(sent, '저장 요청이 나가지 않았다').toBe(true);
  if (c.outcome === 'ok') expect(status, '저장이 성공해야 하는 경우').toBeLessThan(300);
  return { closed: !window_.isConnected, notices: document.body.textContent!.split(INPUT_LOST_TEXT).length - 1 };
}

export function describeDroppedWhileSaving(surfaces: readonly Surface[]) {
  const ORDERS = [
    { order: '저장 응답이 다시 읽기보다 먼저', writeMs: 60, readMs: 400 },
    { order: '다시 읽기가 저장 응답보다 먼저', writeMs: 500, readMs: 30 },
  ];
  const CASES: readonly (DropCase & { name: string; skip?: boolean })[] = (['scope', 'gone', 'recheck'] as const).flatMap((drop) =>
    ORDERS.flatMap(({ order, ...ms }) => (['ok', 'fail', 'lost'] as const).map((outcome) => ({ name: `${drop} · 저장 ${outcome} · ${order}`, drop, outcome, ...ms }))),
  );
  describe.each(CASES)('저장 중 $name', (c) => {
    it.each(surfaces)('$name', async (s) => {
      const r = await runDrop(s, c);
      process.stdout.write(`DROP\t${s.name}\t${c.name}\t${r.closed ? '내려감' : '창 남음'}\t안내 ${r.notices}\n`);
      // 성공한 저장은 잃은 것이 아니다. 실패·결과 모름은 창이 내려갔으면 알린다
      expect(r.notices).toBe(c.outcome === 'ok' || !r.closed ? 0 : 1);
    });
  });
}
