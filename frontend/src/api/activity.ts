/**
 * 사용자가 지금 쓰고 있는가 (P7 §2-8·9). 누르기·키·입력만 친다 — 창 복귀는 입력이 아니다.
 * 문서를 처음 연 것은 입력으로 친다. 프로그램이 스스로 다시 연 문서(`markReopened`)는 치지 않는다.
 */
const REOPENED_KEY = 'chz-crm-reopened';

function atStart(): number {
  if (typeof window === 'undefined') return 0;
  try {
    if (sessionStorage.getItem(REOPENED_KEY)) {
      sessionStorage.removeItem(REOPENED_KEY);
      return Number.NEGATIVE_INFINITY;
    }
  } catch {
    /* 저장소를 못 쓰면 처음 연 것으로 본다 */
  }
  return Date.now();
}

let lastInput = atStart();

if (typeof window !== 'undefined') {
  const touch = () => {
    lastInput = Date.now();
  };
  for (const type of ['keydown', 'pointerdown', 'input']) window.addEventListener(type, touch, true);
}

export function userActive(withinMs: number): boolean {
  return typeof window === 'undefined' || Date.now() - lastInput <= withinMs;
}

/** 이 탭을 곧 스스로 다시 연다 */
export function markReopened(): void {
  try {
    sessionStorage.setItem(REOPENED_KEY, '1');
  } catch {
    /* 위와 같다 */
  }
}

/** 시각 하나를 두 시계로 — PC 시계를 바꿔도(monotonic), 절전으로 monotonic이 멈춰도(wall) 늦지 않게 */
export interface Moment {
  mono: number;
  wall: number;
}
export const now = (): Moment => ({ mono: performance.now(), wall: Date.now() });
export const after = (from: Moment, ms: number): Moment => ({ mono: from.mono + ms, wall: from.wall + ms });
/** 그 시각까지 남은 밀리초(두 시계 중 먼저 닿는 쪽) */
export const remaining = (until: Moment): number => Math.min(until.mono - performance.now(), until.wall - Date.now());
