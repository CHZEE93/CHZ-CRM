/** 역할·권한 화면의 문구와 서버 사유의 표시 (P6 FE-A2) */
import { describeError, type ErrorDisplay } from '../api/errorCatalog';
import { isApiError } from '../api/problem';
import type { ResolvedAction } from '../detail/actions';
import { permissionLabel } from './permissionLabels';

export const ROLES_TEXT = {
  system: '기본 역할',
  copyHint: '권한만 복사합니다. 사용자 배정은 복사되지 않으니 사용자 화면에서 역할을 지정해 주세요.',
  menuHint: '권한을 늘리면 해당 사용자는 새로 고침하거나 다시 로그인한 뒤에 메뉴가 보입니다.',
  widen: '다른 담당자의 기록까지 볼 수 있게 됩니다.',
  dirty: '저장하지 않은 권한 변경이 있습니다. 저장하거나 되돌린 뒤 사용해 주세요.',
  reloaded: '최신 내용을 불러왔습니다. 입력은 그대로이며, 변경 요약은 최신 내용과 비교한 것입니다.',
  restored: '함께 바뀌었던 권한이 고른 값으로 돌아왔습니다.',
} as const;

export const names = (permissions: readonly string[]) => permissions.map((p) => `'${permissionLabel(p)}'`).join(', ');

const SELF = '자신에게 배정된 역할은 바꿀 수 없습니다. 다른 관리자에게 요청해 주세요.';
const TOGGLE_PROTECTED = '기본 역할은 비활성화하거나 다시 켤 수 없습니다.';

/** 누르기 전의 사유 — `availableActions`에는 코드만 온다. 없는 코드는 공용 문구 */
const REASONS: Readonly<Record<string, Record<string, string>>> = {
  SYSTEM_ROLE_PROTECTED: {
    copy: '운영 관리자 역할은 복사할 수 없습니다.',
    update: '운영 관리자 역할과 기본 역할의 이름은 바꿀 수 없습니다.',
    'update-permissions': '운영 관리자 역할의 권한은 바꿀 수 없습니다.',
    deactivate: TOGGLE_PROTECTED,
    reactivate: TOGGLE_PROTECTED,
    'restore-defaults': '운영 관리자 역할은 기본값으로 되돌릴 수 없습니다.',
  },
  SELF_CHANGE_FORBIDDEN: { update: SELF, 'update-permissions': SELF, deactivate: SELF, reactivate: SELF, 'restore-defaults': SELF },
  INVALID_STATE_TRANSITION: { copy: '사용하지 않는 역할은 복사할 수 없습니다.', 'restore-defaults': '새 역할은 기본값이 없어 되돌릴 수 없습니다.' },
};

export function withReason(a: ResolvedAction, assignedCount: number): ResolvedAction {
  if (a.enabled) return a;
  const code = a.source?.reasonCode ?? '';
  const reason = code === 'ROLE_IN_USE' ? `구성원 ${assignedCount}명에게 배정돼 있어 비활성화할 수 없습니다.` : (REASONS[code]?.[a.action] ?? a.reason);
  return { ...a, reason };
}

/** 거부 응답의 문구는 이 요청에 대해 서버가 말한 것을 쓴다(공용 문구는 다른 화면의 것) */
export function roleErrorDisplay(error: unknown): ErrorDisplay {
  const d = describeError(error);
  const server = d.status === 409 && d.code !== 'IDEMPOTENCY_IN_PROGRESS';
  return server && isApiError(error) && error.problem.detail ? { ...d, message: error.problem.detail } : d;
}
