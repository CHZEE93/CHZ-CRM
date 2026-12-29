/**
 * 화면 가림 (P7 §2, screen-spec §10 세션 만료). 앱은 떼지 않고 `visibility: hidden` + `inert`로 가린다 — 입력·스크롤이 메모리에 남는다.
 * 안내·로그인 창은 가린 영역 **밖**(body)에 그린다. 가려진 동안에는 자동 재조회를 멈춘다.
 * 만료면 로그인 창(같은 사용자면 이어 가고, 다른 사용자면 옛 화면을 내린다 — AuthProvider·RequireAuth).
 * 닫기(Esc·바깥 클릭)는 없다 — 나가려면 `로그인 화면으로`.
 */
import { focusManager, onlineManager } from '@tanstack/react-query';
import { useId, useLayoutEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { MSG } from '../pages/states';
import { Layer } from '../ui/Layer';
import { useAuth } from './AuthProvider';
import { LoginFields, LoginNoticeBanner, useLoginForm } from './loginForm';

export const COVER_TEXT = {
  expired: '보안을 위해 화면을 가렸습니다. 다시 로그인하면 이어서 할 수 있습니다.',
  noResend: '실패한 요청은 자동으로 다시 보내지 않으니, 로그인한 뒤 다시 실행해주세요.',
  checking: '로그인 상태를 확인하는 중입니다.',
  unreachable: '로그인 상태를 확인하지 못했습니다',
  retry: '다시 확인',
} as const;

const noop = () => {};
const APP_TITLE = 'CHZ CRM';

/** body의 앱 영역을 가린다(가림 위에 띄우는 것 — `data-over-cover` — 은 빼고). 반환 함수가 되돌린다 */
function coverPage(): () => void {
  const covered = new Set<Element>();
  const hide = () => {
    for (const el of document.body.children) {
      if (el.hasAttribute('data-over-cover') || covered.has(el)) continue;
      covered.add(el);
      el.setAttribute('data-covered', '');
      el.setAttribute('inert', '');
    }
  };
  hide();
  const added = new MutationObserver(hide);
  added.observe(document.body, { childList: true });
  const title = document.title;
  document.title = APP_TITLE;
  return () => {
    added.disconnect();
    for (const el of covered) {
      el.removeAttribute('data-covered');
      el.removeAttribute('inert');
    }
    if (document.title === APP_TITLE) document.title = title;
  };
}

function ExpiredContent({ titleId }: { titleId: string }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const reasonId = useId();
  const form = useLoginForm({
    defaultEmail: auth.session?.user.email ?? '',
    login: auth.login,
    // 같은 사용자는 화면을 그대로 잇고, 다른 사용자의 이동은 RequireAuth가 한다 — 이 창이 할 일은 없다
    onSuccess: noop,
  });
  const goLogin = () => navigate('/login', { replace: true, state: { from: `${location.pathname}${location.search}${location.hash}` } });
  return (
    <form className="c-modal-form" id={form.formId} onSubmit={form.onSubmit} noValidate aria-busy={form.busy || undefined} data-slot="session-expired-form">
      <fieldset className="c-fieldset" disabled={form.busy}>
        <div className="p-modal-h">
          <h2 id={titleId}>{MSG.sessionExpired}</h2>
        </div>
        <div className="p-modal-b">
          <p className="p-hint">
            {COVER_TEXT.expired} {COVER_TEXT.noResend}
          </p>
          <LoginNoticeBanner form={form} />
          <LoginFields form={form} autoFocus={auth.session?.user.email ? 'password' : 'email'} />
        </div>
        <div className="p-modal-f">
          <span className="p-hint c-f-hint" id={reasonId} data-slot="submit-reason">
            {form.reason}
          </span>
          <span className="p-spacer" />
          <button className="p-btn ghost" type="button" onClick={goLogin} data-action="to-login">
            로그인 화면으로
          </button>
          <button className="p-btn strong" type="submit" disabled={!form.canSubmit} aria-describedby={form.reason ? reasonId : undefined} data-action="submit">
            {form.busy ? (
              <>
                <span className="c-spin" aria-hidden="true" /> 로그인 중…
              </>
            ) : (
              '로그인'
            )}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function Covered() {
  const { expired, cover, recheck } = useAuth();
  const titleId = useId();
  useLayoutEffect(() => {
    focusManager.setFocused(false);
    onlineManager.setOnline(false);
    const uncover = coverPage();
    return () => {
      uncover();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    };
  }, []);
  return (
    <Layer kind="modal" labelledBy={titleId} onClose={noop} dismissOnBackdrop={false} outside>
      {expired ? (
        <ExpiredContent titleId={titleId} />
      ) : (
        <div data-slot="session-check">
          <div className="p-modal-h">
            <h2 id={titleId} role="status">
              {cover === 'unreachable' ? COVER_TEXT.unreachable : COVER_TEXT.checking}
            </h2>
          </div>
          <div className="p-modal-f">
            <span className="p-spacer" />
            {cover === 'unreachable' && (
              <button className="p-btn strong" type="button" onClick={recheck} data-action="recheck">
                {COVER_TEXT.retry}
              </button>
            )}
          </div>
        </div>
      )}
    </Layer>
  );
}

export function CoverGate() {
  const { expired, cover } = useAuth();
  return expired || cover ? <Covered /> : null;
}
