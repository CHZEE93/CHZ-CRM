/**
 * 수정 중이던 대상이 없어지거나 볼 수 없게 돼 창이 내려갈 때, 입력하던 것이 저장되지 않았다고 알리기 위한 표시(screen-spec §10).
 * 입력값은 담지 않는다 — "바꾼 것이 있었다"만 남긴다.
 *  - `holdUnsaved`     저장하지 않은 입력이 있는 동안(`LeaveGuard`)
 *  - `noteInputLost`   단건 재조회가 404·403이라 내용을 내리기 직전(api/query), 그리고 403을 받은 때 —
 *                      권한을 다시 읽으면 창이 내려가고 화면이 권한 없음으로 바뀔 수 있다(P6 A-6)
 *  - `useInputLost`    없음·권한 없음 화면이 안내를 그릴지
 *  - `onWrite`         저장이 진행 중이면 안내를 미루고, 성공하면 잃은 것이 아니므로 거둔다. 실패·연결 끊김이면 보인다
 *  - `beginDiscard`    권한이 줄어 받은 조회 결과를 비우고 다시 읽는 동안. 그 사이 창이 내려갔는데 없음·권한 없음 화면이
 *                      아니면(계속 볼 수 있으면) 셸이 안내를 띄운다(`useDroppedNotice`)
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router';
import { onForbidden, onWrite } from '../api/session';

export const INPUT_LOST_TEXT = '입력하던 내용은 저장되지 않았습니다.';

/** 입력을 붙든 곳마다, 붙들 때까지의 성공한 저장 수 */
const holds = new Set<{ savedAt: number }>();
/** 붙든 뒤 저장이 성공하지 않은 입력이 있는가 — 성공한 저장의 창은 닫히는 중이어도 잃은 것이 아니다 */
const unsavedHeld = () => [...holds].some((h) => h.savedAt === saved);
let pending = false;
/** 안내를 받은 주소(history 항목). 같은 주소의 화면이 다시 그려져도(권한 재확인 뒤의 바깥 틀 등) 계속 보인다 */
let shownAt: string | null = null;
const discards = new Set<symbol>();
let dropped = false;
/** 진행 중인 저장 수·성공한 저장 수 */
let writing = 0;
let saved = 0;
let version = 0;
/** 화면 안에 그려진 안내 줄 수 — 있으면 셸은 같은 말을 또 하지 않는다 */
let lines = 0;
const listeners = new Set<() => void>();
const emit = () => {
  version += 1;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
function setDropped(value: boolean) {
  if (dropped === value) return;
  dropped = value;
  emit();
}

export function holdUnsaved(): () => void {
  const hold = { savedAt: saved };
  holds.add(hold);
  setDropped(false); // 다시 적기 시작했다
  return () => {
    holds.delete(hold);
    if (discards.size > 0 && hold.savedAt === saved) setDropped(true);
  };
}

onWrite(() => {
  writing += 1;
  emit();
  return (ok) => {
    writing -= 1;
    if (ok) {
      saved += 1;
      pending = false;
      shownAt = null;
      dropped = false;
    }
    emit();
  };
});

export function beginDiscard(): () => void {
  const token = Symbol('discard');
  discards.add(token);
  return () => void discards.delete(token);
}

export function noteInputLost(): void {
  if (unsavedHeld()) pending = true;
}

onForbidden(() => noteInputLost());

/** 저장하지 않은 채 다시 읽힌 화면이 좁은 보기(요약 보기)로 바뀌어 창이 내려간다 — 화면은 계속 보이므로 셸이 알린다(§10) */
export function noteViewNarrowed(): void {
  if (unsavedHeld()) setDropped(true);
}

/** 다른 화면으로 옮겼거나 사용자가 창을 닫았다 — 지난 표시를 넘기지 않는다 */
export function forgetInputLost(): void {
  pending = false;
  shownAt = null;
  discards.clear();
  setDropped(false);
}

/** 화면이 자기 안내 줄을 그리는 동안 셸의 안내를 감춘다 */
export function registerInputLostLine(): () => void {
  lines += 1;
  emit();
  return () => {
    lines -= 1;
    emit();
  };
}

export function useDroppedNotice(): boolean {
  return useSyncExternalStore(subscribe, () => dropped && lines === 0 && writing === 0);
}

/** 안내는 그 주소에 머무는 동안 계속 보인다(다시 조회하거나 화면을 새로 그려도). 표시는 한 주소에만 넘겨준다 */
export function useInputLost(): boolean {
  const { key } = useLocation();
  useSyncExternalStore(subscribe, () => version);
  const lost = writing === 0 && (pending || shownAt === key);
  useEffect(() => {
    if (!lost || !pending) return;
    pending = false;
    shownAt = key;
  });
  return lost;
}
