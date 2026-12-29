import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * `최신 내용 불러오기` 동안의 저장 잠금(screen-spec §10). 누른 때부터 새 값·비교 기준·version이 화면에 반영될 때까지 저장을 막는다.
 * - `reloading`: 저장 버튼 비활성에 쓴다.
 * - `locked`: Enter처럼 버튼을 거치지 않는 경로를 동기로 막는다. 다시 그린 뒤에 풀린다(그 전의 `prepare`는 옛 클로저다).
 * - `run(job)`: 잠근 채 `job`을 돌린다. 실패하면 false — 배너·입력은 그대로 남는다. 이미 도는 중이면 아무것도 하지 않고 false.
 */
export function useReloadLock() {
  const [reloading, setReloading] = useState(false);
  // 시작과 끝이 한 번의 그리기로 합쳐져도 잠금이 풀리도록 끝난 횟수를 따로 센다
  const [finished, setFinished] = useState(0);
  const locked = useRef(false);
  useLayoutEffect(() => {
    locked.current = false;
  }, [finished]);
  const run = useCallback(async (job: () => unknown): Promise<boolean> => {
    if (locked.current) return false;
    locked.current = true;
    setReloading(true);
    try {
      await job();
      return true;
    } catch {
      return false;
    } finally {
      setReloading(false);
      setFinished((n) => n + 1);
    }
  }, []);
  return { reloading, locked, run };
}
