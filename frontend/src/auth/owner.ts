/**
 * 이 탭의 화면·기록이 누구 것인지 (screen-spec §10 세션 만료).
 *
 * 새로 고침·주소 다시 열기 뒤에도 "다른 사용자"를 알아보도록 sessionStorage에 **서버가 준 사용자 id만** 남긴다(이름·이메일·권한은 두지 않는다).
 *  - pending: 사용자가 바뀌었는데 아직 옛 화면에서 벗어나지 않았다(비밀번호 변경 화면에 있는 동안 등).
 *
 * 방문 기록 항목에는 그 화면을 그린 사용자 id를 `history.state`에 표시한다. 표시가 다른 항목만 이전 사용자의 것이다.
 * 기록 순번(`history.state.idx`)은 쓰지 않는다 — 주소를 직접 연 새 항목은 순번이 0부터 다시 시작해 앞뒤를 알 수 없다(QA2-P6-01).
 * 표시가 없는 항목은 지금 새로 연 것이다.
 */
const OWNER_KEY = 'chz-crm-owner';
const ENTRY_KEY = 'crmOwner';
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
