/**
 * 인증 게이트 (FE-04): 셸 경로 전체를 감싼다.
 *  - 세션 확인 중 → 로딩, 확인 실패(서버·네트워크) → 오류 + 다시 시도, 미인증 → `/login`(원래 경로를 state.from으로 넘김)
 *  - 사용자가 바뀜(handover) → 옛 화면(목록·서랍·창·입력 전체)을 그리지 않고 `/`로 옮긴다. 뒤로 가기로 이전 사용자의 기록에 닿아도 그리지 않고 되돌린다
 *  - 인증됨 + 비밀번호 변경 필요(mustChangePassword) → 셸·업무 조회 없이 `/password-change`(원래 경로를 state.from으로). 어떤 주소로 들어와도 같다
 *  - 인증됨 → `/auth/me` 값을 UserProvider로 공급하고 셸(Outlet)과 세션 만료 모달을 그린다
 * 이 게이트는 화면 편의다. 최종 판단은 서버(401/403/404)이며 그 처리는 ScreenErrorBoundary가 한다.
 */
import { useEffect, useRef } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { describeError } from '../api';
import { LoadingBox } from '../ui/states';
import { useAuth } from './AuthProvider';
import { stepsToOwnHistory } from './owner';
import { LANDING_STATE, PASSWORD_CHANGE_PATH } from './paths';
import { SessionExpiredModal } from './SessionExpiredModal';
import { UserProvider } from './UserContext';

const Blank = () => (
  <main className="p-body" id="main">
    <LoadingBox text="화면을 여는 중입니다." />
  </main>
);

/**
 * 옛 화면이 내려간 자리에서 `/`로 옮긴다. 옛 화면이 먼저 사라지므로 입력 중인 창의 이탈 확인은 뜨지 않는다.
 * 대체가 아니라 새 기록을 쌓는다 — 앞으로 가기에 남은 이전 사용자의 기록이 잘려 나간다.
 */
function HandOver({ done }: { done: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const startKey = useRef(location.key);
  const sent = useRef(false);
  useEffect(() => {
    if (!sent.current) {
      sent.current = true;
      // 로그인 직후의 이동과 같다 — 홈에 볼 영역이 없는 사용자는 첫 메뉴로 간다(screen-spec §2)
      void navigate('/', { state: LANDING_STATE });
    } else if (location.key !== startKey.current && location.pathname === '/') {
      done();
    }
  }, [location, navigate, done]);
  return <Blank />;
}

function ReturnToOwnHistory({ steps }: { steps: number }) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const sentFor = useRef<string | null>(null);
  useEffect(() => {
    if (sentFor.current === key) return;
    sentFor.current = key;
    void navigate(steps);
  }, [key, steps, navigate]);
  return <Blank />;
}

export function RequireAuth() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.status === 'loading') {
    return (
      <main className="p-body" id="main">
        <LoadingBox text="세션을 확인하는 중입니다." />
      </main>
    );
  }
  if (auth.status === 'error') {
    const d = describeError(auth.error);
    return (
      <main className="p-body" id="main">
        <section className="p-card c-page-state" data-state="error" data-state-region="session" role="alert">
          <div className="p-empty">
            <b>서버에 연결하지 못했습니다.</b>
            <span>{d.message}</span>
            <button className="p-btn" type="button" onClick={auth.retry}>
              다시 시도
            </button>
          </div>
        </section>
      </main>
    );
  }
  if (auth.status === 'unauthenticated' || !auth.session) {
    return <Navigate to="/login" replace state={auth.loggedOut ? undefined : { from: `${location.pathname}${location.search}${location.hash}` }} />;
  }
  if (auth.handover) return <HandOver done={auth.finishHandover} />;
  const steps = stepsToOwnHistory();
  if (steps > 0) return <ReturnToOwnHistory steps={steps} />;
  if (auth.session.mustChangePassword) {
    return <Navigate to={PASSWORD_CHANGE_PATH} replace state={{ from: `${location.pathname}${location.search}${location.hash}` }} />;
  }
  const { user, settings, stages, offline } = auth.session;
  return (
    <UserProvider initialUser={user} settings={settings} stages={stages} allowSwitch={offline === true}>
      <Outlet />
      <SessionExpiredModal />
    </UserProvider>
  );
}
