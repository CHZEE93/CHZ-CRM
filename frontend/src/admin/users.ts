/**
 * 사용자·역할 도메인 (V9-FE) — 계약: backend/openapi/openapi.json `/api/v1/admin/users`·`/admin/roles`.
 *
 * - 목록은 page/pageSize/total(PM 확정). 조회는 목록 정의(`userList`) 한 곳 — 방식이 바뀌면 이 정의와 `useListQuery`만 본다.
 * - 변경은 모두 If-Match(단건 version). 상태는 PATCH로 바꾸지 않는다: 이름 수정(PATCH) · 역할 배정(PUT 전체 교체) · 비활성/재활성(행위 POST).
 * - 비밀번호는 `prepareCreateUser`의 본문에만 들어간다. 이 모듈은 어디에도 기록·로그하지 않는다.
 */
import type { ApiClient, ApiResponse, Submission as PostSubmission } from '../api/client';
import type { AdminRoleList, AdminRoleOut, AdminUserItem, AdminUserOut, OpenRecordsOwnedProblem, UserDeactivateIn } from '../api/generated';
import { isApiErrorOf } from '../api/problem';
import type { ListParams } from '../api/list';
import type { Submission } from '../forms/core';
import type { ListDefinition } from '../list/listDef';
import { baseListParams, type ListStateDef } from '../list/listState';

export type AdminUser = AdminUserItem;
export type AdminUserDetail = AdminUserOut;

export const USER_RESOURCE = 'admin/users';
export const USER_LIST_PATH = '/admin/users';
export const ROLES_RESOURCE = 'admin/roles';
/** 초기 비밀번호 최소 길이(api §3.3) */
export const MIN_PASSWORD_LENGTH = 12;

/** 관리자 목록·서랍의 읽기 전용 표시(서버 mustChangePassword — 생성·CLI 재설정 뒤 본인이 아직 안 바꿈) */
export const MUST_CHANGE_PASSWORD_LABEL = '비밀번호 변경 필요';

export const STATUS_LABEL: Record<AdminUser['status'], string> = { ACTIVE: '활성', INACTIVE: '비활성' };

// ---------------------------------------------------------------- 목록 정의

export type UserFilter = 'status' | 'role';

export const STATUS_OPTIONS = [
  { value: '', label: '전체' },
  { value: 'ACTIVE', label: '활성' },
  { value: 'INACTIVE', label: '비활성' },
] as const;

/** 꺼진 역할 표시(목록·서랍·필터·선택 창) */
export const INACTIVE_ROLE_LABEL = '비활성';

/** 역할 필터 선택지: 서버 역할(꺼진 역할도 — 그 역할을 아직 가진 사용자를 찾을 수 있게). URL의 값이 목록에 없으면 값 그대로 남긴다 */
export function roleFilterOptions(choices: readonly RoleChoice[] | undefined, current: string): { value: string; label: string }[] {
  const options = [{ value: '', label: '전체' }, ...(choices ?? []).map((r) => ({ value: r.code, label: r.isActive ? r.name : `${r.name} (${INACTIVE_ROLE_LABEL})` }))];
  if (current && !options.some((o) => o.value === current)) options.push({ value: current, label: current });
  return options;
}

export const userListState: ListStateDef<UserFilter> = {
  filters: {
    status: { values: STATUS_OPTIONS.map((o) => o.value), default: '' },
    // 역할 코드는 서버가 정한다(P6 — CUSTOM_n) → 목록을 못 박지 않는다
    role: { values: null, default: '' },
  },
  // 계약 정렬 키: displayName | email | createdAt
  sort: { default: 'displayName', keys: ['displayName', 'email', 'createdAt'] },
};

export const userList: ListDefinition<AdminUser, UserFilter> = {
  path: USER_LIST_PATH,
  resource: USER_RESOURCE,
  noun: '사용자',
  state: userListState,
  toParams: (s): ListParams => ({
    ...baseListParams(userListState, s),
    filters: { ...(s.filters.status ? { status: s.filters.status } : {}), ...(s.filters.role ? { role: s.filters.role } : {}) },
  }),
  getId: (u) => u.id,
  getLabel: (u) => u.displayName,
  // 서랍은 목록 조건 옆의 ?user=<id>(Task 목록과 같은 방식)
  detailPath: (id) => `${USER_LIST_PATH}?user=${encodeURIComponent(id)}`,
};

// ---------------------------------------------------------------- 호출

export type RoleChoice = Pick<AdminRoleOut, 'code' | 'name' | 'isActive'>;

/** 꺼진 역할까지 한 번에 받는다 — 이름 표시는 전부, 선택은 `isActive`만(켜짐 여부는 서버 값으로만 판단) */
export async function listRoles(api: ApiClient, signal?: AbortSignal): Promise<RoleChoice[]> {
  const res = await api.get<AdminRoleList>(`/${ROLES_RESOURCE}`, { query: { includeInactive: true }, signal });
  return res.data.items;
}

const userPath = (id: string) => `/${USER_RESOURCE}/${encodeURIComponent(id)}`;

export interface UserCreateBody {
  email: string;
  displayName: string;
  password: string;
  roles: string[];
}

export function prepareCreateUser(api: ApiClient, body: UserCreateBody): PostSubmission<AdminUserDetail> {
  return api.prepareCreate<AdminUserDetail>(`/${USER_RESOURCE}`, body);
}

/** PATCH·PUT는 멱등 키가 없는 요청 — 같은 키 재전송 없음(`canResend` false). 이미 반영됐으면 서버가 412로 알려 준다 */
function once<T>(send: () => Promise<ApiResponse<T>>): Submission<T> {
  return { send, resend: send, canResend: false };
}

export function prepareRenameUser(api: ApiClient, target: Pick<AdminUser, 'id' | 'version'>, displayName: string): Submission<AdminUserDetail> {
  return once(() => api.patch<AdminUserDetail>(userPath(target.id), target, { displayName }));
}

/** 역할 전체 교체. 성공하면 대상 사용자의 세션이 모두 폐기된다 */
export function prepareAssignRoles(api: ApiClient, target: Pick<AdminUser, 'id' | 'version'>, roles: string[]): Submission<AdminUserDetail> {
  return once(() => api.put<AdminUserDetail>(`${userPath(target.id)}/roles`, target, { roles }));
}

/** 로그인 잠금 해제(P7 §3) — 본문·If-Match 없음, 204. 잠겨 있지 않아도 204 */
export function unlockLogin(api: ApiClient, userId: string): Promise<unknown> {
  return api.post(`${userPath(userId)}/actions/unlock-login`, undefined);
}

export function prepareSetUserActive(api: ApiClient, target: Pick<AdminUser, 'id' | 'version'>, active: boolean): PostSubmission<AdminUserDetail> {
  return api.prepareAction<AdminUserDetail>(`${userPath(target.id)}/actions/${active ? 'reactivate' : 'deactivate'}`, target);
}

/** 역할 이름은 서버의 `name`. 아직 못 받았으면 `…`(조회 실패는 호출부가 빈 목록을 넘겨 코드가 보인다) */
export function roleName(code: string, choices: readonly RoleChoice[] | undefined): string {
  if (!choices) return '…';
  return choices.find((c) => c.code === code)?.name ?? code;
}

// ---------------------------------------------------------------- 비활성화 때 소유 레코드 이관 (P4-B-FE)

/** 종류별 열린 레코드 건수 표시 순서·이름 */
export const OPEN_RECORD_KINDS = [
  { key: 'leads', label: 'Lead' },
  { key: 'accounts', label: '고객사' },
  { key: 'contacts', label: '담당자' },
  { key: 'opportunities', label: '영업기회' },
  { key: 'quotations', label: '견적' },
  { key: 'tasks', label: 'Task' },
] as const;
export type OpenRecordKey = (typeof OPEN_RECORD_KINDS)[number]['key'];

/** 409 `OPEN_RECORDS_OWNED` 본문 요지. `transferLimit`가 있으면 이 화면에서 진행할 수 없다 */
export interface OwnedRecords {
  counts: Record<OpenRecordKey, number>;
  transferLimit: number | null;
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** 오류가 `OPEN_RECORDS_OWNED`이면 본문의 건수·상한을, 아니면 null */
export function ownedRecordsOf(e: unknown): OwnedRecords | null {
  if (!isApiErrorOf(e, 'conflict') || e.problem.code !== 'OPEN_RECORDS_OWNED') return null;
  const raw = (e.problem.body ?? {}) as Partial<OpenRecordsOwnedProblem>;
  const o: Partial<Record<string, unknown>> = raw.openRecords ?? {};
  const counts = Object.fromEntries(OPEN_RECORD_KINDS.map((k) => [k.key, count(o[k.key])])) as Record<OpenRecordKey, number>;
  return { counts, transferLimit: typeof raw.transferLimit === 'number' ? raw.transferLimit : null };
}

/** 이관하고 비활성화: 같은 If-Match(거부는 version을 올리지 않는다) + 새 멱등 키 */
export function prepareDeactivateWithTransfer(api: ApiClient, target: Pick<AdminUser, 'id' | 'version'>, transferToUserId: string): PostSubmission<AdminUserDetail> {
  return api.prepareAction<AdminUserDetail>(`${userPath(target.id)}/actions/deactivate`, target, { transferToUserId } satisfies UserDeactivateIn);
}
