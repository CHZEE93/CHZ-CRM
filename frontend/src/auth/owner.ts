/**
 * 이 탭의 화면·기록이 누구 것인지 (screen-spec §10 세션 만료).
 *
 * 새로 고침·주소 다시 열기 뒤에도 "다른 사용자"를 알아보도록 sessionStorage에 **서버가 준 사용자 id만** 남긴다(이름·이메일·권한은 두지 않는다).
 *  - pending: 사용자가 바뀌었는데 아직 옛 화면에서 벗어나지 않았다(비밀번호 변경 화면에 있는 동안 등).
 *
 * 방문 기록 항목에는 사용자 id를 `history.state`에 표시한다. **이동하는 순간**(`pushState`·`replaceState`)에 적는다 —
 * 화면이 그려진 뒤에 적으면 그 전에 다음 메뉴로 간 항목에 표시가 빠진다(QA2-P6-04).
 * 기록 순번(`history.state.idx`)으로는 앞뒤를 판단하지 않는다 — 주소를 직접 연 새 항목은 순번이 0부터 다시 시작한다(QA2-P6-01).
 *
 * 표시가 없는 항목은 도착한 방법으로 가른다. 주소 입력·링크·새로 고침으로 연 것은 지금 사용자의 것이고,
 * 뒤로·앞으로 가기로 닿은 것은 다른 사용자의 것으로 보아 첫 화면 주소로 바꾼다(라우터가 읽기 전이라 옛 주소·검색어를 그리지도 조회하지도 않는다).
 */
import { LANDING_STATE } from './paths';

const OWNER_KEY = 'chz-crm-owner';
const ENTRY_KEY = 'crmOwner';
/** 로그인 확인 전에 열린 항목: 그때 이 탭을 마지막으로 쓴 사용자. 그 사용자가 뒤로 가기로 돌아오면 자기 것이다 */
const OPENED_KEY = 'crmOpenedBy';
/** 누구의 것도 아닌 항목(사용자가 바뀌며 내려간 옛 화면) */
const STALE = '';

export interface TabOwner {
  id: string;
  pending?: boolean;
}

export function readOwner(): TabOwner | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(OWNER_KEY) ?? 'null') as Partial<TabOwner> | null;
    return v && typeof v.id === 'string' ? { id: v.id, pending: v.pending === true } : null;
  } catch {
    return null;
  }
}

export function writeOwner(owner: TabOwner): void {
  try {
    sessionStorage.setItem(OWNER_KEY, JSON.stringify(owner));
  } catch {
    /* 저장소를 쓸 수 없으면 새로 고침 뒤의 판단만 못 한다 */
  }
}

/** 문서를 다시 읽는다 — 테스트가 바꿔 끼울 수 있게 객체에 둔다(jsdom의 `location.reload`는 바꿀 수 없다) */
export const page = {
  reload: (): void => window.location.reload(),
  /** 첫 화면 주소로 새 문서를 연다 — 화면 메모리·주소의 검색어를 이어 주지 않는다 */
  reopen: (): void => window.location.replace('/'),
};

type State = Record<string, unknown>;

/** 지금 로그인한 사용자(없으면 null) — 새로 만드는 방문 기록 항목에 적는다 */
let historyUser: string | null = null;
export function setHistoryUser(userId: string | null): void {
  historyUser = userId;
}

/** 라우터가 만든 항목의 상태(`idx`가 있다)에 사용자를 적는다. 이미 적힌 표시는 덮지 않는다 */
function stamp(data: unknown): unknown {
  const state = data as State | null;
  if (typeof state?.idx !== 'number' || state[ENTRY_KEY] !== undefined) return data;
  if (historyUser !== null) return { ...state, [ENTRY_KEY]: historyUser };
  const last = readOwner()?.id;
  return last === undefined ? data : { ...state, [OPENED_KEY]: last };
}

/**
 * 표시 없는 항목에 도착했다. 뒤로·앞으로 가기면 첫 화면으로 바꾸고, 새 이동(해시 링크·주소 입력)이면 지금 사용자를 적는다.
 * `popstate`는 라우터보다 먼저 받아야 하므로 이 모듈을 읽을 때 등록한다.
 */
function arrive(traversed: boolean, idx: number, replace: History['replaceState']): void {
  const state = window.history.state as State | null;
  if (state?.[ENTRY_KEY] !== undefined) return;
  const base = { usr: null, key: 'default', idx, ...state };
  if (!traversed) {
    if (historyUser !== null) replace({ ...base, [ENTRY_KEY]: historyUser }, '');
    return;
  }
  const user = historyUser ?? readOwner()?.id;
  if (user === undefined) return; // 이 탭에서 로그인한 적이 없다 — 이어받을 사람이 없다
  if (state?.[OPENED_KEY] === user) replace({ ...base, [ENTRY_KEY]: user }, '');
  else replace({ ...base, usr: LANDING_STATE, [ENTRY_KEY]: user }, '', '/');
}

let checkOnLoad = (): void => {};
/** 새 문서가 뒤로·앞으로 가기로 열렸으면 지금 항목을 확인한다(모듈을 읽을 때 한 번) */
export function checkLoadedEntry(): void {
  checkOnLoad();
}

function watchHistory(): void {
  const history = window.history;
  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  let lastIdx = 0;
  const remember = () => {
    const idx = (history.state as State | null)?.idx;
    if (typeof idx === 'number') lastIdx = idx;
  };
  history.pushState = (data, unused, url) => {
    push(stamp(data), unused, url);
    remember();
  };
  history.replaceState = (data, unused, url) => {
    replace(stamp(data), unused, url);
    remember();
  };
  // Navigation API가 있으면 이동 방식을 그대로 읽는다(popstate보다 먼저 온다). 없으면 상태가 있는 popstate를 뒤로·앞으로 가기로 본다
  let type: string | undefined;
  (window as { navigation?: EventTarget }).navigation?.addEventListener?.('currententrychange', (e) => {
    type = (e as Event & { navigationType?: string }).navigationType;
  });
  window.addEventListener('popstate', (e) => {
    const traversed = type === undefined ? e.state !== null : type === 'traverse';
    arrive(traversed, traversed ? lastIdx : lastIdx + 1, replace);
    remember();
  });
  checkOnLoad = () => {
    const [entry] = window.performance.getEntriesByType?.('navigation') ?? [];
    if ((entry as PerformanceNavigationTiming | undefined)?.type === 'back_forward') arrive(true, 0, replace);
  };
  checkOnLoad();
}

/** 화면(모달 포함)을 숨기고 제목의 레코드 이름을 치운다. 내용은 지우지 않는다 */
export function cover(): void {
  document.documentElement.style.setProperty('display', 'none', 'important');
  document.title = 'CHZ CRM';
}

/**
 * 뒤로 가기 캐시(bfcache)는 화면을 메모리째 되살려 세션 확인을 다시 하지 않는다. 되살아난 문서는 sessionStorage도
 * 옛 값으로 읽으므로(Chromium, QA2-P6-06) 비교하지 않고 언제나 가린 뒤 다시 읽는다. 누구의 화면인지는 새 문서가
 * 서버(`/auth/me`)로 판단한다. 복원 화면이 pageshow보다 먼저 그려지지 않도록 떠날 때(pagehide)도 가린다.
 */
function watchRestore(): void {
  window.addEventListener('pagehide', cover);
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    cover();
    page.reload();
  });
}

/** `history.state`가 지금 라우터 위치의 것일 때만 돌려준다(메모리 라우터는 방문 기록을 쓰지 않는다) */
function entryState(path: string): Record<string, unknown> | null {
  if (`${window.location.pathname}${window.location.search}` !== path) return null;
  const state = window.history.state as Record<string, unknown> | null;
  return typeof state?.idx === 'number' ? state : null; // 브라우저 라우터는 모든 항목에 idx를 둔다
}

/** 지금 항목에 표시된 사용자(표시가 없으면 undefined) */
export function entryOwner(path: string): string | undefined {
  const owner = entryState(path)?.[ENTRY_KEY];
  return typeof owner === 'string' ? owner : undefined;
}

/** 지금 항목이 `userId`가 아닌 사용자의 것인가 */
export function isForeignEntry(userId: string, path: string): boolean {
  const owner = entryState(path)?.[ENTRY_KEY];
  return owner !== undefined && owner !== userId;
}

/** 표시가 없는 항목에만 적는다 — 이전 사용자의 표시는 덮지 않는다 */
export function markEntry(userId: string, path: string): void {
  const state = entryState(path);
  if (state && state[ENTRY_KEY] === undefined) window.history.replaceState({ ...state, [ENTRY_KEY]: userId }, '');
}

export function markEntryStale(path: string): void {
  const state = entryState(path);
  if (state) window.history.replaceState({ ...state, [ENTRY_KEY]: STALE }, '');
}

if (typeof window !== 'undefined') {
  watchHistory();
  watchRestore();
}
