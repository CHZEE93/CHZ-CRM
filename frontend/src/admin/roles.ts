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

/**
 * 교체 본문: `editable` 행 중 선택된 것만(고치지 않은 것은 서버 값 그대로). `editable: false` 행은 넣지 않는다 —
 * 서버가 그 부여를 그대로 두며, 넣으면 422다. `editable` 행인데 본문에 없는 권한은 제거된다.
 */
export function replacementOf(rows: readonly PermissionRow[], changes: Changes): RolePermissionIn[] {
  return rows.filter((r) => r.editable).flatMap((r) => scopesOf(r, changes).map((scope) => ({ permission: r.permission, scope: scope as RolePermissionIn['scope'] })));
}

// ---------------------------------------------------------------- 다른 행에 묶인 범위

/**
 * 이 행을 묶는 조회 권한들. 계약 병합 뒤 지울 자리: 지금 생성 타입은 문자열 하나이고 A3부터 배열이라 둘 다 받는다
 * (배열 타입이 들어오면 `row.scopeBoundBy ?? []`만 남긴다).
 */
export function boundByOf(row: PermissionRow): readonly string[] {
  const v = row.scopeBoundBy as string | readonly string[] | null | undefined;
  return !v ? [] : typeof v === 'string' ? [v] : v;
}

export interface Bound {
  mode: 'AT_MOST' | 'SAME';
  /** 상한이 되는 범위. null = 이 행은 줄 수 없다 */
  limit: string | null;
  /** 사유에 이름을 댈 권한: 부여가 없는 것, 있으면 가장 좁은 것 */
  by: readonly string[];
  /** 줄 수 없는 이유: `missing` = FULL 부여 없음, `differ` = SAME인데 서로 다른 범위 */
  blocked: 'missing' | 'differ' | null;
  allows: (scope: string) => boolean;
}

/**
 * `scopeBoundBy`·`scopeBoundMode` 해석. 묶는 행의 **지금 선택**(고치지 않았으면 서버의 FULL 부여)만 읽고 따라가지 않으므로
 * 서로 묶어도 돌지 않는다. `AT_MOST`는 묶는 권한들 중 가장 좁은 범위 이하, 하나라도 FULL 부여가 없으면 줄 수 없다.
 * `SAME`이 여럿이면 범위가 서로 같을 때만 그 범위(**가정** — A3 계약에서 확인). 모르는 mode, 표에 없는 권한,
 * 순서를 모르는 범위는 제한에 넣지 않는다.
 */
export function boundOf(row: PermissionRow, rows: readonly PermissionRow[], changes: Changes): Bound | null {
  const mode = row.scopeBoundMode;
  if (mode !== 'AT_MOST' && mode !== 'SAME') return null;
  const missing: string[] = [];
  const found: { permission: string; scope: string }[] = [];
  for (const id of boundByOf(row)) {
    const by = rows.find((r) => r.permission === id);
    if (!by) continue;
    // 잠긴 행에 남은 옛 편집값(최신 내용을 불러온 뒤)은 읽지 않는다
    const changed = by.editable ? changes[id] : undefined;
    const scopes = changed === undefined ? by.grants.filter((g) => g.accessLevel === 'FULL').map((g) => g.scope as string) : changed === '' ? [] : [changed];
    if (scopes.length === 0) missing.push(id);
    else if (scopes.every((s) => RANK[s] !== undefined)) found.push({ permission: id, scope: scopes.reduce((a, b) => (RANK[b]! > RANK[a]! ? b : a)) });
  }
  const none = (by: readonly string[], blocked: 'missing' | 'differ'): Bound => ({ mode, limit: null, by, blocked, allows: () => false });
  if (missing.length) return none(missing, 'missing');
  if (found.length === 0) return null;
  if (mode === 'SAME' && found.some((f) => f.scope !== found[0]!.scope))
    return none(
      found.map((f) => f.permission),
      'differ',
    );
  const limit = found.reduce((a, b) => (RANK[b.scope]! < RANK[a]! ? b.scope : a), found[0]!.scope);
  return {
    mode,
    limit,
    by: found.filter((f) => f.scope === limit).map((f) => f.permission),
    blocked: null,
    allows: (s) => RANK[s] === undefined || (mode === 'SAME' ? s === limit : RANK[s]! <= RANK[limit]!),
  };
}

// ---------------------------------------------------------------- 함께 빠지거나 좁아지는 권한

/** 묶는 권한을 빼거나 좁혀서 화면이 같이 바꾼 행 */
export interface Cascade {
  /** 원인이 된 묶는 권한 */
  by: readonly string[];
  /** 바꾸기 직전 범위 */
  from: string;
  /** 바꾼 범위. `''` = 뺐다 */
  to: string;
}

/**
 * 사용자가 `source` 행을 고쳐(`before` → `after`) 그 때문에 허용 밖이 된 선택을 **줄이기만** 한다(빼거나 좁힘).
 * 이미 맞지 않던 행(서버 값)은 건드리지 않고, 넓혀야 맞는 경우(`SAME`)도 손대지 않는다. 여러 단계로 이어지면 끝까지 따라간다.
 * 선택은 줄어들기만 하므로 서로 묶여 있어도 끝난다.
 */
export function cascadeOf(rows: readonly PermissionRow[], source: string, before: Changes, after: Changes): { changes: Changes; cascaded: Record<string, Cascade> } {
  const next: Record<string, string> = { ...after };
  const cascaded: Record<string, Cascade> = {};
  for (let again = true; again; ) {
    again = false;
    for (const row of rows) {
      if (!row.editable || row.permission === source) continue;
      const current = scopesOf(row, next);
      const bound = boundOf(row, rows, next);
      if (!bound || current.every(bound.allows)) continue;
      const was = boundOf(row, rows, before);
      if (was && !scopesOf(row, before).every(was.allows)) continue;
      const from = current[current.length - 1]!;
      let to: string;
      if (bound.limit === null) to = '';
      else if (RANK[from] !== undefined && RANK[bound.limit]! < RANK[from]!) to = row.allowedScopes.some((s) => s === bound.limit) ? bound.limit : '';
      else continue;
      if (sameAsServer(row, to)) delete next[row.permission];
      else next[row.permission] = to;
      cascaded[row.permission] = { by: bound.by, from: cascaded[row.permission]?.from ?? from, to };
      again = true;
    }
  }
  return { changes: next, cascaded };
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
