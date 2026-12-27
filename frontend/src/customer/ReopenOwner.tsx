/**
 * 담당자가 비활성인 거래의 재개 (P7 §7, C-9, screen-spec §3·§5) — Lead·영업기회 재개 창이 함께 쓴다.
 * 화면은 규칙을 복제하지 않는다: 지금 담당자가 구성원 조회(`assignable-members`)에 없거나 서버가 409 `INACTIVE_ASSIGNEE`를 주면
 * 새 담당자 칸을 보이고, 후보는 조회의 종류별 자격 값, 칸 대신 권한 안내는 내 권한과 서버의 403으로 정한다.
 * 조회에 실패하면 칸 없이 보낼 수 있게 두고 서버가 판단한다.
 */
import { useEffect, useState } from 'react';
import { isApiError, type ApiClient } from '../api';
import type { AssignableMemberOut } from '../api/generated';
import { PERM } from '../auth/user';
import { useCurrentUser } from '../auth/UserContext';
import { LookupSelect, memberLabel, useAssignableMembers } from '../lookups';

export const REOPEN_OWNER_TEXT = {
  inactive: '기존 담당자가 비활성 상태입니다. 새 담당자를 골라 주세요.',
  inactiveOnly: '기존 담당자가 비활성 상태입니다.',
  noPermission: '이관 권한이 없어 새 담당자를 고를 수 없습니다. 이관 권한이 있는 사람에게 재개를 요청해 주세요.',
  label: '새 담당자',
  none: '새 담당자로 고를 수 있는 구성원이 없습니다.',
  loading: '담당자를 확인한 뒤 재개할 수 있습니다.',
  blocked: '새 담당자를 고를 수 없어 재개할 수 없습니다.',
} as const;

const KIND = {
  lead: { permission: PERM.leadTransfer, eligible: (m: AssignableMemberOut) => m.leadTransferEligible },
  opportunity: { permission: PERM.opportunityTransfer, eligible: (m: AssignableMemberOut) => m.opportunityTransferEligible },
} as const;

export function useReopenOwner(api: ApiClient, kind: keyof typeof KIND, ownerId: string) {
  const members = useAssignableMembers(api);
  const permitted = useCurrentUser().permissions.includes(KIND[kind].permission);
  /** 서버가 알려 준 것 — 그 담당자에 대해서만 */
  const [told, setTold] = useState<{ ownerId: string; inactive?: boolean; denied?: boolean }>({ ownerId });
  const now = told.ownerId === ownerId ? told : { ownerId };
  const inactive = !!now.inactive || (!!members.data && !members.data.some((m) => m.userId === ownerId));
  const denied = !permitted || !!now.denied;
  const choose = inactive && !denied;
  const candidates = members.data?.filter((m) => m.userId !== ownerId && KIND[kind].eligible(m));
  const blockedReason = members.isPending
    ? REOPEN_OWNER_TEXT.loading
    : inactive && (denied || !candidates?.length)
      ? REOPEN_OWNER_TEXT.blocked
      : null;

  return {
    blockedReason,
    /** 요청에 더할 값 — 칸이 보일 때만 */
    body: (ownerUserId: string) => (choose && ownerUserId ? { ownerUserId } : {}),
    /** 서버의 거절을 반영한다 */
    useRejection(error: unknown) {
      const { refetch } = members;
      useEffect(() => {
        if (!isApiError(error)) return;
        if (error.problem.code === 'INACTIVE_ASSIGNEE') {
          setTold({ ownerId, inactive: true });
          void refetch();
        } else if (choose && error.problem.status === 403) {
          setTold({ ownerId, inactive: true, denied: true });
        }
        // 거절 하나에 한 번만 — 그 뒤의 화면 값 변화로 다시 처리하지 않는다
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [error]);
    },
    refresh: () => void members.refetch(),
    field: !inactive ? null : (
      <div data-slot="reopen-owner">
        <p className="p-hint" role="status">
          {denied ? `${REOPEN_OWNER_TEXT.inactiveOnly} ${REOPEN_OWNER_TEXT.noPermission}` : REOPEN_OWNER_TEXT.inactive}
        </p>
        {choose && (
          <LookupSelect
            name="ownerUserId"
            label={REOPEN_OWNER_TEXT.label}
            region="reopen-owner-select"
            noun="담당자 목록"
            required
            query={{ ...members, data: candidates } as typeof members}
            toOption={(m) => ({ value: m.userId, label: memberLabel(m) })}
            placeholder="구성원 선택"
            emptyText={REOPEN_OWNER_TEXT.none}
          />
        )}
      </div>
    ),
  };
}
