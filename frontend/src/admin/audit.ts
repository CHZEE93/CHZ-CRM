/**
 * 감사 기록 도메인 (V9-FE) — 계약: `GET /api/v1/audit-logs`(cursor: limit·cursor → nextCursor, 정렬 -occurredAt). 읽기 전용.
 *
 * 민감 정보(screen-spec §9.6: 민감 증빙 본문·연락처는 표시하지 않는다):
 *   서버가 조회에서 연락처(email·phone·mobile)·민감 키(password·token 등) 값을 `***`로 가려 준다(api §3.3).
 *   실서버 대조(V9-FE 결합)에서 증빙 참조(`acceptance_evidence_ref`)·입력 해시(`acceptance_input_hash`)는 가려지지 않고 오는 것을 확인했다 —
 *   화면은 키 이름이 민감 항목이면 값이 무엇이든 `***`로 내보낸다(`isSensitiveKey`).
 */
import type { ApiClient } from '../api/client';
import type { AuditLogItem, CursorPageAuditLogItem } from '../api/generated';
import { PERM, canAny, type CurrentUser } from '../auth/user';
import { ACTION_LABEL, ENTITY_LABEL, FIELD_LABEL, MAPPING_TARGET_LABEL, REQUEST_REF_LABEL, VALUE_LABEL } from './auditTerms';
import { zonedDayStartIso } from './format';
import { permissionLabel } from './permissionLabels';
import { scopeLabel } from './roles';

export type AuditEntry = AuditLogItem;

export const AUDIT_RESOURCE = 'audit-logs';
export const AUDIT_PAGE_SIZE = 50;
export const MASK = '***';

export interface AuditFilters {
  /** `YYYY-MM-DD`(기업 시간대 기준 날짜) */
  from: string;
  to: string;
  actor: string;
  entityType: string;
}

export const EMPTY_FILTERS: AuditFilters = { from: '', to: '', actor: '', entityType: '' };

export { ENTITY_LABEL };

export const ENTITY_FILTER_OPTIONS = [{ value: '', label: '전체' }, ...Object.entries(ENTITY_LABEL).map(([value, label]) => ({ value, label }))];

export function entityLabel(type: string): string {
  return ENTITY_LABEL[type] ?? type;
}

/** 조회 한 번 — 조건 → 쿼리 문자열. 목록 조회는 이 함수 하나(커서 방식이 바뀌어도 여기만) */
export function fetchAuditPage(api: ApiClient, f: AuditFilters, timezone: string | undefined, cursor: string | null, signal?: AbortSignal) {
  const from = f.from ? zonedDayStartIso(f.from, timezone) : null;
  // 끝 날짜는 포함 — 다음 날 0시 미만
  const to = f.to ? zonedDayStartIso(f.to, timezone, 1) : null;
  return api.get<CursorPageAuditLogItem>(`/${AUDIT_RESOURCE}`, {
    signal,
    query: {
      limit: AUDIT_PAGE_SIZE,
      sort: '-occurredAt',
      ...(cursor ? { cursor } : {}),
      ...(from ? { 'occurredAt[gte]': from } : {}),
      ...(to ? { 'occurredAt[lt]': to } : {}),
      ...(f.actor ? { actorUserId: f.actor } : {}),
      ...(f.entityType ? { entityType: f.entityType } : {}),
    },
  });
}

// ---------------------------------------------------------------- 변경 요약
// 실서버 모양(V9-FE 대조): changes = { 필드: [이전, 이후] }. 필드 이름은 대부분 snake_case(base_currency), 사용자(membership)만 camelCase(displayName).
// 값은 문자열·숫자·불리언·null, 역할은 코드 배열([['SALES_REP'], ['SALES_REP', 'SALES_MANAGER']]). 생성은 이전이 null, 삭제는 이후가 null.

/** 민감 키: 연락처·자격 증명·증빙·해시 */
const SENSITIVE_KEY = /(password|passwd|secret|token|credential|api_?key|hash|evidence|email|phone|mobile|tel|fax)/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

const norm = (k: string) => k.replace(/_/g, '').toLowerCase();

export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action;
}

/** 요청 참조의 표시 — 종류(와 매핑 대상 종류)를 화면 용어로. 모르는 모양은 원문. 복사는 원문을 쓴다 */
export function requestRefLabel(ref: string): string {
  const [kind, ...rest] = ref.split(':');
  const label = REQUEST_REF_LABEL[kind!];
  if (!label || rest.length === 0) return ref;
  const id = rest.pop()!;
  return [label, ...rest.map((t) => MAPPING_TARGET_LABEL[t] ?? t), id].join(' · ');
}

export interface SummaryOptions {
  /** 역할 코드 → 이름(서버 `/admin/roles`) */
  roleNames?: Readonly<Record<string, string>>;
  /** 보일 필드 수(나머지는 `외 n개`) */
  max?: number;
}

function show(v: unknown, roleNames?: Readonly<Record<string, string>>): string {
  if (v === null || v === undefined) return '없음';
  if (typeof v === 'string') {
    if (v === '') return '없음';
    if (v === MASK) return MASK;
    const t = roleNames?.[v] ?? VALUE_LABEL[v] ?? v;
    return t.length > 40 ? `${t.slice(0, 40)}…` : t;
  }
  if (typeof v === 'boolean') return v ? '예' : '아니오';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.length ? v.map((x) => show(x, roleNames)).join(', ') : '없음';
  return '(복합 값)';
}

/** 값이 참조 id인 필드(`*_id`, 값이 uuid인 `*_code` 포함): uuid를 풀어 쓰지 않고 지정·해제·변경으로 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isRefId(key: string, ...values: unknown[]): boolean {
  // ERP ID는 참조 id가 아니라 사람이 확인할 값이다
  if (key === 'external_id') return false;
  return /_id$/i.test(key) || values.some((v) => typeof v === 'string' && UUID.test(v));
}

/** 권한 값 `권한:범위:접근수준` → `'이름' 범위`. 범위 낱말은 권한 편집표와 같다. 모양이 다르면 원문 */
function grantLabel(v: unknown): string {
  const m = typeof v === 'string' ? /^([^:]+):([^:]+):([^:]+)$/.exec(v) : null;
  if (!m) return String(v);
  return `'${permissionLabel(m[1]!)}' ${scopeLabel(m[2]!)}${m[3] === 'SUMMARY' ? '(요약만)' : ''}`;
}

const GRANTS_SHOWN = 5;

/** 권한 변경은 [빠진 것, 더한 것]이다 — 이전 → 이후가 아니다 */
function grantChanges(removed: readonly unknown[], added: readonly unknown[]): string {
  const list = (items: readonly unknown[]) => items.slice(0, GRANTS_SHOWN).map(grantLabel).join(', ') + (items.length > GRANTS_SHOWN ? ` 외 ${items.length - GRANTS_SHOWN}개` : '');
  return [added.length ? `추가 ${list(added)}` : '', removed.length ? `제거 ${list(removed)}` : ''].filter(Boolean).join(' / ') || '없음';
}

/** `{ field: [이전, 이후] }` → `이름: 가 → 나`. 민감 키는 값을 `***`로. 최대 max개 + `외 n개` */
export function summarizeChanges(changes: Record<string, unknown> | null | undefined, opts: SummaryOptions = {}): { text: string; masked: number } {
  const max = opts.max ?? 3;
  const entries = Object.entries(changes ?? {});
  if (entries.length === 0) return { text: '—', masked: 0 };
  let masked = 0;
  const parts = entries.slice(0, max).map(([k, v]) => {
    const label = FIELD_LABEL[norm(k)] ?? k;
    if (isSensitiveKey(k)) {
      masked += 1;
      return `${label}: ${MASK}`;
    }
    if (Array.isArray(v) && v.length === 2) {
      const [before, after] = v as [unknown, unknown];
      if (k === 'permissions' && Array.isArray(before) && Array.isArray(after)) return `${label}: ${grantChanges(before, after)}`;
      if (isRefId(k, before, after)) return `${label}: ${before == null ? '지정' : after == null ? '해제' : '변경됨'}`;
      return `${label}: ${show(before, opts.roleNames)} → ${show(after, opts.roleNames)}`;
    }
    return `${label}: ${isRefId(k, v) ? '지정' : show(v, opts.roleNames)}`;
  });
  const rest = entries.length - parts.length;
  return { text: parts.join(', ') + (rest > 0 ? ` 외 ${rest}개` : ''), masked };
}

// ---------------------------------------------------------------- 대상 링크

/** 대상 상세 링크 — 해당 화면을 볼 권한이 있을 때만. 없거나 이동할 곳이 없으면 null */
export function entityLink(user: Pick<CurrentUser, 'permissions'>, type: string, id: string): string | null {
  const e = encodeURIComponent(id);
  switch (type) {
    case 'account':
      return canAny(user, [PERM.accountRead]) ? `/accounts/${e}` : null;
    case 'contact':
      return canAny(user, [PERM.contactRead]) ? `/contacts/${e}` : null;
    case 'lead':
      return canAny(user, [PERM.leadRead]) ? `/leads/${e}` : null;
    case 'opportunity':
      return canAny(user, [PERM.opportunityRead]) ? `/opportunities/${e}` : null;
    case 'product':
      return canAny(user, [PERM.catalogRead]) ? `/products/${e}` : null;
    case 'task':
      return canAny(user, [PERM.taskRead]) ? `/tasks?task=${e}` : null;
    default:
      return null;
  }
}
