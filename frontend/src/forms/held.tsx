/**
 * 저장이 거절된 창 붙들기(QA2-P7-09, screen-spec §10). 저장이 404·403이고 대상을 다시 읽어 200이면, 화면이 다른 모양
 * (요약 보기)으로 바뀌어도 창과 입력은 남고 사용자가 닫을 때 내려간다. 저장의 답이 오기 전에 화면이 먼저 바뀌어도 답까지 붙든다.
 * 저장하지 않고 다시 읽힌 것은 붙들지 않는다 — 창이 내려가고 미저장 줄이 뜬다(`noteViewNarrowed`).
 */
import { useSyncExternalStore, type ReactNode } from 'react';
import { onWrite, onWriteRefused } from '../api/session';
import { onLayers, openLayers } from '../ui/Layer';

/** 창이 떠 있는 동안 거절을 받았다 */
let refused = false;
/** 창이 떠 있는 동안 보낸, 답을 기다리는 저장 수 */
let writing = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

onWrite(() => {
  if (openLayers() === 0) return () => {};
  writing += 1;
  emit();
  return () => {
    writing -= 1;
    emit();
  };
});
onWriteRefused(() => {
  if (openLayers() === 0) return;
  refused = true;
  emit();
});
onLayers(() => {
  // 창을 바꿔 여는 커밋은 잠깐 0이 된다 — 커밋이 끝난 뒤에 본다
  queueMicrotask(() => {
    if (openLayers() === 0) refused = false;
    emit();
  });
});

export function useWindowHeld(): boolean {
  return useSyncExternalStore(subscribe, () => openLayers() > 0 && (refused || writing > 0));
}

/** 화면을 그린 채 감춘다(창은 셸에 그려 남는다). 감추지 않을 때도 같은 자리에 둬야 창이 다시 만들어지지 않는다 */
export function Covered({ when, children }: { when: boolean; children: ReactNode }) {
  return <div style={{ display: when ? 'none' : 'contents' }}>{children}</div>;
}
