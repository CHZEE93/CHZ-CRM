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

/**
 * 편집표 행. `scopeBoundBy`·`scopeBoundMode`·`lockedMessage`는 Backend의 다음 계약 커밋에서 온다 —
 * 그 커밋을 병합하면 생성 타입에 들어오므로 이 덧붙임을 지운다.
 */
export type PermissionRow = RolePermissionRowOut & {
  scopeBoundBy?: string | null;
  scopeBoundMode?: string | null;
  lockedMessage?: string | null;
};
export type RoleDetail = Omit<AdminRoleDetailOut, 'permissions'> & { permissions: PermissionRow[] };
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

/** 교체 본문: `editable` 행 전부(고치지 않은 것은 서버 값 그대로) */
export function replacementOf(rows: readonly PermissionRow[], changes: Changes): RolePermissionIn[] {
  return rows.filter((r) => r.editable).flatMap((r) => scopesOf(r, changes).map((scope) => ({ permission: r.permission, scope: scope as RolePermissionIn['scope'] })));
}

// ---------------------------------------------------------------- 다른 행에 묶인 범위

export interface Bound {
  by: string;
  mode: 'AT_MOST' | 'SAME';
  /** 묶는 행의 지금 범위. null = 부여돼 있지 않아 이 행은 줄 수 없다 */
  limit: string | null;
  allows: (scope: string) => boolean;
}

/**
 * `scopeBoundBy`·`scopeBoundMode` 해석. 묶는 행의 **지금 선택**(고치지 않았으면 서버의 FULL 부여)만 읽고 따라가지 않으므로
 * 서로 묶어도 돌지 않는다. 모르는 mode·없는 행·순서를 모르는 범위면 제한하지 않는다(null).
 */
export function boundOf(row: PermissionRow, rows: readonly PermissionRow[], changes: Changes): Bound | null {
  const mode = row.scopeBoundMode;
  if (!row.scopeBoundBy || (mode !== 'AT_MOST' && mode !== 'SAME')) return null;
  const by = rows.find((r) => r.permission === row.scopeBoundBy);
  if (!by) return null;
  const changed = changes[by.permission];
  const scopes = changed === undefined ? by.grants.filter((g) => g.accessLevel === 'FULL').map((g) => g.scope as string) : changed === '' ? [] : [changed];
  if (scopes.length === 0) return { by: by.permission, mode, limit: null, allows: () => false };
  if (scopes.some((s) => RANK[s] === undefined)) return null;
  const limit = scopes.reduce((a, b) => (RANK[b]! > RANK[a]! ? b : a));
  return { by: by.permission, mode, limit, allows: (s) => RANK[s] === undefined || (mode === 'SAME' ? s === limit : RANK[s]! <= RANK[limit]!) };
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
