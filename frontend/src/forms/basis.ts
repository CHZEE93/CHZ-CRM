import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * 저장의 바탕 — 창을 열거나 입력을 시작할 때 읽은 대상(id·개정 번호)과 version. 저장은 이것으로만 보낸다.
 * 배경에서 다시 읽혀 `live`가 바뀌어도 따라가지 않는다. 따라가면 서버의 412를 지나쳐 남의 저장을 덮어쓰거나, 사용자가 보지 않은 대상에 적용된다.
 *
 * - `reload(refresh)`: 412 `최신 내용 불러오기` — 다시 읽은 뒤의 `live`를 바탕으로 삼고 돌려준다.
 * - `rebase(next)`: 내 저장의 응답처럼 다음 바탕을 알 때.
 * - `follow()`: 화면 안 편집에서 고친 입력이 없을 때만 부른다(렌더 중). `live`는 조회 캐시의 값처럼 참조가 안정적이어야 한다.
 */
export function useBasis<T>(live: T) {
  const [basis, rebase] = useState(live);
  const latest = useRef(live);
  useLayoutEffect(() => {
    latest.current = live;
  });
  const reload = useCallback(async (refresh: () => unknown) => {
    await refresh();
    await new Promise((r) => setTimeout(r, 0)); // 다시 읽은 값이 화면(`live`)에 닿은 다음
    const next = latest.current;
    rebase(() => next);
    return next;
  }, []);
  const follow = () => {
    if (live !== basis) rebase(() => live);
  };
  return { basis, rebase, reload, follow };
}
