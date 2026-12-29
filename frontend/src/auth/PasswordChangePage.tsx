/**
 * 비밀번호 변경 화면 `/password-change` — 첫 로그인(관리자가 만든 계정)·운영 재설정 뒤 비밀번호를 바꿔야 하는 세션의 강제 화면
 * (api-conventions §9, 오너 결정 PHASE 4). 화면 명세는 없어 로그인 화면 틀(LoginPage)을 그대로 따른다: 셸 밖, `.p-app c-login-app`, 카드 한 장.
 *
 *  - 들어오는 길: RequireAuth가 mustChangePassword 세션을 어떤 주소에서든 여기로 보낸다(원래 경로는 state.from). 이 상태에서는 업무 API를 부르지 않는다.
 *  - 제출: `POST /auth/password` → 204 → `/auth/me`를 다시 읽어(서버 응답으로 갱신) 플래그가 풀렸을 때 원래 경로로. 클라이언트 값만으로 완료를 판단하지 않는다.
 *  - 오류: 422는 필드 아래(여러 개 한 번에, 입력 유지, 첫 오류 칸으로 초점) · 401은 인증 상태를 다시 읽어 로그인으로 · 그 밖은 입력 칸을 비운다(로그인 화면과 같음).
 *  - 비밀번호는 폼 입력 칸에만 있다. 상태 저장소·URL·저장소·콘솔에 남기지 않는다. 화면을 떠나면 폼 상태째 사라진다.
 *  - 이번 범위는 강제 흐름만이다 — 플래그가 꺼진 사용자는 이 화면에서 원래 경로·홈으로 돌려보낸다(자발적 변경 메뉴 없음).
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Navigate, useNavigate } from 'react-router';
import { describeError, isApiError, type ApiResponse } from '../api';
import { ErrorBanner, FormBanner, FormScope, TextField, useAppForm, type Submission } from '../forms';
import { ThemeSetting } from '../theme/ThemeChoice';
import { LoadingBox } from '../ui/states';
import { useAuth } from './AuthProvider';
import { queueFlashToast } from './flash';
import { useReturnPath } from './LoginPage';
import { LANDING_STATE } from './paths';
import { Countdown, errorId } from './loginForm';
import { postChangePassword } from './me';

/** 새 비밀번호 최소 길이(api §9, OpenAPI PasswordChangeIn.newPassword.minLength) */
export const NEW_PASSWORD_MIN_LENGTH = 12;

export const PASSWORD_CHANGE_TEXT = {
  title: '비밀번호 변경',
  why: '처음 로그인했거나 관리자가 비밀번호를 재설정한 계정입니다. 비밀번호를 바꾼 뒤에 사용할 수 있습니다.',
  mismatch: '새 비밀번호와 일치하지 않습니다.',
  tooShort: `새 비밀번호는 ${NEW_PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`,
  done: '비밀번호를 바꿨습니다.',
  refreshFailed: '비밀번호는 바뀌었지만 로그인 상태를 확인하지 못했습니다.',
  /** 429 ACCOUNT_LOCKED — 현재 비밀번호 오입력 한도. 로그인 잠금 문구가 아니다(서버 detail과 같은 뜻, 수치는 넣지 않는다) */
  locked: '현재 비밀번호를 여러 번 잘못 입력해 잠시 비밀번호를 변경할 수 없습니다. 잠시 후 다시 시도해 주세요.',
} as const;

interface PasswordValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

/** 변경 호출을 폼의 제출 단위로 감싼다 — 멱등 키·If-Match 없는 평범한 POST. 같은 키 재전송 개념이 없다(canResend false) */
function changeSubmission(v: PasswordValues): Submission<null> {
  const send = (): Promise<ApiResponse<null>> => postChangePassword(v.currentPassword, v.newPassword);
  return { send, resend: send, canResend: false };
}

/** 화면이 열리면 현재 비밀번호 칸에 초점(키보드만으로 바로 입력) */
function FocusFirst() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    marker.current?.closest('form')?.querySelector<HTMLInputElement>('input[type="password"]')?.focus();
  }, []);
  return <span ref={marker} hidden />;
}

export function PasswordChangePage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const returnPath = useReturnPath();
  const from = returnPath(auth.session?.user.id);
  const titleId = useId();
  const [refreshError, setRefreshError] = useState<unknown>(null);

  useEffect(() => {
    document.title = `${PASSWORD_CHANGE_TEXT.title} · CHZ CRM`;
  }, []);

  /** 204 뒤: 서버 응답으로 인증 상태를 갱신 → 원래 화면(없으면 첫 화면)으로 */
  const finish = async () => {
    try {
      setRefreshError(null);
      await auth.refresh();
    } catch (e) {
      setRefreshError(e);
      return;
    }
    queueFlashToast(PASSWORD_CHANGE_TEXT.done);
    navigate(from, { replace: true, state: LANDING_STATE });
  };

  const form = useAppForm<PasswordValues, null>({
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
    prepare: changeSubmission,
    onSuccess: () => finish(),
  });

  // 서버가 거절한 시도 — 422는 입력을 유지해 고치게 하고, 그 밖(429·서버 오류 …)은 비밀번호 칸을 비운다(로그인 화면과 같은 방식). 401은 인증 상태를 다시 읽어 로그인으로
  const err = form.problem?.error;
  const rateLimit = isApiError(err) && err.problem.kind === 'rateLimited' ? err.problem : null;
  const locked = rateLimit?.code === 'ACCOUNT_LOCKED';
  const handled = useRef<unknown>(null);
  const { setValue } = form.methods as UseFormReturn<PasswordValues>;
  const { refresh } = auth;
  useEffect(() => {
    if (!err || handled.current === err) return;
    handled.current = err;
    if (isApiError(err) && err.kind === 'validation') return;
    for (const n of ['currentPassword', 'newPassword', 'confirmPassword'] as const) setValue(n, '');
    if (isApiError(err) && err.kind === 'unauthenticated') void refresh().catch(() => {});
  }, [err, setValue, refresh]);

  if (auth.status === 'loading') {
    return (
      <div className="p-app c-login-app">
        <main className="c-login" id="main">
          <LoadingBox text="세션을 확인하는 중입니다." />
        </main>
      </div>
    );
  }
  if (auth.status === 'error') {
    const d = describeError(auth.error);
    return (
      <div className="p-app c-login-app">
        <main className="c-login" id="main">
          <section className="p-card c-login-card" data-state="error" data-state-region="password-change" role="alert">
            <div className="p-empty">
              <b>서버에 연결하지 못했습니다.</b>
              <span>{d.message}</span>
              <button className="p-btn" type="button" onClick={auth.retry}>
                다시 시도
              </button>
            </div>
          </section>
        </main>
      </div>
    );
  }
  if (auth.status === 'unauthenticated' || !auth.session) {
    return <Navigate to="/login" replace state={auth.loggedOut ? undefined : { from }} />;
  }
  // 만료(P7 §2): 이 화면은 가리고 로그인 창을 띄우지 않는다(PM 결정) — 가린 화면 뒤에 비밀번호 입력이 남지 않게 화면째 내리고 로그인으로
  if (auth.expired) return <Navigate to="/login" replace state={{ from }} />;
  // 변경이 필요 없는 세션이다(이미 바꿨거나 강제 대상 아님) → 원래 경로·홈. 방금 이 화면에서 제출 중(form.busy)에는 제출 처리(finish)가 이동한다.
  if (!auth.session.mustChangePassword && !form.busy && refreshError === null) return <Navigate to={from} replace state={LANDING_STATE} />;

  return (
    <div className="p-app c-login-app">
      <main className="c-login" id="main">
        <section className="p-card c-login-card" aria-labelledby={titleId}>
          <form className="c-login-form" id={form.formId} onSubmit={form.onSubmit} noValidate aria-busy={form.busy || undefined} data-slot="password-change-form">
            <fieldset className="c-fieldset" disabled={form.busy}>
              <FocusFirst />
              <div className="c-login-brand">CHZ CRM</div>
              <h1 id={titleId} className="c-login-title">
                {PASSWORD_CHANGE_TEXT.title}
              </h1>
              <p className="p-hint" data-slot="password-change-why">
                {PASSWORD_CHANGE_TEXT.why}
              </p>
              {refreshError !== null ? (
                <ErrorBanner
                  display={{ ...describeError(refreshError), message: PASSWORD_CHANGE_TEXT.refreshFailed }}
                  actions={[{ key: 'retry', label: '다시 확인', onClick: () => void finish() }]}
                />
              ) : locked ? (
                // 이 화면의 잠금 문구가 전역 문구(error.rateLimited)와 겹쳐 뜨지 않게 배너 하나만 — 초점은 공통 경로(bannerId)
                <ErrorBanner display={{ ...form.problem!.display, message: PASSWORD_CHANGE_TEXT.locked }} bannerId={form.bannerId} />
              ) : (
                <FormBanner form={form} />
              )}
              <FormScope form={form}>
                {rateLimit && rateLimit.retryAfterSeconds !== null && (
                  <p className="p-hint c-login-retry" role="status">
                    <Countdown key={errorId(err)} seconds={rateLimit.retryAfterSeconds} />
                  </p>
                )}
                <TextField name="currentPassword" label="현재 비밀번호" required type="password" autoComplete="current-password" maxLength={1024} />
                <TextField
                  name="newPassword"
                  label="새 비밀번호"
                  required
                  type="password"
                  autoComplete="new-password"
                  maxLength={1024}
                  hint={`${NEW_PASSWORD_MIN_LENGTH}자 이상`}
                  validate={(v) => (typeof v === 'string' && v.length < NEW_PASSWORD_MIN_LENGTH ? PASSWORD_CHANGE_TEXT.tooShort : null)}
                />
                <TextField
                  name="confirmPassword"
                  label="새 비밀번호 확인"
                  required
                  type="password"
                  autoComplete="new-password"
                  maxLength={1024}
                  validate={(v) => (v !== form.methods.getValues('newPassword') ? PASSWORD_CHANGE_TEXT.mismatch : null)}
                />
              </FormScope>
              <div className="c-login-actions">
                <span className="p-hint c-f-hint" data-slot="submit-reason">
                  {form.reason}
                </span>
                <button className="p-btn strong" type="submit" disabled={!form.canSubmit} data-action="submit">
                  {form.busy ? (
                    <>
                      <span className="c-spin" aria-hidden="true" /> 변경 중…
                    </>
                  ) : (
                    '비밀번호 변경'
                  )}
                </button>
              </div>
            </fieldset>
          </form>
          <div className="c-login-actions c-login-logout">
            <button className="p-btn" type="button" data-action="logout" disabled={form.busy} onClick={() => void auth.logout()}>
              로그아웃
            </button>
          </div>
          <div className="c-login-theme" data-slot="login-theme">
            <ThemeSetting />
          </div>
        </section>
      </main>
    </div>
  );
}
