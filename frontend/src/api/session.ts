/**
 * 세션 만료 신호 (screen-spec §10: 401 → 현재 화면 위에 로그인 모달, 입력 유지).
 *
 * 로그인 모달은 FE-04 소관이다. FE-03b는 신호만 낸다: API 클라이언트가 401을 받을 때마다
 * `notifySessionExpired`를 부르고, FE-04는 `onSessionExpired`로 구독해 모달을 띄운다.
 * 401 요청 자체는 그대로 실패(ApiError kind 'unauthenticated')로 끝난다 — 재로그인 뒤 다시 보낼지는 호출부가 정한다.
 */
import type { Moment } from './activity';
import type { ApiError } from './problem';

export type SessionExpiredListener = (error: ApiError) => void;

const listeners = new Set<SessionExpiredListener>();

/** 구독. 반환 함수로 해제한다 */
export function onSessionExpired(listener: SessionExpiredListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifySessionExpired(error: ApiError): void {
  for (const l of [...listeners]) {
    try {
      l(error);
    } catch (e) {
      // 구독자 오류가 요청 처리를 깨뜨리지 않게 한다
      console.error('[session] 세션 만료 구독자 오류', e);
    }
  }
}

/**
 * 비밀번호 변경 필요 신호 (api-conventions §6.1·§9): 403 `PASSWORD_CHANGE_REQUIRED`를 받을 때마다 낸다.
 * 다른 탭·운영 명령(CLI)으로 플래그가 켜졌을 때 인증 상태를 다시 읽어 변경 화면으로 보내는 안전망(AuthProvider가 구독).
 * 원 요청은 그대로 실패한다(자동 재전송 없음).
 */
export type PasswordChangeRequiredListener = (error: ApiError) => void;

const passwordListeners = new Set<PasswordChangeRequiredListener>();

export function onPasswordChangeRequired(listener: PasswordChangeRequiredListener): () => void {
  passwordListeners.add(listener);
  return () => {
    passwordListeners.delete(listener);
  };
}

export function notifyPasswordChangeRequired(error: ApiError): void {
  for (const l of [...passwordListeners]) {
    try {
      l(error);
    } catch (e) {
      console.error('[session] 비밀번호 변경 필요 구독자 오류', e);
    }
  }
}

/**
 * 권한 없음 신호 (P6 A-6): 403 `FORBIDDEN`을 받을 때마다 낸다. 로그인 뒤에 권한이 바뀌었을 수 있어 AuthProvider가
 * `/auth/me`를 다시 읽는다(최소 간격 있음). 원 요청은 그대로 실패하고 화면의 권한 없음 안내도 그대로다.
 */
export type ForbiddenListener = (error: ApiError) => void;

const forbiddenListeners = new Set<ForbiddenListener>();

export function onForbidden(listener: ForbiddenListener): () => void {
  forbiddenListeners.add(listener);
  return () => {
    forbiddenListeners.delete(listener);
  };
}

export function notifyForbidden(error: ApiError): void {
  for (const l of [...forbiddenListeners]) {
    try {
      l(error);
    } catch (e) {
      console.error('[session] 권한 없음 구독자 오류', e);
    }
  }
}

/**
 * 저장·상태 변경이 404 또는 403 `FORBIDDEN`으로 거절됐다(QA2-P7-04, screen-spec §10). 대상이 없어졌거나 볼 수 없게 됐는지는 상세를
 * 다시 읽어야 안다 — AuthProvider가 구독한다. 원 요청은 그대로 실패한다.
 */
const writeRefusedListeners = new Set<(path: string) => void>();

export function onWriteRefused(listener: (path: string) => void): () => void {
  writeRefusedListeners.add(listener);
  return () => {
    writeRefusedListeners.delete(listener);
  };
}

/** PM 예외: 활동 수정·코드 편집·역할 복사는 거절을 창 안에 보이고 입력을 둔다 — 다시 읽지 않는다 */
const KEEPS_WINDOW: readonly (readonly [string, RegExp])[] = [
  ['PATCH', /^\/activities\/[^/]+$/],
  ['PATCH', /^\/admin\/code-sets\/[^/]+\/values\/[^/]+$/],
  ['POST', /^\/admin\/roles$/],
];

export function notifyWriteRefused(method: string, path: string): void {
  if (path.startsWith('/auth/') || KEEPS_WINDOW.some(([m, p]) => m === method && p.test(path))) return;
  for (const l of [...writeRefusedListeners]) l(path);
}

/**
 * 저장·상태 변경 하나의 시작과 결과(QA2-P7-08, forms/unsaved). 계산·로그인처럼 저장이 아닌 POST는 넣지 않는다.
 * 구독자는 시작 때 끝을 받을 함수를 돌려주고, 끝에는 저장이 성공했는지를 받는다.
 */
type WriteListener = (from: object | null) => (saved: boolean) => void;
const writeListeners = new Set<WriteListener>();

export function onWrite(listener: WriteListener): () => void {
  writeListeners.add(listener);
  return () => {
    writeListeners.delete(listener);
  };
}

/**
 * 저장이 어느 입력 묶음에서 나갔는가(forms/unsaved). `send`가 요청을 **첫 await 전에** 시작해야 그 저장에 붙는다 —
 * 그러지 않으면 묶음 없는 저장이 되고, 그 입력은 저장되지 않은 것으로 남는다.
 */
let sender: object | null = null;
export function sendingFor<T>(bundle: object | null, send: () => T): T {
  const before = sender;
  sender = bundle;
  try {
    return send();
  } finally {
    sender = before;
  }
}
export const currentSender = (): object | null => sender;

export function notifyWrite(path: string, from: object | null = null): (saved: boolean) => void {
  if (path.startsWith('/auth/') || path === '/quotations/calculate') return () => {};
  const ends = [...writeListeners].map((l) => l(from));
  return (saved) => ends.forEach((end) => end(saved));
}

/** 유휴 만료를 늘리는 요청이 성공했다(P7 §2-2). 인자는 그 요청을 보낸 시각 */
const extendedListeners = new Set<(startedAt: Moment) => void>();

export function onExtended(listener: (startedAt: Moment) => void): () => void {
  extendedListeners.add(listener);
  return () => {
    extendedListeners.delete(listener);
  };
}

export function notifyExtended(startedAt: Moment): void {
  for (const l of [...extendedListeners]) l(startedAt);
}

/** 403 뒤의 `/auth/me` 재조회가 401이 아닌 이유로 실패했다(AuthProvider가 내고 셸이 알린다). 화면·권한은 옛 값 그대로다 */
const refreshFailedListeners = new Set<() => void>();

export function onPermissionRefreshFailed(listener: () => void): () => void {
  refreshFailedListeners.add(listener);
  return () => {
    refreshFailedListeners.delete(listener);
  };
}

export function notifyPermissionRefreshFailed(): void {
  for (const l of [...refreshFailedListeners]) l();
}
