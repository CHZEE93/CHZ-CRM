/**
 * 수정 중이던 대상이 없어지거나 볼 수 없게 돼 창이 내려갈 때, 입력하던 것이 저장되지 않았다고 알리기 위한 표시(screen-spec §10).
 * 입력값은 담지 않는다 — "바꾼 것이 있었다"만 남긴다.
 *
 * 규칙 하나(QA2-P7-10): **저장 결과는 그 저장이 보낸 입력 묶음에만 적용한다.** 내려갈 때 저장되지 않은 묶음이 하나라도 있으면 알린다.
 * 묶음은 폼 하나·사유 창 하나·화면 안 편집 하나이고, `holdUnsaved(묶음)`으로 붙들고 `sendingFor(묶음, 보내기)`로 저장한다.
 *  - 저장이 진행 중인 묶음은 답을 보고 정한다: 성공이면 알리지 않고, 실패·연결 끊김이면 알린다. 다른 묶음의 저장은 기다리지 않는다
 *  - `holdUnsaved`     저장하지 않은 입력이 있는 동안(`LeaveGuard`, 사유 창)
 *  - `noteInputLost`   단건 재조회가 404·403이라 내용을 내리기 직전(api/query), 그리고 403을 받은 때 —
 *                      권한을 다시 읽으면 창이 내려가고 화면이 권한 없음으로 바뀔 수 있다(P6 A-6)
 *  - `useInputLost`    없음·권한 없음 화면이 안내를 그릴지
 *  - `beginDiscard`    권한이 줄어 받은 조회 결과를 비우고 다시 읽는 동안. 그 사이 창이 내려갔는데 없음·권한 없음 화면이
 *                      아니면(계속 볼 수 있으면) 셸이 안내를 띄운다(`useDroppedNotice`)
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router';
import { onForbidden, onWrite } from '../api/session';

export const INPUT_LOST_TEXT = '입력하던 내용은 저장되지 않았습니다.';

/** 붙든 입력 하나 — 붙든 때부터 놓을 때까지. `saved`는 그 묶음이 보낸 저장이 성공했는가 */
interface Hold {
  bundle: object;
  saved: boolean;
}
const holds = new Set<Hold>();
/** 묶음마다 답을 기다리는 저장 수 */
const writing = new Map<object, number>();
/** 잃게 될(잃은) 입력 — 없음·권한 없음 화면이 알릴 것 */
const pending = new Set<Hold>();
/** 화면은 계속 보이는데 내려간 입력 — 셸이 알릴 것 */
const dropped = new Set<Hold>();
/** 안내를 받은 주소(history 항목). 같은 주소의 화면이 다시 그려져도(권한 재확인 뒤의 바깥 틀 등) 계속 보인다 */
let shownAt: string | null = null;
const discards = new Set<symbol>();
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
/** 저장의 답을 기다리지 않는 것이 있는가 */
const settled = (set: Set<Hold>) => [...set].some((h) => !writing.has(h.bundle));

export function holdUnsaved(bundle: object): () => void {
  const hold: Hold = { bundle, saved: false };
  holds.add(hold);
  // 다시 적기 시작했다 — 답이 온 지난 안내는 걷는다. 답을 기다리는 것은 실패하면 알려야 하므로 남긴다
  const answered = [...dropped].filter((h) => !writing.has(h.bundle));
  if (answered.length > 0) {
    for (const h of answered) dropped.delete(h);
    emit();
  }
  return () => {
    holds.delete(hold);
    if (discards.size > 0 && !hold.saved) {
      dropped.add(hold);
      emit();
    }
  };
}

onWrite((bundle) => {
  if (!bundle) return () => {};
  writing.set(bundle, (writing.get(bundle) ?? 0) + 1);
  // 보낼 때 있던 입력에만 결과를 적용한다 — 답을 기다리는 사이에 새로 붙든 것은 넣지 않는다
  // 앞서 놓였지만 표시로 남은 것(거절 뒤 되돌렸다가 다시 적은 것)도 같은 묶음의 지난 입력이다
  const sent = [...new Set([...holds, ...pending, ...dropped])].filter((h) => h.bundle === bundle);
  emit();
  return (ok) => {
    const left = (writing.get(bundle) ?? 1) - 1;
    if (left > 0) writing.set(bundle, left);
    else writing.delete(bundle);
    if (ok)
      for (const h of sent) {
        h.saved = true;
        pending.delete(h);
        dropped.delete(h);
      }
    emit();
  };
});

export function beginDiscard(): () => void {
  const token = Symbol('discard');
  discards.add(token);
  return () => void discards.delete(token);
}

const unsaved = () => [...holds].filter((h) => !h.saved);

export function noteInputLost(): void {
  for (const h of unsaved()) pending.add(h);
}

onForbidden(() => noteInputLost());

/** 저장하지 않은 채 다시 읽힌 화면이 좁은 보기(요약 보기)로 바뀌어 창이 내려간다 — 화면은 계속 보이므로 셸이 알린다(§10) */
export function noteViewNarrowed(): void {
  const lost = unsaved();
  if (lost.length === 0) return;
  for (const h of lost) {
    pending.delete(h); // 화면은 남는다 — 줄은 셸의 하나뿐이다
    dropped.add(h);
  }
  emit();
}

/**
 * 지난 표시를 넘기지 않는다. 묶음을 주면 사용자가 그 창을 닫은 것이라 그 묶음의 표시만 지우고,
 * 주지 않으면(다른 화면으로 옮김·안내 닫기) 모두 지운다.
 */
export function forgetInputLost(bundle?: object): void {
  if (bundle) {
    for (const set of [pending, dropped]) for (const h of set) if (h.bundle === bundle) set.delete(h);
  } else {
    pending.clear();
    dropped.clear();
    shownAt = null;
    discards.clear();
  }
  emit();
}

export function registerInputLostLine(): () => void {
  lines += 1;
  emit();
  return () => {
    lines -= 1;
    emit();
  };
}

export function useDroppedNotice(): boolean {
  return useSyncExternalStore(subscribe, () => lines === 0 && settled(dropped));
}

/** 안내는 그 주소에 머무는 동안 계속 보인다(다시 조회하거나 화면을 새로 그려도). 표시는 한 주소에만 넘겨준다 */
export function useInputLost(): boolean {
  const { key } = useLocation();
  useSyncExternalStore(subscribe, () => version);
  const lost = shownAt === key || settled(pending);
  useEffect(() => {
    if (!settled(pending)) return;
    pending.clear();
    shownAt = key;
  });
  return lost;
}
