/**
 * 이 탭의 화면·기록이 누구 것인지 (screen-spec §10 세션 만료).
 *
 * 새로 고침·주소 다시 열기 뒤에도 "다른 사용자"를 알아보도록 sessionStorage에 **서버가 준 사용자 id만** 남긴다(이름·이메일·권한은 두지 않는다).
 *  - floor: 사용자가 바뀐 뒤 첫 기록의 순번(history.state.idx). 그보다 앞 기록은 이전 사용자의 것이다.
 *  - pending: 사용자가 바뀌었는데 아직 옛 화면에서 벗어나지 않았다(비밀번호 변경 화면에 있는 동안 등).
 */
const OWNER_KEY = 'chz-crm-owner';

export interface TabOwner {
  id: string;
  floor?: number;
  pending?: boolean;
}

export function readOwner(): TabOwner | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(OWNER_KEY) ?? 'null') as Partial<TabOwner> | null;
    return v && typeof v.id === 'string' ? { id: v.id, floor: typeof v.floor === 'number' ? v.floor : undefined, pending: v.pending === true } : null;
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

/** 지금 기록의 순번(브라우저 라우터가 history.state에 둔다). 메모리 라우터에는 없다 */
export function historyIndex(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : null;
}

/** 뒤로 가기로 이전 사용자의 기록에 닿았으면, 지금 사용자의 첫 기록까지 앞으로 갈 칸 수(아니면 0) */
export function stepsToOwnHistory(): number {
  const floor = readOwner()?.floor;
  const idx = historyIndex();
  return floor !== undefined && idx !== null && idx < floor ? floor - idx : 0;
}
