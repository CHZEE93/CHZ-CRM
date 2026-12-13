/**
 * 앱 셸 — 스킬 .p-app(내비 160 + .p-main(상단바 56 + .p-body 여백 12))을 그대로 쓴다.
 * 내비와 상단바는 화면이 바뀌어도 다시 만들지 않는다. 화면 본문은 <Outlet/>.
 * 성공 토스트(화면 상태 5종의 success)의 라이브 영역은 셸에 하나 둔다(FE-03c, src/ui/toast.tsx — useToast()).
 */
import { useEffect, useState } from 'react';
import { Outlet } from 'react-router';
import { takeFlashToast } from '../auth/flash';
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

export function AppShell() {
  // `메뉴 접기`(1281 이상에서만 의미 있음 — 1280 이하는 스킬 CSS가 늘 접는다). 저장은 하지 않는다.
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className={collapsed ? 'p-app c-nav-collapsed' : 'p-app'} data-testid="app-shell">
      <Nav collapsed={collapsed} onToggleCollapsed={() => setCollapsed((c) => !c)} />
      <ToastProvider>
        <FlashToast />
        <div className="p-main">
          <TopBar />
          <main className="p-body" id="main">
            <Outlet />
          </main>
        </div>
      </ToastProvider>
    </div>
  );
}
