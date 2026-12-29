/**
 * 앱 셸 — 스킬 .p-app(내비 160 + .p-main(상단바 56 + .p-body 여백 12))을 그대로 쓴다.
 * 내비와 상단바는 화면이 바뀌어도 다시 만들지 않는다. 화면 본문은 <Outlet/>.
 * 성공 토스트(화면 상태 5종의 success)의 라이브 영역은 셸에 하나 둔다(FE-03c, src/ui/toast.tsx — useToast()).
 */
import { useEffect, useState, type MouseEvent } from 'react';
import { Outlet, useLocation } from 'react-router';
import { onPermissionRefreshFailed } from '../api/session';
import { takeFlashToast } from '../auth/flash';
import { forgetInputLost, INPUT_LOST_TEXT, useDroppedNotice } from '../forms/unsaved';
import { ToastProvider, useToast } from '../ui/toast';
import { Nav } from './Nav';
import { TopBar } from './TopBar';

/** 다른 화면(셸 밖의 비밀번호 변경 화면)이 맡긴 성공 토스트 한 줄을 셸이 열릴 때 한 번 띄운다 */
function FlashToast() {
  const toast = useToast();
  useEffect(() => {
    const m = takeFlashToast();
    if (m) toast(m);
  }, [toast]);
  return null;
}

export const PERMISSION_REFRESH_FAILED = '권한 정보를 다시 읽지 못했습니다. 메뉴와 버튼이 이전 상태일 수 있습니다.';

/** 403 뒤의 권한 재조회 실패는 화면 어디에도 자리가 없어 오류 토스트로 알린다. 요청 자체의 403 안내는 그 화면에 그대로 있다 */
function PermissionRefreshNotice() {
  const toast = useToast();
  useEffect(() => onPermissionRefreshFailed(() => toast(PERMISSION_REFRESH_FAILED, { tone: 'error' })), [toast]);
  return null;
}

/** 권한이 줄어 다시 읽으며 창이 내려갔지만 화면은 계속 보일 때의 안내(screen-spec §10의 한 줄). 서랍에 가리지 않게 토스트 층에 띄운다 */
function DroppedInputNotice() {
  const dropped = useDroppedNotice();
  return (
    <div className="c-input-lost-live" role="status">
      {dropped && (
        <div className="c-input-lost" data-slot="input-lost">
          <span>{INPUT_LOST_TEXT}</span>
          <button className="p-btn ghost icon" type="button" aria-label="안내 닫기" onClick={() => forgetInputLost()}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

/** 본문 바로가기(WCAG 2.4.1, P5-06) — 첫 Tab에서 보이고, 누르면 본문(main)으로 초점을 옮긴다. 주소(hash)는 바꾸지 않는다 */
function SkipLink() {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const main = document.getElementById('main');
    if (!main) return;
    main.setAttribute('tabindex', '-1'); // 평소엔 클릭으로 초점을 받지 않게 두고, 바로가기를 누를 때만 프로그램 초점을 받는다
    main.focus();
  };
  return (
    <a className="c-skip" href="#main" onClick={go}>
      본문 바로가기
    </a>
  );
}

export function AppShell() {
  // `메뉴 접기`(1281 이상에서만 의미 있음 — 1280 이하는 스킬 CSS가 늘 접는다). 저장은 하지 않는다.
  const [collapsed, setCollapsed] = useState(false);
  const { key } = useLocation();
  useEffect(() => forgetInputLost, [key]);
  return (
    <>
      <SkipLink />
      <div className={collapsed ? 'p-app c-nav-collapsed' : 'p-app'} data-testid="app-shell">
        <Nav collapsed={collapsed} onToggleCollapsed={() => setCollapsed((c) => !c)} />
        <ToastProvider>
          <FlashToast />
          <PermissionRefreshNotice />
          <div className="p-main">
            <TopBar />
            <main className="p-body" id="main">
              <Outlet />
            </main>
          </div>
        </ToastProvider>
        <DroppedInputNotice />
      </div>
    </>
  );
}
