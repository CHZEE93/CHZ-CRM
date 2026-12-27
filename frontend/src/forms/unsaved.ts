/**
 * 수정 중이던 대상이 없어지거나 볼 수 없게 돼 창이 내려갈 때, 입력하던 것이 저장되지 않았다고 알리기 위한 표시(screen-spec §10).
 * 입력값은 담지 않는다 — "바꾼 것이 있었다"만 남긴다.
 *  - `holdUnsaved`     저장하지 않은 입력이 있는 동안(`LeaveGuard`)
 *  - `noteInputLost`   단건 재조회가 404·403이라 내용을 내리기 직전(api/query), 그리고 403을 받은 때 —
 *                      권한을 다시 읽으면 창이 내려가고 화면이 권한 없음으로 바뀔 수 있다(P6 A-6)
 *  - `useInputLost`    없음·권한 없음 화면이 안내를 그릴지
 */
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { onForbidden } from '../api/session';

export const INPUT_LOST_TEXT = '입력하던 내용은 저장되지 않았습니다.';

let held = 0;
let pending = false;

export function holdUnsaved(): () => void {
  held += 1;
  return () => {
    held -= 1;
  };
}

export function noteInputLost(): void {
  if (held > 0) pending = true;
}

onForbidden(() => noteInputLost());

/** 다른 화면으로 옮겼거나 사용자가 창을 닫았다 — 지난 표시를 넘기지 않는다 */
export function forgetInputLost(): void {
  pending = false;
}

/** 안내를 받은 화면은 그 주소에 머무는 동안 계속 보인다(다시 조회하는 동안 포함). 표시는 한 번만 넘겨준다 */
export function useInputLost(): boolean {
  const { key } = useLocation();
  const [at, setAt] = useState<string | null>(pending ? key : null);
  if (pending && at !== key) setAt(key);
  const lost = at === key;
  useEffect(() => {
    if (lost) pending = false;
  }, [lost]);
  return lost;
}
