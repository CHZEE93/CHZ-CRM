/**
 * 브라우저의 지금 사용자 표시 (P7 §1). 세션 쿠키는 브라우저 전체가 함께 쓰므로, 다른 탭에서 사용자가 바뀌면 이 탭은
 * 받아들인 표시와 저장된 표시를 비교해 안다. 표시에는 사용자·기업 id와 로그인마다 새로 만드는 임의 값만 둔다(토큰·해시 없음).
 * 화면의 사용자는 `/auth/me`로만 그린다 — 이 값은 비교에만 쓴다(사용자가 고칠 수 있다). localStorage를 못 쓰면 아무것도 판정하지 않는다.
 */
export const SESSION_MARK_KEY = 'chz-crm-session';

export interface SessionMark {
  userId: string;
  companyId: string;
  mark: string;
}

/** `same` 그대로 · `relogin` 같은 사용자가 다시 로그인(CSRF 토큰만 바뀜) · `changed` 사용자·기업이 바뀌었거나 로그아웃 */
export type Verdict = 'same' | 'relogin' | 'changed';

export interface TabHandlers {
  changed: () => void;
  relogin: () => Promise<void>;
}

/** 이 탭이 받아들인 표시(메모리) */
let mine: SessionMark | null = null;
let handlers: TabHandlers | null = null;
/** 다시 여는 중 — 더는 아무것도 보내거나 받지 않는다 */
let closed = false;

/** 저장된 표시. 없으면 null, 저장소를 못 쓰면 undefined. 모양이 다르면 없는 것으로 본다 */
export function readMark(): SessionMark | null | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(SESSION_MARK_KEY);
  } catch {
    return undefined;
  }
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<SessionMark> | null;
    return v && typeof v.userId === 'string' && typeof v.companyId === 'string' && typeof v.mark === 'string' ? { userId: v.userId, companyId: v.companyId, mark: v.mark } : null;
  } catch {
    return null;
  }
}

export const sameMark = (a: SessionMark | null | undefined, b: SessionMark | null | undefined) => a?.userId === b?.userId && a?.companyId === b?.companyId && a?.mark === b?.mark;

export function adoptMark(mark: SessionMark): void {
  mine = mark;
}

/** 새 로그인(또는 표시가 없던 세션)의 표시를 만들어 저장하고 이 탭의 것으로 삼는다 */
export function writeMark(userId: string, companyId: string): void {
  const mark = { userId, companyId, mark: globalThis.crypto.randomUUID() };
  try {
    localStorage.setItem(SESSION_MARK_KEY, JSON.stringify(mark));
  } catch {
    mine = null;
    return;
  }
  mine = mark;
}

/** 로그아웃 — 다른 탭이 알 수 있게 지운다 */
export function removeMark(): void {
  mine = null;
  try {
    localStorage.removeItem(SESSION_MARK_KEY);
  } catch {
    /* 저장소를 못 쓰면 다른 탭은 알 수 없다 */
  }
}

export function judge(): Verdict {
  if (!mine) return 'same';
  const s = readMark();
  if (s === undefined) return 'same';
  if (!s || s.userId !== mine.userId || s.companyId !== mine.companyId) return 'changed';
  return s.mark === mine.mark ? 'same' : 'relogin';
}

export function setTabHandlers(h: TabHandlers): () => void {
  handlers = h;
  return () => {
    handlers = null;
    mine = null;
    closed = false;
  };
}

function changed(): void {
  if (closed) return;
  closed = true;
  handlers?.changed();
}

/** 지금 비교해 처리한다(storage 이벤트·창이 다시 보일 때) */
export function checkTab(): void {
  const v = judge();
  if (v === 'changed') changed();
  else if (v === 'relogin') void handlers?.relogin();
}

/** 요청을 보내기 직전. false면 보내지 않는다. 같은 사용자의 새 로그인이면 새 CSRF 토큰을 받은 뒤 보낸다 */
export function beforeSend(): true | false | Promise<boolean> {
  if (closed) return false;
  const v = judge();
  if (v === 'same') return true;
  if (v === 'changed') {
    changed();
    return false;
  }
  return (handlers?.relogin() ?? Promise.resolve()).then(() => beforeSendAgain());
}

function beforeSendAgain(): boolean {
  if (closed) return false;
  if (judge() !== 'changed') return true;
  changed();
  return false;
}

/** 응답을 받은 직후. false면 버린다 */
export function afterReceive(): boolean {
  if (closed) return false;
  const v = judge();
  if (v === 'changed') {
    changed();
    return false;
  }
  if (v === 'relogin') void handlers?.relogin();
  return true;
}
