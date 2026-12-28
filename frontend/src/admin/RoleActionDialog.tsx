/**
 * 역할 비활성화·재활성화·기본값 복원 확인 창 (P6 FE-A3 범위, screen-spec §9.6). 셋 다 본문 없는 POST(If-Match = role.version,
 * 멱등 키). 버튼의 표시·잠금은 `availableActions`가 정하고, 여기는 확인과 거부 사유(서버 문구)만 맡는다.
 * 복원 뒤의 권한은 편집표 행의 `defaultGrants`로만 안다 — 화면에 기본 권한표를 적지 않는다.
 */
import { useRef, useState } from 'react';
import type { ApiClient } from '../api/client';
import { isApiError, isApiErrorOf } from '../api/problem';
import { ConfirmDialog } from '../forms';
import { useBasis } from '../forms/basis';
import type { FocusTarget } from '../ui/focus';
import { ChangeList, WidenedNotice } from './RoleChanges';
import { ROLES_TEXT, roleErrorDisplay } from './roleText';
import { changedRows, prepareRoleAction, restoreChanges, widenedRows, type RoleAction, type RoleDetail } from './roles';

export function RoleActionDialog({ api, role: live, action, latest, onDone, onCancel, returnFocus }: { api: ApiClient; role: RoleDetail; action: RoleAction; latest: () => Promise<RoleDetail>; onDone: (res: Awaited<ReturnType<ReturnType<typeof prepareRoleAction>['send']>>, before: number) => void; onCancel: () => void; returnFocus?: FocusTarget | null }) {
  // 창을 연 때의 역할과 version으로만 보낸다 — 새 값은 `최신 내용 불러오기` 뒤에만 쓴다
  const { basis: role, reload } = useBasis(live);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const inflight = useRef(false);
  // 응답을 잃은 같은 요청을 다시 누르면 같은 멱등 키로 보낸다
  const pending = useRef<{ version: number; sub: ReturnType<typeof prepareRoleAction> } | null>(null);

  const run = async () => {
    if (inflight.current) return;
    inflight.current = true;
    const prev = pending.current;
    const sub = prev && prev.version === role.version && prev.sub.canResend ? prev.sub : prepareRoleAction(api, role, action);
    pending.current = { version: role.version, sub };
    setBusy(true);
    setError(null);
    try {
      const res = await (sub.canResend ? sub.resend() : sub.send());
      pending.current = null;
      onDone(res, role.version);
    } catch (e) {
      setError(e);
      // 409는 화면의 건수·상태가 낡았다는 뜻 — 창은 두고 역할을 다시 읽는다
      if (isApiErrorOf(e, 'conflict')) void latest().catch(() => undefined);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  const restore = action === 'restore-defaults' ? restoreChanges(role.permissions) : null;
  const changed = restore ? changedRows(role.permissions, restore) : [];
  const widened = restore ? widenedRows(role.permissions, restore) : [];
  // 건수는 한 번만 — ROLE_IN_USE의 서버 문구는 사용 중인 인원을 스스로 말하므로 그때는 화면의 건수를 덧붙이지 않는다
  const refused = isApiError(error) && error.code === 'ROLE_IN_USE' ? error.problem : null;
  const inUse = (refused?.body as { assignedCount?: unknown } | null | undefined)?.assignedCount;
  const count = refused?.detail ? null : <p data-slot="assigned-count">배정된 구성원 {typeof inUse === 'number' ? inUse : live.assignedCount}명</p>;

  const text = {
    deactivate: { title: `'${role.name}' 역할을 비활성화합니다.`, confirm: '비활성화', lead: '이 역할은 사용자에게 지정하는 선택지에서 빠집니다. 다시 켤 수 있습니다.' },
    reactivate: { title: `'${role.name}' 역할을 다시 사용합니다.`, confirm: '재활성화', lead: '이 역할이 다시 권한을 줍니다.' },
    'restore-defaults': { title: `'${role.name}' 역할의 권한을 기본값으로 되돌립니다.`, confirm: '기본값 복원', lead: '지금 권한표가 기본값으로 바뀝니다.' },
  }[action];

  return (
    <ConfirmDialog
      icon={action !== 'reactivate'}
      title={text.title}
      body={
        <>
          <p>{restore && changed.length === 0 ? '이미 기본값과 같습니다. 바뀌는 권한이 없습니다.' : text.lead}</p>
          {count}
          {action === 'restore-defaults' && !restore && <p data-slot="restore-unknown">되돌리면 조회 범위가 넓어질 수 있습니다.</p>}
          {widened.length > 0 && restore && (
            <>
              <p>
                <b>{ROLES_TEXT.widen}</b>
              </p>
              <WidenedNotice name={role.name} count={role.assignedCount} rows={widened} changes={restore} />
            </>
          )}
          {restore && changed.length > 0 && (
            <div data-slot="restore-summary">
              <h3 className="c-perm-h">변경 요약 {changed.length}건</h3>
              <ChangeList rows={changed} changes={restore} />
            </div>
          )}
        </>
      }
      confirmLabel={text.confirm}
      pendingLabel="처리 중…"
      busy={busy}
      error={error}
      describe={roleErrorDisplay}
      onReload={() => void reload(latest).then(() => setError(null), setError)}
      onConfirm={() => void run()}
      onCancel={onCancel}
      returnFocus={returnFocus}
      actions={{ confirm: 'role-action-confirm', cancel: 'role-action-cancel' }}
    />
  );
}
