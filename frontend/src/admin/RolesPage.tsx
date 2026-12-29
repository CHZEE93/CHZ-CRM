/**
 * 역할·권한 (P6 FE-A2, screen-spec §9.6) — `/admin/roles`, 영역 이름 `role-list`(목록) · `role-detail`(편집표).
 * 왼쪽 역할 목록(공통 코드 화면과 같은 틀) + 오른쪽 권한 편집표. 고른 역할은 URL `?role=<id>`.
 *
 *   헤더 행위   `availableActions`대로: `이 역할 복사`(copy) · `이름 변경`(update). 모르는 행위는 그리지 않는다
 *   편집표      서버가 준 순서 그대로. 편집 가능 여부·선택지·잠금 문구는 서버 값(`roles.ts` 머리말)
 *   묶인 권한    직접 고른 값을 기억하고 보이는 값은 매번 묶임 상한에 맞춰 계산한다(`effectiveOf`) — 상한이 돌아오면 값도 돌아온다
 *   저장        `update-permissions`가 허용할 때 전체 교체(If-Match). 저장 전 변경 요약, 넓히는 변경이 있으면 확인 창
 *   상태·복원    `deactivate`·`reactivate`·`restore-defaults` — `RoleActionDialog`
 */
import { OwnershipWarningBanner, warningsOf, type Warnings } from './OwnershipWarnings';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { ApiClient } from '../api/client';
import { describeError } from '../api/errorCatalog';
import { isApiError, isApiErrorOf } from '../api/problem';
import { detailQuery, queryKeys } from '../api/query';
import { useAuthOptional } from '../auth/AuthProvider';
import { useApi } from '../customer/api';
import { ActionButton, collapseBlockedPair, resolveActions, withoutRedundantToggle, type ActionSpec } from '../detail/actions';
import { ConfirmDialog, DISCARD_TEXT, ErrorBanner, LeaveGuard, ModalForm, TextField, useAppForm, useModalFlow, useReloadLock, validationSummary } from '../forms';
import { lookupKeys } from '../lookups/queries';
import { ForbiddenState } from '../pages/states';
import { InputLostLine } from '../forms/InputLostLine';
import { sendingFor } from '../api/session';
import { useInputLost } from '../forms/unsaved';
import type { FocusTarget } from '../ui/focus';
import { EmptyContent, ErrorContent, LoadingBox, stateAttrs } from '../ui/states';
import { useToast } from '../ui/toast';
import { useSettleFocus } from '../ui/useSettleFocus';
import { trimmedTooLong } from './names';
import { RoleActionDialog } from './RoleActionDialog';
import { ChangeList, WidenedNotice } from './RoleChanges';
import { ROLES_TEXT, names, roleErrorDisplay, withReason } from './roleText';
import { resourceLabel, resourceOf } from './permissionLabels';
import {
  NONE_LABEL,
  boundOf,
  changedRows,
  effectiveOf,
  grantsText,
  labelsOf,
  prepareCopyRole,
  prepareRenameRole,
  putPermissions,
  replacementOf,
  roleListQuery,
  sameAsServer,
  scopeLabel,
  scopesOf,
  widenedRows,
  type Bound,
  type Cascade,
  type Changes,
  type LabelOf,
  type PermissionRow,
  type RoleAction,
  type RoleDetail,
  type RoleSummary,
} from './roles';
import { INACTIVE_ROLE_LABEL, ROLES_RESOURCE, USER_RESOURCE } from './users';

/** 함께 바뀐 권한의 낭독은 값이 정해진 뒤 한 번 — 방향키로 지나가는 동안에는 읽지 않는다 */
export const CASCADE_TIMING = { announceMs: 500 };

const SPECS: readonly ActionSpec[] = [
  { action: 'copy', label: '이 역할 복사', placement: 'secondary' },
  { action: 'update', label: '이름 변경', placement: 'secondary' },
  { action: 'restore-defaults', label: '기본값 복원', placement: 'secondary' },
  { action: 'deactivate', label: '비활성화', placement: 'secondary', danger: true },
  { action: 'reactivate', label: '재활성화', placement: 'secondary' },
  { action: 'update-permissions', label: '권한 저장', placement: 'primary' },
];
/** 누르면 저장하지 않은 편집을 잃는 행위 — 막지 않고 먼저 알린다 */
const ROLE_ACTIONS: readonly string[] = ['restore-defaults', 'deactivate', 'reactivate'];

const CASCADE_GROUPS = [
  { key: 'cascade-removed', title: '함께 빠지는 권한', removed: true },
  { key: 'cascade-narrowed', title: '함께 좁아지는 권한', removed: false },
] as const;

/** 역할 이름·권한이 바뀌면 옛 값을 보일 수 있는 조회: 역할(선택지·목록·단건), 사용자(이름·필터), 구성원 선택지(역할·이관 자격) */
function refreshRoleData(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: [ROLES_RESOURCE] });
  void qc.invalidateQueries({ queryKey: [USER_RESOURCE] });
  void qc.invalidateQueries({ queryKey: lookupKeys.members });
}

export function RolesPage() {
  const api = useApi();
  const list = useQuery(roleListQuery(api));
  if (!list.data) {
    if (isApiErrorOf(list.error, 'forbidden')) return <ForbiddenState traceId={describeError(list.error).traceId ?? undefined} />;
    return (
      <div className="c-page">
        <section className="p-card" aria-label="역할·권한" {...stateAttrs(list.isError ? 'error' : 'loading', 'role-list')}>
          {list.isError ? <ErrorContent error={list.error} title="역할 목록을 불러오지 못했습니다." onRetry={() => void list.refetch()} /> : <LoadingBox text="역할 목록을 불러오고 있습니다…" />}
        </section>
      </div>
    );
  }
  return <Roles api={api} roles={list.data} />;
}

function Roles({ api, roles }: { api: ApiClient; roles: readonly RoleSummary[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const id = sp.get('role') ?? roles[0]?.id ?? null;
  const detail = useQuery({ ...detailQuery<RoleDetail>(api, ROLES_RESOURCE, id ?? ''), enabled: !!id });
  const flow = useModalFlow<'copy'>();
  const inputLost = useInputLost(); // 편집하던 역할이 없어지거나 볼 수 없게 됐을 때(screen-spec §10)
  const [source, setSource] = useState<RoleDetail | null>(null);
  // 복사 성공: 새 역할의 편집표가 그려지면 그 이름으로
  const settle = useSettleFocus({ open: flow.key !== null, version: detail.data?.data.id, find: () => document.getElementById('role-name') });

  return (
    <div className="c-page">
      <div className="c-tree-cols" data-slot="role-body">
        <nav className="p-card c-tree" aria-labelledby="role-list-title">
          <div className="p-card-h">
            <h2 id="role-list-title">역할</h2>
            <span className="p-count">{roles.length}</span>
          </div>
          {roles.length === 0 ? (
            <div {...stateAttrs('empty', 'role-list')}>
              <EmptyContent title="역할이 없습니다." />
            </div>
          ) : (
            <ul data-state-region="role-list">
              {roles.map((r) => (
                <li key={r.id}>
                  <Link to={{ search: `?role=${encodeURIComponent(r.id)}` }} replace aria-current={r.id === id ? 'page' : undefined} data-role-id={r.id}>
                    {r.name} ({r.assignedCount}명){r.isSystem ? ` · ${ROLES_TEXT.system}` : ''}
                    {r.isActive ? '' : ` · ${INACTIVE_ROLE_LABEL}`}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </nav>
        {!id ? null : !detail.data ? (
          <section className="p-card c-rec-main" aria-label="권한" {...stateAttrs(detail.isError ? 'error' : 'loading', 'role-detail')}>
            {isApiErrorOf(detail.error, 'forbidden') ? (
              <ForbiddenState traceId={describeError(detail.error).traceId ?? undefined} inputLost={inputLost} />
            ) : detail.isError ? (
              <>
                <ErrorContent error={detail.error} title="역할을 불러오지 못했습니다." onRetry={() => void detail.refetch()} />
                {inputLost && flow.key === null && (
                  <p className="c-latest-note">
                    <InputLostLine />
                  </p>
                )}
              </>
            ) : (
              <LoadingBox text="역할을 불러오고 있습니다…" />
            )}
          </section>
        ) : (
          <RolePanel
            key={id}
            api={api}
            role={detail.data.data}
            onCopy={(r) => {
              setSource(r);
              flow.open('copy');
            }}
          />
        )}
      </div>
      {flow.key === 'copy' && source && (
        <CopyModal
          api={api}
          source={source}
          returnFocus={flow.returnFocus}
          onClose={flow.close}
          onSaved={(res) => {
            qc.setQueryData(queryKeys.detail(ROLES_RESOURCE, res.data.id), res);
            refreshRoleData(qc);
            settle();
            flow.closeSettled();
            setSp({ role: res.data.id }, { replace: true });
            toast(`'${res.data.name}' 역할을 만들었습니다. 사용자 배정은 복사되지 않습니다.`);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 고른 역할

interface Draft {
  /** 고치기 시작한 때의 서버 값 — 그사이 다시 읽혀도 If-Match와 비교 기준은 이것(412가 알려 준다) */
  base: RoleDetail;
  /** 사용자가 직접 고른 값만. 보이는 값·저장 값은 `effectiveOf`로 계산한다 */
  picked: Changes;
}

/** 값이 멈춘 뒤의 낭독 문장. 저장·되돌리기는 `reset`으로 비운다 */
function useCascadeAnnouncement(text: string): [string, () => void] {
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSpoken((prev) => text || (prev ? ROLES_TEXT.restored : '')), CASCADE_TIMING.announceMs);
    return () => clearTimeout(t);
  }, [text]);
  return [spoken, useCallback(() => setSpoken(''), [])];
}

function RolePanel({ api, role, onCopy }: { api: ApiClient; role: RoleDetail; onCopy: (r: RoleDetail) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const auth = useAuthOptional();
  const flow = useModalFlow<'rename' | 'widen' | 'guard' | RoleAction>();
  const [asked, setAsked] = useState<RoleAction>('deactivate');
  const [draft, setDraft] = useState<Draft | null>(null);
  /** 화면 안 권한 편집의 입력 묶음(forms/unsaved) */
  const [bundle] = useState(() => ({}));
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const lock = useReloadLock();
  /** 불러오는 동안 고른 권한 — 되돌려 골랐어도 고친 것으로 남긴다 */
  const pickedMeanwhile = useRef<Record<string, string> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const [reloaded, setReloaded] = useState(false);
  const [failures, setFailures] = useState(0);
  /** 저장·복원 응답의 담당자 경고(P7 §6). 역할을 옮기면 이 패널이 새로 만들어져 사라진다 */
  const [warnings, setWarnings] = useState<Warnings | null>(null);
  // 보이는 변경이 있는 동안에만 고치기 시작한 때의 값을 붙든다
  const held = !!draft && changedRows(draft.base.permissions, effectiveOf(draft.base.permissions, draft.picked).changes).length > 0;
  const view = held ? draft!.base : role;
  const picked: Changes = draft?.picked ?? {};
  const rows = view.permissions;
  const { changes, cascaded } = effectiveOf(rows, picked);
  const labelOf = labelsOf(rows);
  const cascadeList = Object.entries(cascaded);
  const [announcement, resetAnnouncement] = useCascadeAnnouncement(cascadeList.length ? `함께 바뀐 권한: ${cascadeList.map(([p, c]) => `${labelOf(p)} ${c.to === '' ? '빠짐' : '좁아짐'}`).join(', ')}.` : '');
  const changed = changedRows(rows, changes);
  const widened = widenedRows(rows, changes);
  const dirty = changed.length > 0;
  const mismatched = changed.length === 0 ? [] : rows.filter((r) => r.editable && mismatchOf(r, boundOf(r, rows, changes), changes, labelOf));

  // 성공 뒤: 반대 전환 버튼이 생겼으면 그리로, 아니면 역할 이름
  const next = useRef<string>('');
  const settle = useSettleFocus({ open: flow.key !== null, version: role.version, find: () => document.querySelector<HTMLElement>(`[data-record="role"] [data-action="${next.current}"]`) ?? document.getElementById('role-name') });

  // 버튼·사유는 최신 응답 기준
  const resolved = resolveActions(SPECS, withoutRedundantToggle(role.availableActions, ['deactivate', 'reactivate']));
  const save = resolved.primary ? withReason(resolved.primary, role.assignedCount) : null;
  const canEdit = !!save?.enabled;
  // 저장하지 않은 변경이 있으면 다시 읽은 응답에서 수정 행위가 빠져도 편집 표·저장 줄을 남긴다 — 거절을 그 자리에 보인다(QA2-P7-09)
  const editing = canEdit || held;
  const { actions: headActions, blocked } = collapseBlockedPair(
    resolved.secondary.map((a) => withReason(a, role.assignedCount)).map((a) => (dirty && a.enabled && !ROLE_ACTIONS.includes(a.action) ? { ...a, enabled: false, reason: ROLES_TEXT.dirty } : a)),
    ['deactivate', 'reactivate'],
  );
  if (save && !save.enabled) blocked.push({ key: save.action, label: save.label, action: save });

  const press = (action: string) => {
    if (action === 'copy') return onCopy(view);
    if (action === 'update') return flow.open('rename');
    setAsked(action as RoleAction);
    flow.open(dirty ? 'guard' : (action as RoleAction));
  };

  // 저장이 거부되면 첫 오류 행의 선택, 없으면 배너로
  useEffect(() => {
    if (!failures) return;
    const el = document.querySelector<HTMLElement>('[data-slot="role-permissions"] [aria-invalid="true"]') ?? document.querySelector<HTMLElement>('[data-slot="role-save-area"] [data-slot="form-banner"]');
    el?.focus();
  }, [failures]);

  const clearErrors = () => {
    setError(null);
    setRowErrors({});
  };

  const setScope = (row: PermissionRow, value: string) => {
    const next: Record<string, string> = { ...picked };
    if (sameAsServer(row, value)) delete next[row.permission];
    else next[row.permission] = value;
    if (pickedMeanwhile.current) pickedMeanwhile.current[row.permission] = value;
    setDraft(Object.keys(next).length ? { base: view, picked: next } : null);
    setReloaded(false);
    const after = effectiveOf(rows, next).changes;
    const touched = rows.map((r) => r.permission).filter((p) => p === row.permission || changes[p] !== after[p]);
    if (touched.some((p) => rowErrors[p])) setRowErrors(Object.fromEntries(Object.entries(rowErrors).filter(([p]) => !touched.includes(p))));
  };

  const discard = () => {
    setDraft(null);
    resetAnnouncement();
    setReloaded(false);
    clearErrors();
    document.getElementById('role-name')?.focus();
  };

  const latest = async (): Promise<RoleDetail> => (await qc.fetchQuery({ ...detailQuery<RoleDetail>(api, ROLES_RESOURCE, role.id), staleTime: 0 })).data;

  /** 412: 입력은 두고 최신 값을 비교 기준·If-Match로 바꾼다 */
  const reload = () =>
    lock.run(async () => {
      const touched: Record<string, string> = {};
      pickedMeanwhile.current = touched;
      try {
        const fresh = await latest();
        setDraft((now) => {
          const kept = { ...now?.picked, ...touched };
          return Object.keys(kept).length ? { base: fresh, picked: kept } : null;
        });
        clearErrors();
        setReloaded(true);
        flow.close();
      } catch (e) {
        setError(e);
      } finally {
        pickedMeanwhile.current = null;
      }
    });

  const submit = async () => {
    if (inflight.current || lock.locked.current || !dirty) return;
    inflight.current = true;
    setBusy(true);
    clearErrors();
    setReloaded(false);
    setWarnings(null);
    const body = replacementOf(rows, changes);
    try {
      const res = await sendingFor(bundle, () => putPermissions(api, view, body));
      qc.setQueryData(queryKeys.detail(ROLES_RESOURCE, view.id), res);
      setWarnings(warningsOf(res.data));
      setDraft(null);
      resetAnnouncement();
      refreshRoleData(qc);
      settle();
      if (flow.key === 'widen') flow.closeSettled();
      toast(`'${view.name}' 역할의 권한을 저장했습니다.`);
    } catch (e) {
      const found: Record<string, string> = {};
      if (isApiError(e)) {
        for (const fm of describeError(e).fieldMessages) {
          const n = /^permissions\[(\d+)\]/.exec(fm.field ?? '')?.[1];
          const permission = n === undefined ? undefined : body[Number(n)]?.permission;
          if (permission) found[permission] = found[permission] ? `${found[permission]} ${fm.message}` : fm.message;
        }
      }
      setError(e);
      setRowErrors(found);
      // 422는 행 옆에 보인다 — 확인 창은 내린다. 그 밖(409·412·네트워크)은 창이 열려 있으면 창 안에
      if (flow.key === 'widen' && isApiErrorOf(e, 'validation')) flow.close();
      if (flow.key !== 'widen' || isApiErrorOf(e, 'validation')) setFailures((n) => n + 1);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  const onSave = () => {
    if (widened.length) {
      clearErrors();
      flow.open('widen');
    } else void submit();
  };

  const display = error && flow.key !== 'widen' ? roleErrorDisplay(error) : null;
  const unplaced = display?.fieldMessages.filter((m) => !rows.some((r) => rowErrors[r.permission]?.includes(m.message))) ?? [];

  return (
    <section className="p-card c-rec-main" aria-labelledby="role-name" data-record="role" {...stateAttrs(rows.length === 0 ? 'empty' : undefined, 'role-detail')}>
      <div className="p-card-h">
        <h2 id="role-name" tabIndex={-1}>
          {view.name}
        </h2>
        {view.isSystem && <span className="p-chip line">{ROLES_TEXT.system}</span>}
        <span className={`p-chip ${view.isActive ? 'success' : 'gray'}`}>{view.isActive ? '사용' : INACTIVE_ROLE_LABEL}</span>
        <span className="p-count">배정 {view.assignedCount}명</span>
        <span className="c-spacer" />
        <div className="c-actions" data-slot="record-actions">
          {headActions.map((a) => (
            <ActionButton key={a.action} action={a} onAction={(x) => press(x.action)} />
          ))}
        </div>
      </div>
      {blocked
        .filter((b) => b.action.reason !== ROLES_TEXT.dirty)
        .map(({ key, label, action: a }) => (
          // 사유는 버튼에도 붙어 있다(보조 기술) — 여기는 눌러 보기 전에 눈으로 읽는 줄
          <p className="p-hint c-perm-note" key={key} data-slot="blocked-reason" data-reason={a.source?.reasonCode ?? undefined}>
            <span aria-hidden="true">ⓘ </span>
            {label && `${label} 불가: `}
            {a.reason}
          </p>
        ))}
      {warnings && <OwnershipWarningBanner warnings={warnings} onClose={() => setWarnings(null)} />}
      {/* 낭독용(늘 있는 영역) — 눈으로 보는 목록은 아래 */}
      <p className="c-sr" role="status" data-slot="cascade-announce">
        {announcement}
      </p>
      {cascadeList.length > 0 && (
        <div className="c-perm-note" data-slot="cascade-notice">
          <p className="p-hint err">
            조회 권한에 맞춰 다음 권한 {cascadeList.length}개가 함께 바뀌었습니다. 조회 권한을 다시 주거나 넓히면 고른 값이 돌아옵니다.
          </p>
          <ul className="c-banner-list">
            {cascadeList.map(([p, c]) => (
              <li key={p}>
                {labelOf(p)}: {c.to === '' ? '빠짐' : `좁아짐 (${scopeLabel(c.from)} → ${scopeLabel(c.to)})`} — {names(c.by, labelOf)} 때문
              </li>
            ))}
          </ul>
        </div>
      )}
      {rows.length === 0 ? (
        <EmptyContent title="표시할 권한이 없습니다." />
      ) : (
        <div className="c-gridbody c-perm" data-slot="role-permissions" role="region" aria-label="권한 편집표" tabIndex={0}>
          <table className="p-table" aria-labelledby="role-name">
            <thead>
              <tr>
                <th scope="col">권한</th>
                <th scope="col">범위</th>
              </tr>
            </thead>
            {groupsOf(rows).map((g) => (
              <tbody key={g[0]!.permission}>
                <tr>
                  <th scope="colgroup" colSpan={2} data-group={resourceOf(g[0]!.permission)}>
                    {resourceLabel(g[0]!.permission)}
                  </th>
                </tr>
                {g.map((r) => (
                  <PermissionLine key={r.permission} row={r} rows={rows} changes={changes} picked={picked[r.permission] !== undefined} cascade={cascaded[r.permission]} editable={editing && r.editable} disabled={busy} error={rowErrors[r.permission]} onChange={(v) => setScope(r, v)} />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {(save || held) && (
        <div className="c-gridbody-pad" data-slot="role-save-area">
          {display && (
            <ErrorBanner
              display={display}
              summary={display.code === 'VALIDATION_ERROR' ? validationSummary(display.fieldMessages.length) : undefined}
              extra={unplaced}
              actions={display.kind === 'versionConflict' ? [{ key: 'reload', label: '최신 내용 불러오기', onClick: () => void reload() }] : undefined}
            />
          )}
          {reloaded && (
            <p className="p-hint" role="status">
              {ROLES_TEXT.reloaded}
            </p>
          )}
          {dirty && (
            <div data-slot="change-summary">
              <h3 className="c-perm-h">변경 요약 {changed.length}건</h3>
              <ChangeList labelOf={labelOf} rows={changed.filter((r) => !cascaded[r.permission])} changes={changes} />
              {CASCADE_GROUPS.map((g) => {
                const list = changed.filter((r) => cascaded[r.permission] && (changes[r.permission] === '') === g.removed);
                return list.length === 0 ? null : (
                  <div key={g.key} data-slot={g.key}>
                    <h4 className="c-perm-h">
                      {g.title} {list.length}건
                    </h4>
                    <ChangeList labelOf={labelOf} rows={list} changes={changes} cascaded={cascaded} />
                  </div>
                );
              })}
              {mismatched.length > 0 && (
                <p className="p-hint err" data-slot="mismatch-count">
                  조회 권한과 맞지 않는 권한이 {mismatched.length}개 있습니다. 그대로 저장하면 거부될 수 있습니다.
                </p>
              )}
            </div>
          )}
          <p className="p-hint">{ROLES_TEXT.menuHint}</p>
          <div className="c-actions">
            {draft && (
              <button className="p-btn ghost" type="button" onClick={discard} disabled={busy} data-action="discard">
                되돌리기
              </button>
            )}
            {save && (
              <button
                className="p-btn primary"
                type="button"
                data-action="update-permissions"
                disabled={busy || lock.reloading || (canEdit && !dirty)}
                aria-disabled={!canEdit || undefined}
                title={canEdit ? (dirty ? undefined : '변경한 내용이 없습니다.') : (save.reason ?? undefined)}
                onClick={() => {
                  if (canEdit) onSave();
                }}
              >
                {busy ? (
                  <>
                    <span className="c-spin" aria-hidden="true" /> 저장 중…
                  </>
                ) : (
                  save.label
                )}
              </button>
            )}
          </div>
        </div>
      )}
      {/* 라우터의 이탈 확인은 하나만 걸 수 있다 — 고친 것이 있을 때만 건다(그때는 입력 창이 열리지 않는다) */}
      {dirty && <LeaveGuard when bundle={bundle} />}

      {flow.key === 'widen' && (
        <ConfirmDialog
          icon
          title={ROLES_TEXT.widen}
          body={<WidenedNotice name={view.name} count={view.assignedCount} rows={widened} changes={changes} />}
          describe={roleErrorDisplay}
          confirmLabel="저장"
          pendingLabel="저장 중…"
          busy={busy}
          error={error}
          onReload={reload}
          onConfirm={() => void submit()}
          onCancel={() => {
            clearErrors();
            flow.close();
          }}
          returnFocus={flow.returnFocus}
          actions={{ confirm: 'widen-confirm', cancel: 'widen-cancel' }}
        />
      )}
      {flow.key === 'guard' && (
        <ConfirmDialog
          icon
          title="저장하지 않은 권한 변경이 사라집니다."
          confirmLabel="계속"
          cancelLabel={DISCARD_TEXT.keep}
          onConfirm={() => flow.replace(asked)}
          onCancel={flow.close}
          returnFocus={flow.returnFocus}
          actions={{ confirm: 'guard-confirm', cancel: 'guard-cancel' }}
        />
      )}
      {(flow.key === 'deactivate' || flow.key === 'reactivate' || flow.key === 'restore-defaults') && (
        <RoleActionDialog
          api={api}
          role={role}
          action={flow.key}
          latest={latest}
          returnFocus={flow.returnFocus}
          onCancel={flow.close}
          onDone={(res, before) => {
            const done = flow.key as RoleAction;
            qc.setQueryData(queryKeys.detail(ROLES_RESOURCE, res.data.id), res);
            setDraft(null);
            resetAnnouncement();
            clearErrors();
            refreshRoleData(qc);
            void auth?.refresh().catch(() => undefined);
            setWarnings(warningsOf(res.data));
            // 이미 기본값이면 version이 그대로다 — 연 버튼이 남아 있으므로 거기로 돌아간다
            if (res.data.version === before) flow.close();
            else {
              next.current = done === 'deactivate' ? 'reactivate' : done === 'reactivate' ? 'deactivate' : done;
              settle();
              flow.closeSettled();
            }
            toast(
              done === 'deactivate'
                ? `'${res.data.name}' 역할을 비활성화했습니다.`
                : done === 'reactivate'
                  ? `'${res.data.name}' 역할을 다시 사용합니다.`
                  : res.data.version === before
                    ? `'${res.data.name}' 역할은 이미 기본값입니다.`
                    : `'${res.data.name}' 역할의 권한을 기본값으로 되돌렸습니다.`,
            );
          }}
        />
      )}
      {flow.key === 'rename' && (
        <RenameModal
          api={api}
          role={role}
          latest={latest}
          returnFocus={flow.returnFocus}
          onClose={flow.close}
          onSaved={(res) => {
            qc.setQueryData(queryKeys.detail(ROLES_RESOURCE, res.data.id), res);
            refreshRoleData(qc);
            // 헤더 사용자 메뉴의 역할 이름(roleRefs). 실패해도 다음 로그인·403 재조회에서 맞춰진다
            void auth?.refresh().catch(() => undefined);
            flow.close();
            toast(`'${res.data.name}' 역할의 이름을 저장했습니다.`);
          }}
        />
      )}
    </section>
  );
}

/** 서버 순서를 유지한 채 이어지는 같은 리소스끼리 묶는다 */
function groupsOf(rows: readonly PermissionRow[]): PermissionRow[][] {
  const out: PermissionRow[][] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && resourceOf(last[0]!.permission) === resourceOf(r.permission)) last.push(r);
    else out.push([r]);
  }
  return out;
}

/** 지금 선택이 묶인 범위 밖이면 무엇이 왜 맞지 않는지 */
function mismatchOf(row: PermissionRow, bound: Bound | null, changes: Changes, labelOf: LabelOf): string | null {
  if (!bound || scopesOf(row, changes).every(bound.allows)) return null;
  if (bound.limit === null) return `${names(bound.by, labelOf)} 권한(전체 보기)이 없어 줄 수 없습니다. 해제하거나 ${names(bound.by, labelOf)} 권한을 먼저 주세요.`;
  if (bound.mode === 'SAME') return `${names(bound.by, labelOf)} 범위(${scopeLabel(bound.limit)})와 같아야 합니다. 범위를 바꿔 주세요.`;
  return `${names(bound.by, labelOf)} 범위(${scopeLabel(bound.limit)})보다 넓습니다. 범위를 바꿔 주세요.`;
}

function PermissionLine({ row, rows, changes, picked, cascade, editable, disabled, error, onChange }: { row: PermissionRow; rows: readonly PermissionRow[]; changes: Changes; picked: boolean; cascade: Cascade | undefined; editable: boolean; disabled: boolean; error: string | undefined; onChange: (value: string) => void }) {
  const labelOf = labelsOf(rows);
  const name = row.label;
  const noteId = `perm-note-${row.permission}`;
  const bound = editable ? boundOf(row, rows, changes) : null;
  const current = scopesOf(row, changes);
  const value = current.length === 0 ? '' : current[current.length - 1]!;
  const allowed = row.allowedScopes.filter((s) => !bound || bound.allows(s));
  // 지금 값이 선택지 밖이어도 조용히 바꾸지 않고 그대로 보인다
  const options: string[] = value && !(allowed as string[]).includes(value) ? [...allowed, value] : allowed;
  const mismatch = editable ? mismatchOf(row, bound, changes, labelOf) : null;
  // 고를 것도 해제할 것도 없는 행. 직접 고친 행은 잠그지 않는다(초점 유지)
  const unselectable = options.length === 0 && !picked;
  const limited =
    !mismatch && bound && allowed.length < row.allowedScopes.length
      ? bound.limit === null
        ? `${names(bound.by, labelOf)} 권한(전체 보기)이 없어 줄 수 없습니다.`
        : `${names(bound.by, labelOf)} 범위(${scopeLabel(bound.limit)})에 맞는 선택지만 보입니다.`
      : null;
  const together = cascade ? `${names(cascade.by, labelOf)} 때문에 함께 ${cascade.to === '' ? '빠집니다' : '좁아졌습니다'}.` : null;
  const locked = !row.editable ? row.lockedMessage : null;
  const notes = [row.notice, together, mismatch, error, limited, locked].filter(Boolean);
  return (
    <tr data-permission={row.permission} data-changed={changes[row.permission] !== undefined || undefined} data-cascaded={cascade ? (cascade.to === '' ? 'removed' : 'narrowed') : undefined}>
      <td>
        <b>{name}</b>
        {notes.length > 0 && (
          <div id={noteId}>
            {row.notice && (
              // 고르기 전에 읽는 안내 — 선택 칸의 설명으로도 이어진다
              <div className="p-hint" data-slot="notice">
                <span aria-hidden="true">ⓘ </span>
                {row.notice}
              </div>
            )}
            {together && (
              <div data-slot="cascaded">
                <span className="p-chip request">{cascade!.to === '' ? '함께 빠짐' : '함께 좁아짐'}</span> <span className="p-hint">{together}</span>
              </div>
            )}
            {mismatch && (
              <div className="p-hint err" data-slot="mismatch">
                {mismatch}
              </div>
            )}
            {error && (
              <div className="p-hint err" data-field-error="">
                {error}
              </div>
            )}
            {limited && (
              <div className="p-hint" data-slot="limited">
                {limited}
              </div>
            )}
            {locked && (
              <div className="p-hint" data-slot="locked">
                {locked}
              </div>
            )}
          </div>
        )}
      </td>
      <td>
        {editable ? (
          <select
            className="p-select"
            aria-label={`${name} 범위`}
            aria-describedby={notes.length ? noteId : undefined}
            aria-invalid={mismatch || error ? true : undefined}
            value={value}
            disabled={disabled || unselectable}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">{NONE_LABEL}</option>
            {options.map((s) => (
              <option key={s} value={s}>
                {scopeLabel(s)}
              </option>
            ))}
          </select>
        ) : (
          <span data-slot="granted">{grantsText(row)}</span>
        )}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------- 복사·이름 변경

const NAME_MAX = 100;
const nameTooLong = trimmedTooLong(NAME_MAX);

function CopyModal({ api, source, onClose, returnFocus, onSaved }: { api: ApiClient; source: RoleDetail; onClose: () => void; returnFocus?: FocusTarget | null; onSaved: (res: Awaited<ReturnType<ReturnType<typeof prepareCopyRole>['send']>>) => void }) {
  const form = useAppForm<{ name: string }, RoleDetail>({
    defaultValues: { name: '' },
    prepare: (v) => prepareCopyRole(api, { name: v.name.trim(), sourceRoleId: source.id }),
    onSuccess: onSaved,
  });
  return (
    <ModalForm form={form} title={`'${source.name}' 역할을 복사해 새 역할을 만듭니다.`} submitLabel="만들기" pendingLabel="만드는 중…" onClose={onClose} returnFocus={returnFocus} intro={<p className="p-hint">{ROLES_TEXT.copyHint}</p>}>
      <TextField name="name" label="새 역할 이름" required validate={nameTooLong} autoFocus />
    </ModalForm>
  );
}

function RenameModal({ api, role, latest, onClose, returnFocus, onSaved }: { api: ApiClient; role: RoleDetail; latest: () => Promise<RoleDetail>; onClose: () => void; returnFocus?: FocusTarget | null; onSaved: (res: Awaited<ReturnType<ReturnType<typeof prepareRenameRole>['send']>>) => void }) {
  // If-Match는 창을 연 때의 버전 — 412 뒤 `최신 내용 불러오기`를 눌러야 새 버전을 쓴다(입력은 그대로)
  const base = useRef(role);
  const form = useAppForm<{ name: string }, RoleDetail>({
    defaultValues: { name: role.name },
    prepare: (v) => prepareRenameRole(api, base.current, v.name.trim()),
    onSuccess: onSaved,
    onReload: async () => {
      base.current = await latest();
      return { name: base.current.name };
    },
  });
  const name = form.methods.watch('name');
  return (
    <ModalForm form={form} title="역할 이름을 바꿉니다." submitLabel="저장" pendingLabel="저장 중…" onClose={onClose} returnFocus={returnFocus} blockedReason={name.trim() === form.baseline.name ? '변경한 내용이 없습니다.' : null}>
      <TextField name="name" label="역할 이름" required validate={nameTooLong} autoFocus />
    </ModalForm>
  );
}
