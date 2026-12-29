/**
 * 역할·권한 도메인 (P6 FE-A2) — 계약: `/api/v1/admin/roles`(api-conventions §3.3).
 *
 * 편집 가능 여부·선택지·잠금 문구는 **서버 응답만** 쓴다(`editable`·`allowedScopes`·`lockedMessage`·`availableActions`).
 * 다른 행에 묶인 범위는 서버가 준 `scopeBoundBy`·`scopeBoundMode`를 해석하는 규칙 하나(`boundOf`)로만 좁힌다 —
 * 권한 이름을 화면에 적지 않는다. 최종 판단은 서버(422 `PERMISSION_NOT_ASSIGNABLE`)다.
 */
import type { ApiClient } from '../api/client';
import type { AdminRoleDetailOut, AdminRoleList, AdminRoleOut, RoleCreateIn, RolePermissionIn, RolePermissionRowOut } from '../api/generated';
import type { Submission } from '../forms/core';
import { ROLES_RESOURCE } from './users';

export type PermissionRow = RolePermissionRowOut;
export type RoleDetail = AdminRoleDetailOut;
export type RoleSummary = AdminRoleOut;

const rolePath = (id: string) => `/${ROLES_RESOURCE}/${encodeURIComponent(id)}`;

/** 관리 화면 목록 — 꺼진 역할 포함 */
export const roleListQuery = (api: ApiClient) => ({
  queryKey: [ROLES_RESOURCE, 'admin-list'] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }) => (await api.get<AdminRoleList>(`/${ROLES_RESOURCE}`, { query: { includeInactive: true }, signal })).data.items,
});

export const prepareCopyRole = (api: ApiClient, body: RoleCreateIn) => api.prepareCreate<RoleDetail>(`/${ROLES_RESOURCE}`, body);

export function prepareRenameRole(api: ApiClient, target: { id: string; version: number }, name: string): Submission<RoleDetail> {
  const send = () => api.patch<RoleDetail>(rolePath(target.id), target, { name });
  return { send, resend: send, canResend: false };
}

export type RoleAction = 'deactivate' | 'reactivate' | 'restore-defaults';

export const prepareRoleAction = (api: ApiClient, target: { id: string; version: number }, action: RoleAction) => api.prepareAction<RoleDetail>(`${rolePath(target.id)}/actions/${action}`, target);

/** 복원이 바꾸는 것(저장 전 변경과 같은 모양). 빈 배열 = 기본값에는 없는 권한, `null` = 되돌릴 기본값이 없어 비교하지 않는다 */
export function restoreChanges(rows: readonly PermissionRow[]): Changes | null {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const next = row.defaultGrants;
    if (next === null) return null;
    const scope = next[0]?.scope ?? '';
    if (row.editable && !sameAsServer(row, scope)) out[row.permission] = scope;
  }
  return out;
}

/** 권한 전체 교체 */
export const putPermissions = (api: ApiClient, target: { id: string; version: number }, permissions: RolePermissionIn[]) => api.put<RoleDetail>(`${rolePath(target.id)}/permissions`, target, { permissions });

// ---------------------------------------------------------------- 편집값

/** 사용자가 고친 행만 담는다. 값 `''` = 부여하지 않음 */
export type Changes = Readonly<Record<string, string>>;

export const SCOPE_LABEL: Readonly<Record<string, string>> = { OWN: '본인', COMPANY: '기업 전체' };
export const NONE_LABEL = '없음';
export const scopeLabel = (scope: string) => (scope === '' ? NONE_LABEL : (SCOPE_LABEL[scope] ?? scope));

/** 넓고 좁음의 순서. 모르는 범위 값은 순서가 없다 */
const RANK: Readonly<Record<string, number>> = { OWN: 0, COMPANY: 1 };

export type LabelOf = (permission: string) => string;

/** 권한 이름은 서버가 행마다 준 `label`이다. 표에 없는 코드는 코드 그대로 */
export function labelsOf(rows: readonly PermissionRow[]): LabelOf {
  const byCode = new Map(rows.map((r) => [r.permission, r.label]));
  return (permission) => byCode.get(permission) ?? permission;
}

export const grantsText = (row: PermissionRow) =>
  row.grants.length === 0 ? NONE_LABEL : row.grants.map((g) => `${scopeLabel(g.scope)}${g.accessLevel === 'SUMMARY' ? '(요약만)' : ''}`).join(', ');

/** 지금 화면에서 그 행이 가진 범위들 */
export function scopesOf(row: PermissionRow, changes: Changes): string[] {
  const v = changes[row.permission];
  if (v === undefined) return row.grants.map((g) => g.scope);
  return v === '' ? [] : [v];
}

/** 고친 값이 서버 값과 같은가 */
export function sameAsServer(row: PermissionRow, value: string): boolean {
  return value === '' ? row.grants.length === 0 : row.grants.length === 1 && row.grants[0]!.scope === value;
}

export const changedRows = (rows: readonly PermissionRow[], changes: Changes) => rows.filter((r) => r.editable && changes[r.permission] !== undefined && !sameAsServer(r, changes[r.permission]!));

/**
 * 교체 본문: `editable` 행 중 선택된 것만(고치지 않은 것은 서버 값 그대로). `editable: false` 행은 넣지 않는다 —
 * 서버가 그 부여를 그대로 두며, 넣으면 422다. `editable` 행인데 본문에 없는 권한은 제거된다.
 */
export function replacementOf(rows: readonly PermissionRow[], changes: Changes): RolePermissionIn[] {
  return rows.filter((r) => r.editable).flatMap((r) => scopesOf(r, changes).map((scope) => ({ permission: r.permission, scope: scope as RolePermissionIn['scope'] })));
}

// ---------------------------------------------------------------- 다른 행에 묶인 범위

export interface Bound {
  mode: 'AT_MOST' | 'SAME';
  /** 상한이 되는 범위. null = 이 행은 줄 수 없다 */
  limit: string | null;
  /** 사유에 이름을 댈 권한: 부여가 없는 것, 있으면 가장 좁은 것 */
  by: readonly string[];
  allows: (scope: string) => boolean;
}

/**
 * `scopeBoundBy`(배열)·`scopeBoundMode` 해석. 묶는 행의 **지금 값**(`changes` — 화면에서는 상한에 맞춰 계산한 값,
 * 고치지 않았으면 서버의 FULL 부여)만 읽는다. 묶는 권한들 중 가장 좁은 범위가 상한이고(`SAME`은 그 범위 그대로),
 * 하나라도 FULL 부여가 없으면 줄 수 없다. 모르는 mode, 표에 없는 권한, 순서를 모르는 범위는 제한에 넣지 않는다.
 */
export function boundOf(row: PermissionRow, rows: readonly PermissionRow[], changes: Changes): Bound | null {
  const mode = row.scopeBoundMode;
  if (mode !== 'AT_MOST' && mode !== 'SAME') return null;
  const missing: string[] = [];
  const found: { permission: string; scope: string }[] = [];
  for (const id of row.scopeBoundBy) {
    const by = rows.find((r) => r.permission === id);
    if (!by) continue;
    // 잠긴 행에 남은 옛 편집값(최신 내용을 불러온 뒤)은 읽지 않는다
    const changed = by.editable ? changes[id] : undefined;
    const scopes = changed === undefined ? by.grants.filter((g) => g.accessLevel === 'FULL').map((g) => g.scope as string) : changed === '' ? [] : [changed];
    if (scopes.length === 0) missing.push(id);
    else if (scopes.every((s) => RANK[s] !== undefined)) found.push({ permission: id, scope: scopes.reduce((a, b) => (RANK[b]! > RANK[a]! ? b : a)) });
  }
  if (missing.length) return { mode, limit: null, by: missing, allows: () => false };
  if (found.length === 0) return null;
  const limit = found.reduce((a, b) => (RANK[b.scope]! < RANK[a]! ? b.scope : a), found[0]!.scope);
  return {
    mode,
    limit,
    by: found.filter((f) => f.scope === limit).map((f) => f.permission),
    allows: (s) => RANK[s] === undefined || (mode === 'SAME' ? s === limit : RANK[s]! <= RANK[limit]!),
  };
}

// ---------------------------------------------------------------- 함께 빠지거나 좁아지는 권한

/** 묶는 권한 때문에 사용자가 고른(또는 서버의) 값과 다르게 보이는 행 */
export interface Cascade {
  /** 원인이 된 묶는 권한 */
  by: readonly string[];
  /** 사용자가 고른 값(고르지 않았으면 서버 값) */
  from: string;
  /** 지금 상한에 맞춘 값. `''` = 빠짐 */
  to: string;
}

const valueOf = (row: PermissionRow, changes: Changes) => scopesOf(row, changes).at(-1) ?? '';

/**
 * 사용자가 **직접 고른 값**(`picked`)에서 화면·저장의 값을 매번 계산한다 — 고른 순서와 상관없고, 묶는 권한이 다시 충분해지면
 * 고른 값이 그대로 돌아온다. 지금 상한을 넘는 값은 줄여 보일 뿐(빼거나 좁힘) 넓히지는 않는다(`SAME`에서 넓혀야 맞으면
 * 그대로 두고 행에 이유). 직접 고르지 않았고 서버 값부터 맞지 않던 행도 손대지 않는다.
 */
export function effectiveOf(rows: readonly PermissionRow[], picked: Changes): { changes: Changes; cascaded: Readonly<Record<string, Cascade>> } {
  const changes: Record<string, string> = {};
  for (const row of rows) if (row.editable && picked[row.permission] !== undefined) changes[row.permission] = picked[row.permission]!;
  const cascaded: Record<string, Cascade> = {};
  const untouchable = new Set(
    rows.filter((r) => picked[r.permission] === undefined && boundOf(r, rows, {}) && !scopesOf(r, {}).every(boundOf(r, rows, {})!.allows)).map((r) => r.permission),
  );
  // 여러 단계 묶임은 되풀이해 따라간다. 횟수 상한은 서로 묶인 응답에서도 끝나게
  for (let pass = 0, again = true; again && pass <= rows.length; pass++) {
    again = false;
    for (const row of rows) {
      const want = valueOf(row, picked);
      if (!row.editable || !want || untouchable.has(row.permission)) continue;
      const bound = boundOf(row, rows, changes);
      let to = want;
      if (bound && !bound.allows(want)) {
        if (bound.limit === null) to = '';
        else if (RANK[bound.limit]! < RANK[want]!) to = row.allowedScopes.some((s) => s === bound.limit) ? bound.limit : '';
      }
      if (to === want) delete cascaded[row.permission];
      else cascaded[row.permission] = { by: bound!.by, from: want, to };
      if (to === valueOf(row, changes)) continue;
      if (sameAsServer(row, to)) delete changes[row.permission];
      else changes[row.permission] = to;
      again = true;
    }
  }
  return { changes, cascaded };
}

// ---------------------------------------------------------------- 넓히는 변경

/**
 * 다른 담당자의 기록까지 보이게 되는 변경: 본인 범위를 고를 수 있는 권한(`allowedScopes`에 `OWN`)이
 * 지금보다 넓은 범위를 얻는다(자기 것 → 기업 전체, 없음 → 기업 전체).
 */
export function widenedRows(rows: readonly PermissionRow[], changes: Changes): PermissionRow[] {
  return changedRows(rows, changes).filter((r) => {
    if (!r.allowedScopes.includes('OWN')) return false;
    const after = RANK[changes[r.permission]!];
    const before = Math.max(-1, ...r.grants.map((g) => RANK[g.scope] ?? -1));
    return after !== undefined && after > 0 && after > before;
  });
}
