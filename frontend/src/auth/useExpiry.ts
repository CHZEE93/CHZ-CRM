/**
 * 자동 만료 타이머 (P7 §2, screen-spec §10). 서버가 준 남은 초로 만료 시각을 잡고, 유휴를 늘리는 요청이 성공할 때마다 미룬다.
 * 시간이 되면 요청을 기다리지 않고 화면을 가린 뒤(`checking`) 백그라운드 `/auth/me`로 확인한다.
 */
import { focusManager } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isApiError, onExtended } from '../api';
import { after, remaining, userActive, type Moment } from '../api/activity';

/** `checking` = 가리고 확인 중, `unreachable` = 확인할 수 없어 가린 채 */
export type Cover = null | 'checking' | 'unreachable';

export interface Expiry {
  idleAt: Moment;
  absoluteAt: Moment;
  idleTimeoutMs: number;
}

/** 만료 이 시간 전에, 최근 `WRITING_MS` 안의 입력이 있으면 한 번 늘린다(글을 쓰는 중 = 사용 중) */
const EXTEND_BEFORE_MS = 60_000;
const WRITING_MS = 5 * 60_000;
/** 타이머가 늦어지는 것(절전·숨은 탭)에 대비한 최대 간격 */
const MAX_WAIT_MS = 30_000;
/** 만료 확인 `/auth/me` 사이의 최소 간격 — 서버의 남은 초가 0·1이어도 요청이 몰리지 않는다. 가림은 이 간격을 기다리지 않는다 */
const MIN_CHECK_GAP_MS = 1_000;

const leftOf = (e: Expiry) => Math.min(remaining(e.idleAt), remaining(e.absoluteAt));

interface Options {
  /** 타이머를 돌리는가(로그인돼 있고 만료 창이 떠 있지 않음) */
  active: boolean;
  expiry: Expiry | undefined;
  /** 백그라운드 `/auth/me` — 세션이 살아 있으면 받아들이고 새 `expiry`를 돌려준다 */
  probe: () => Promise<Expiry | undefined>;
  /** 일반 `/auth/me` — 유휴 시간을 늘린다 */
  extend: () => Promise<void>;
}

export function useExpiry({ active, expiry, probe, extend }: Options): { cover: Cover; recheck: () => void; reset: () => void } {
  const [cover, setCover] = useState<Cover>(null);
  const times = useRef<Expiry | undefined>(expiry);
  const calls = useRef({ probe, extend });
  const busy = useRef(false);
  const checkedAt = useRef(-Infinity);
  const gone = useRef(false);

  useEffect(() => {
    calls.current = { probe, extend };
  });
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const verify = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    focusManager.setFocused(false); // 같은 순간의 창 복귀 재조회가 먼저 나가지 않게
    setCover('checking');
    try {
      // 남은 시간이 확인 간격 이하면(서버의 남은 초 0·1) 살아 있다고 해도 가린 채 다시 묻는다 — 곧 401이 오거나 남은 시간이 는다.
      // 풀면 1초 안팎 뒤 다시 가려야 해 그사이 내용이 보인다(QA2-P7-03)
      for (;;) {
        const wait = checkedAt.current + MIN_CHECK_GAP_MS - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (gone.current) return;
        checkedAt.current = performance.now();
        const next = await calls.current.probe();
        if (!next || leftOf(next) > MIN_CHECK_GAP_MS) break;
      }
      setCover(null);
    } catch (e) {
      // 401은 만료 신호가 창을 띄운다
      setCover(isApiError(e) && e.kind === 'unauthenticated' ? null : 'unreachable');
    } finally {
      focusManager.setFocused(undefined);
      busy.current = false;
    }
  }, []);

  // 그리기 전에 검사한다 — 늦게 온 응답의 만료 시각이 이미 지났으면 내용이 보이기 전에 가린다
  useLayoutEffect(() => {
    times.current = expiry;
  }, [expiry]);

  useEffect(
    () =>
      onExtended((startedAt) => {
        const t = times.current;
        if (!t) return;
        const next = after(startedAt, t.idleTimeoutMs);
        if (next.wall > t.idleAt.wall) t.idleAt = next;
      }),
    [],
  );

  const running = active && cover === null && expiry !== undefined;
  useLayoutEffect(() => {
    if (!running) return;
    let timer: ReturnType<typeof setTimeout>;
    let extendedFor: number | null = null;
    const tick = () => {
      clearTimeout(timer);
      const t = times.current!;
      const idle = remaining(t.idleAt);
      const absolute = remaining(t.absoluteAt);
      const left = Math.min(idle, absolute);
      if (left <= 0) {
        void verify();
        // 살아 있다는 답이 곧바로 와 `checking`이 그려지지 않아도 타이머가 끊기지 않게 다음 검사를 잡는다(가려지면 정리된다)
        timer = setTimeout(tick, MIN_CHECK_GAP_MS);
        return;
      }
      if (idle < absolute && left <= EXTEND_BEFORE_MS && userActive(WRITING_MS) && extendedFor !== t.idleAt.wall) {
        extendedFor = t.idleAt.wall;
        void calls.current.extend().catch(() => {});
      }
      const wait = left > EXTEND_BEFORE_MS ? left - EXTEND_BEFORE_MS : Math.min(Math.max(left, 1000), 5000);
      timer = setTimeout(tick, Math.min(wait, MAX_WAIT_MS));
    };
    // 다시 보이면 가장 먼저 검사한다
    const onShow = () => {
      if (document.visibilityState !== 'hidden') tick();
    };
    tick();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow, true);
    window.addEventListener('pageshow', onShow);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', onShow, true);
      window.removeEventListener('pageshow', onShow);
    };
  }, [running, verify]);

  const recheck = useCallback(() => void verify(), [verify]);
  const reset = useCallback(() => setCover(null), []);
  return { cover, recheck, reset };
}
