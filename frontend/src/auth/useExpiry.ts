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

interface Options {
  /** 타이머를 돌리는가(로그인돼 있고 만료 창이 떠 있지 않음) */
  active: boolean;
  expiry: Expiry | undefined;
  /** 백그라운드 `/auth/me` — 세션이 살아 있으면 받아들인다(새 `expiry`) */
  probe: () => Promise<void>;
  /** 일반 `/auth/me` — 유휴 시간을 늘린다 */
  extend: () => Promise<void>;
}

export function useExpiry({ active, expiry, probe, extend }: Options): { cover: Cover; recheck: () => void; reset: () => void } {
  const [cover, setCover] = useState<Cover>(null);
  const times = useRef<Expiry | undefined>(expiry);
  const calls = useRef({ probe, extend });
  const busy = useRef(false);
  const verifiedAt = useRef(-Infinity);

  useEffect(() => {
    calls.current = { probe, extend };
  });

  const verify = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    verifiedAt.current = performance.now();
    focusManager.setFocused(false); // 같은 순간의 창 복귀 재조회가 먼저 나가지 않게
    setCover('checking');
    try {
      await calls.current.probe();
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
    let first = true;
    const tick = () => {
      clearTimeout(timer);
      const t = times.current!;
      const idle = remaining(t.idleAt);
      const absolute = remaining(t.absoluteAt);
      const left = Math.min(idle, absolute);
      // 서버가 남은 시간 0을 주고도 살아 있다고 하면(경계) 잇따라 확인하지 않게, 방금(5초 안) 확인했으면 잠깐 뒤에
      if (left <= 0 && (!first || performance.now() - verifiedAt.current >= 5000)) {
        void verify();
        // 살아 있다는 답이 곧바로 와 `checking`이 그려지지 않아도 타이머가 끊기지 않게 다음 검사를 잡는다(가려지면 정리된다)
        timer = setTimeout(tick, 5000);
        return;
      }
      first = false;
      if (left > 0 && idle < absolute && left <= EXTEND_BEFORE_MS && userActive(WRITING_MS) && extendedFor !== t.idleAt.wall) {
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
