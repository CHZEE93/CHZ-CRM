/**
 * 세션 부트스트랩·로그인·로그아웃·세션 만료 상태 (FE-04, api-conventions §9, screen-spec §10).
 *
 *  - 앱 시작: `GET /auth/me` → 사용자·기업·권한·기업 설정·단계 목록·CSRF 토큰. 401이면 미인증(→ /login), 그 밖의 실패는 오류 상태(다시 시도).
 *  - 세션 만료: 인증된 상태에서 API 클라이언트가 401 신호(api/session.ts)를 내면 `expired`가 켜지고 현재 화면 위에 로그인 모달
 *    (CoverGate)이 화면을 가리고 뜬다. 화면·입력은 그대로 둔다. 실패한 원 요청은 자동 재전송하지 않는다(변경 요청 자동 재시도 금지).
 *  - 다시 로그인해 **같은 사용자**면 화면을 그대로 이어 간다. **다른 사용자**면 이전 사용자의 화면·입력값·보던 위치·검색어를 이어 주지 않는다.
 *    세션을 받아들이는 곳은 `accept` 하나(부트스트랩·로그인·재조회)이며, 사용자 id가 바뀌었으면 캐시와 목록 복귀 위치를 지우고
 *    `handover`를 켠다. RequireAuth가 옛 화면 전체를 내리고 `/`로 옮긴다. 화면마다 따로 처리하지 않는다.
 *  - 403 `FORBIDDEN` 뒤의 재조회(P6 A-6)도 `accept`를 지난다. 401이면 미인증(→ /login), 그 밖의 실패는 화면·권한을 그대로 두고 알린다.
 *  - 로그아웃: 서버 세션 종료 요청(실패해도 계속) → CSRF 토큰·TanStack Query 캐시·목록 복귀 위치·사용자 상태 정리 → 미인증(→ /login).
 */
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isApiError, onPasswordChangeRequired, onSessionExpired, setCsrfToken } from '../api';
import { markReopened } from '../api/activity';
import { notifyPermissionRefreshFailed, onForbidden, onWriteRefused } from '../api/session';
import { checkTab, judge, readMark, removeMark, sameMark, setTabHandlers, writeMark, SESSION_MARK_KEY, type SessionMark } from '../api/tabSession';
import { allowUnload } from '../forms/leave';
import { beginDiscard } from '../forms/unsaved';
import { clearListPositions } from '../list/listContext';
import { UnsettledSession, fetchMe, postLogin, postLogout, readSession, type AuthSession } from './me';
import { cover as coverNow, page, readOwner, setHistoryUser, writeOwner } from './owner';
import { useExpiry, type Cover } from './useExpiry';
import { WRITE_ACTIONS, endWord } from './writeActions';

/**
 * 개발 전용: `VITE_CRM_FAKE_AUTH=1 npm run dev`이면 `/auth/me` 대신 가짜 사용자로 시작한다(백엔드 없이 /dev 예시 열기).
 * 조건식을 이 자리에 그대로 둬야 운영 빌드에서 상수로 접혀 devOffline(가짜 사용자 데이터)째 빠진다.
 */
const OFFLINE_DEV = (import.meta.env.DEV || import.meta.env.MODE === 'devtools') && import.meta.env.VITE_CRM_FAKE_AUTH === '1';

/** `unsettled` = 다른 창의 로그인이 계속 바뀌어 누구의 화면인지 정하지 못했다(P7 §1-5) */
export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error' | 'unsettled';

export interface AuthContextValue {
  status: AuthStatus;
  session: AuthSession | null;
  /** 세션이 끝나 로그인 모달이 떠야 하는 상태(인증됐던 화면 위) */
  expired: boolean;
  /** 만료 시각이 돼 화면을 가리고 확인하는 중(P7 §2) */
  cover: Cover;
  /** 확인하지 못해 가린 상태에서 다시 확인 */
  recheck: () => void;
  /** 부트스트랩 실패 원인(status === 'error') */
  error: unknown;
  /** 사용자가 바뀌었다 — 옛 화면을 내리고 `/`로 옮긴 뒤 `finishHandover`를 부른다(RequireAuth) */
  handover: boolean;
  finishHandover: () => void;
  /** 사용자가 직접 로그아웃했다 — 다음 로그인에서 이전 화면으로 돌려보내지 않는다(다른 사람이 로그인할 수 있다) */
  loggedOut: boolean;
  /** 실패하면 ApiError를 던진다(401 자격 증명 오류·429·네트워크 …). 비밀번호는 보관하지 않는다 */
  login: (email: string, password: string) => Promise<{ userChanged: boolean; session: AuthSession }>;
  logout: () => Promise<void>;
  /** 부트스트랩 다시 시도 */
  retry: () => void;
  /**
   * `/auth/me`를 다시 읽어 세션을 갱신한다(비밀번호 변경 뒤·403 PASSWORD_CHANGE_REQUIRED 뒤). 화면 값이 아니라 서버 응답으로만 갱신한다.
   * 401이면 미인증으로, 그 밖의 실패는 던진다(기존 세션은 그대로). 동시에 여러 번 불려도 요청은 하나.
   */
  refresh: () => Promise<void>;
}

/** 403 `FORBIDDEN` 뒤 `/auth/me`를 다시 읽는 최소 간격(P6 A-6) — 다시 읽은 권한으로도 403이면 화면의 안내만 남는다 */
export const FORBIDDEN_REFRESH_INTERVAL_MS = 10_000;

/** 권한 행 비교용 키. 하나라도 사라졌으면 "권한이 줄었다" */
function grantKeys(s: AuthSession): string[] {
  return s.user.grants ? s.user.grants.map((g) => `${g.permission}:${g.scope}:${g.accessLevel}`) : [...s.user.permissions];
}

const writeOnly = (key: string) => WRITE_ACTIONS.has(endWord(key));

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [session, setSession] = useState<AuthSession | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loggedOut, setLoggedOut] = useState(false);
  const [handover, setHandover] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  });
  // 마지막으로 이 탭을 쓴 사용자. 세션이 끝나도 지우지 않는다(저장소를 못 쓸 때의 대비이기도 하다)
  const lastUserId = useRef<string | null>(null);

  /** 서버가 준 세션을 받아들인다. 반환값은 사용자가 바뀌었는지. 상태 갱신은 호출부의 것과 한 번에 그려진다 */
  const accept = useCallback(
    (s: AuthSession) => {
      const owner = readOwner();
      const prev = lastUserId.current ?? owner?.id ?? null;
      const changed = prev !== null && prev !== s.user.id;
      const pending = changed || owner?.pending === true;
      lastUserId.current = s.user.id;
      setHistoryUser(s.user.id);
      if (changed) {
        void qc.cancelQueries();
        qc.clear(); // 다른 사용자의 데이터가 남지 않게
        clearListPositions();
        document.title = 'CHZ CRM'; // 이전 화면의 레코드 이름이 제목에 남지 않게
      }
      writeOwner({ id: s.user.id, pending });
      if (pending) setHandover(true);
      setSession(s);
      setStatus('authenticated');
      return changed;
    },
    [qc],
  );

  const finishHandover = useCallback(() => {
    const id = lastUserId.current;
    if (id !== null) writeOwner({ id });
    setHandover(false);
  }, []);

  // 이 앱이 내려가면 방문 기록에 더 적지 않는다
  useEffect(() => () => setHistoryUser(null), []);

  /** 이 표시로는 로그인돼 있지 않다(시작할 때 읽었거나 401을 받은 것) */
  const deadMark = useRef<SessionMark | null | undefined>(null);

  // 부트스트랩
  useEffect(() => {
    deadMark.current = readMark();
    const ctl = new AbortController();
    void (async () => {
      try {
        const s = OFFLINE_DEV ? (await import('./devOffline')).offlineSession() : await readSession(ctl.signal);
        if (ctl.signal.aborted) return;
        accept(s);
      } catch (e) {
        if (ctl.signal.aborted) return;
        if (isApiError(e) && e.kind === 'unauthenticated') {
          setStatus('unauthenticated');
        } else if (e instanceof UnsettledSession) {
          setStatus('unsettled');
        } else {
          setError(e);
          setStatus('error');
        }
      }
    })();
    return () => ctl.abort();
  }, [attempt, accept]);

  // 세션 만료 신호: 인증됐던 화면에서만 모달을 띄운다(부트스트랩·로그인 화면의 401은 해당 화면이 처리)
  useEffect(
    () =>
      onSessionExpired(() => {
        if (statusRef.current === 'authenticated') setExpired(true);
      }),
    [],
  );

  // 백그라운드 확인·연장. 401이면 만료 신호(위)가 창을 띄우고, 화면은 그대로다
  const probe = useCallback(async () => {
    const s = await readSession(undefined, true);
    accept(s);
    return s.expiry;
  }, [accept]);
  const extend = useCallback(async () => {
    accept(await readSession(undefined, false));
  }, [accept]);
  const { cover, recheck, reset } = useExpiry({ active: status === 'authenticated' && !expired, expiry: session?.expiry, probe, extend });

  const refreshing = useRef<Promise<void> | null>(null);
  // 403 `FORBIDDEN` 뒤의 재조회: 401이어도 화면을 내리지 않고 다른 401처럼 가리고 로그인 창(PM 결정 2026-12-27)
  const keepScreen = useRef(false);
  const refresh = useCallback(() => {
    if (refreshing.current) return refreshing.current;
    const p = (async () => {
      try {
        const s = OFFLINE_DEV ? (await import('./devOffline')).offlineSession() : await readSession();
        accept(s);
        setError(null);
      } catch (e) {
        if (isApiError(e) && e.kind === 'unauthenticated') {
          if (keepScreen.current) return;
          setHistoryUser(null);
          setSession(null);
          setStatus('unauthenticated');
          return;
        }
        throw e;
      } finally {
        refreshing.current = null;
        keepScreen.current = false;
      }
    })();
    refreshing.current = p;
    return p;
  }, [accept]);

  // 안전망: 일반 화면의 403 PASSWORD_CHANGE_REQUIRED(다른 탭·CLI 재설정) → 인증 상태를 다시 읽는다. 플래그가 켜져 있으면 RequireAuth가 변경 화면으로 보낸다
  useEffect(
    () =>
      onPasswordChangeRequired(() => {
        if (statusRef.current === 'authenticated') void refresh().catch(() => {});
      }),
    [refresh],
  );

  // 저장이 404·403(QA2-P7-04): 상세를 다시 읽는다. 상세도 404·403이면 조회 오류의 공통 처리(api/query)가 내용과 창을 내리고,
  // 200이면 하위 자료나 수정 권한만 없는 것이라 창과 입력이 남는다
  useEffect(() => onWriteRefused(() => void qc.invalidateQueries({ predicate: (q) => q.queryKey[1] === 'detail' })), [qc]);

  // 로그인 뒤 권한이 바뀐 경우(P6 A-6): 403 FORBIDDEN이면 다시 읽어 메뉴·버튼을 맞춘다
  const forbiddenAt = useRef(-Infinity);
  useEffect(
    () =>
      onForbidden(() => {
        if (statusRef.current !== 'authenticated') return;
        const now = Date.now();
        if (now - forbiddenAt.current < FORBIDDEN_REFRESH_INTERVAL_MS) return;
        forbiddenAt.current = now;
        keepScreen.current = true;
        // 401은 만료 창이 처리한다. 그 밖의 실패는 지금 화면·권한을 그대로 두고 알린다 — 다음 403 때 다시 읽는다
        void refresh().catch(() => notifyPermissionRefreshFailed());
      }),
    [refresh],
  );

  // 같은 사용자의 권한이 줄면 이미 받은 조회 결과를 버린다. 커밋 뒤(effect)라 닫힌 화면의 조회는 비활성 상태다.
  // 줄어든 것이 행위 권한뿐이면 보이던 값은 그대로 읽을 수 있으므로 열린 화면은 비우지 않고 다시 읽기만 한다 — 비우면 상세가
  // '불러오는 중'이 되어 그 위의 창과 입력이 사라진다(P7 §7 실서버 확인).
  const granted = useRef<{ userId: string; keys: string[] } | null>(null);
  useEffect(() => {
    if (!session) return;
    const prev = granted.current;
    const next = { userId: session.user.id, keys: grantKeys(session) };
    granted.current = next;
    if (!prev || prev.userId !== next.userId) return;
    const now = new Set(next.keys);
    const lost = prev.keys.filter((k) => !now.has(k));
    if (lost.length === 0) return;
    qc.removeQueries({ type: 'inactive' });
    if (lost.every(writeOnly)) {
      void qc.invalidateQueries({ type: 'active' });
      return;
    }
    // 비우면 상세가 '불러오는 중'이 되어 창이 내려갈 수 있다 — 입력이 있었으면 알린다. 다시 읽은 화면이 그려진 뒤에 끝낸다
    const end = beginDiscard();
    void qc.resetQueries({ type: 'active' }).finally(() => setTimeout(end, 0));
  }, [session, qc]);

  const login = useCallback(
    async (email: string, password: string) => {
      const s = await postLogin(email, password);
      writeMark(s.user.id, s.companyId); // 다른 탭이 알 수 있게(P7 §1)
      const userChanged = accept(s);
      setExpired(false);
      reset();
      setError(null);
      setLoggedOut(false);
      return { userChanged, session: s };
    },
    [accept, reset],
  );

  // 로그인 화면이 된 탭(QA2-P7-01): 다른 탭이 새 표시를 쓰면 `/auth/me`로 확인하고 첫 화면으로 다시 연다. 사용자는 새 문서가 `/auth/me`로
  // 정하고, 여기서는 표시를 쓰지 않는다 — 쓰면 저쪽 탭이 다시 열려 서로 번갈아 연다. 이 화면에 입력하던 값은 버린다.
  const following = useRef(false);
  const followed = useRef(false);
  const follow = useCallback(async () => {
    if (following.current || followed.current) return;
    following.current = true;
    try {
      for (;;) {
        if (statusRef.current !== 'unauthenticated') return;
        const mark = readMark();
        if (!mark || sameMark(mark, deadMark.current)) return;
        try {
          await fetchMe(undefined, true);
        } catch (e) {
          if (!isApiError(e) || e.kind !== 'unauthenticated') return; // 다음에 다시 보일 때
          deadMark.current = mark;
          continue; // 그 사이에 표시가 또 바뀌었을 수 있다
        }
        // 기다리는 동안 이 탭에서 로그인했거나 저쪽이 로그아웃했으면 그대로 둔다
        if (statusRef.current !== 'unauthenticated' || !readMark()) return;
        followed.current = true;
        clearListPositions();
        markReopened();
        allowUnload();
        page.reopen();
        return;
      }
    } finally {
      following.current = false;
    }
  }, []);
  // 시작할 때의 확인이 401로 오는 사이에 다른 탭이 로그인했을 수 있다
  useEffect(() => {
    if (status === 'unauthenticated') void follow();
  }, [status, follow]);

  // 다른 탭의 사용자 전환(P7 §1, C-1): 사용자·기업이 바뀌면 바로 가리고 첫 화면으로 다시 연다. 같은 사용자의 새 로그인이면 CSRF 토큰만 바꾼다
  const relogging = useRef<Promise<void> | null>(null);
  useEffect(() => {
    const release = setTabHandlers({
      changed: () => {
        coverNow();
        clearListPositions();
        markReopened();
        allowUnload();
        page.reopen();
      },
      relogin: () =>
        (relogging.current ??= (async () => {
          try {
            await probe();
            setExpired(false);
            reset();
          } catch {
            // 401이면 만료 창이 뜬다. 그 밖의 실패는 다음 검사에서 다시 읽는다
          } finally {
            relogging.current = null;
          }
        })()),
    });
    const check = () => {
      if (statusRef.current === 'unauthenticated') void follow();
      else checkTab();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === SESSION_MARK_KEY) check();
    };
    const onShow = () => {
      if (document.visibilityState !== 'hidden') check();
    };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      release();
      allowUnload(false);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [probe, reset, follow]);

  const logout = useCallback(async () => {
    // 옛 탭의 로그아웃은 보내지 않는다(새 사용자의 세션을 끊게 된다) — 다시 연다
    if (judge() === 'changed') return checkTab();
    try {
      await postLogout();
    } catch {
      // 이미 만료됐거나 연결이 안 돼도 이 브라우저의 상태는 정리한다(서버 세션은 유휴·절대 만료로 끝난다)
    }
    removeMark();
    setCsrfToken(null);
    await qc.cancelQueries();
    qc.clear();
    clearListPositions();
    setHistoryUser(null);
    setSession(null);
    setExpired(false);
    reset();
    setLoggedOut(true);
    setStatus('unauthenticated');
  }, [qc, reset]);

  const retry = useCallback(() => {
    setStatus('loading');
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, session, expired, cover, recheck, error, loggedOut, handover, finishHandover, login, logout, retry, refresh }),
    [status, session, expired, cover, recheck, error, loggedOut, handover, finishHandover, login, logout, retry, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** AuthProvider가 없는 하네스(화면 테스트·개발 예시)에서는 null — 셸의 로그아웃 버튼이 비활성이 된다 */
export function useAuthOptional(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('AuthProvider 밖에서 인증 상태를 읽었습니다.');
  return ctx;
}
