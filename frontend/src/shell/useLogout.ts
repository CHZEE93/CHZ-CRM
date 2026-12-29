/** 셸의 로그아웃(내비·아바타 메뉴) — 저장하지 않은 입력이 있으면 세션을 끝내기 전에 확인한다(forms/leave) */
import { useNavigate } from 'react-router';
import { useAuthOptional } from '../auth/AuthProvider';
import { askBeforeLeaving } from '../forms/leave';

/** 인증 공급자가 없는 하네스에서는 null — 버튼이 비활성이 된다 */
export function useLogout(): (() => void) | null {
  const auth = useAuthOptional();
  const navigate = useNavigate();
  if (!auth) return null;
  return () => askBeforeLeaving(() => void auth.logout().then(() => navigate('/login', { replace: true })));
}
