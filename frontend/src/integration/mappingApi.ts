/**
 * 마스터 단위 ERP 매핑 (P6, api-conventions §10.2) — 계약: backend/openapi/openapi.json `/api/v1/integration/mappings`.
 *
 *   GET /integration/mappings                              offset 목록(targetType 필수). 항목에는 availableActions가 없다
 *   PUT /integration/mappings/{targetType}/{targetId}      If-Match = 항목의 version(받은 값 그대로, 미매핑 0), Idempotency-Key(같은 제출의 재전송만 같은 키)
 */
import type { ApiClient, Submission } from '../api/client';
import type { MappingDetail, MappingItem, MappingUpdateIn } from '../api/generated';
import type { ListDefinition } from '../list/listDef';
import { baseListParams, type ListStateDef } from '../list/listState';

export type { MappingDetail, MappingItem };
export type TargetType = MappingItem['targetType'];
export type MappingFilter = 'target' | 'status' | 'mapping';

export const MASTER_MAPPING_RESOURCE = 'integration/mappings';
export const MASTER_MAPPING_PATH = '/admin/erp-mapping';

/** 대상마다 다른 말 — 마스터 상태의 두 번째 값(고객 보관 · 품목 비활성)과 열 이름 */
export const TARGETS: Record<TargetType, { noun: string; number: string; name: string; erpId: string; off: { value: 'ARCHIVED' | 'INACTIVE'; label: string } }> = {
  PRODUCT: { noun: '품목', number: '품목 코드', name: '명칭', erpId: '대상 Item', off: { value: 'INACTIVE', label: '비활성' } },
  CUSTOMER: { noun: '고객', number: '고객 번호', name: '고객명', erpId: '대상 고객 ID', off: { value: 'ARCHIVED', label: '보관' } },
};

export const TARGET_OPTIONS = [
  { value: 'PRODUCT', label: '품목' },
  { value: 'CUSTOMER', label: '고객' },
] as const;
export const MAPPING_OPTIONS = [
  { value: '', label: '전체' },
  { value: 'UNMAPPED', label: '미매핑' },
  { value: 'MAPPED', label: '정상' },
] as const;
export const statusOptions = (t: TargetType) => [
  { value: '', label: '전체' },
  { value: 'ACTIVE', label: '활성' },
  { value: TARGETS[t].off.value, label: TARGETS[t].off.label },
];

export const mappingListState: ListStateDef<MappingFilter> = {
  filters: {
    target: { values: TARGET_OPTIONS.map((o) => o.value), default: 'PRODUCT' },
    status: { values: ['', 'ACTIVE', 'INACTIVE', 'ARCHIVED'], default: '' },
    mapping: { values: MAPPING_OPTIONS.map((o) => o.value), default: '' },
  },
  sort: { default: 'number', keys: ['number', 'name', 'erpId', 'mappingUpdatedAt'] },
};

/** 지금 대상에 있는 상태 값만 쓴다(주소에 다른 대상의 값이 남아 있으면 `전체`) */
export const statusFor = (t: TargetType, value: string) => (statusOptions(t).some((o) => o.value === value) ? value : '');

export const mappingList: ListDefinition<MappingItem, MappingFilter> = {
  path: MASTER_MAPPING_PATH,
  resource: MASTER_MAPPING_RESOURCE,
  noun: '매핑 대상',
  state: mappingListState,
  toParams: (s) => {
    const target = s.filters.target as TargetType;
    const status = statusFor(target, s.filters.status);
    return {
      ...baseListParams(mappingListState, s),
      filters: { targetType: target, ...(status ? { status } : {}), ...(s.filters.mapping ? { mappingStatus: s.filters.mapping } : {}) },
    };
  },
  getId: (m) => m.id,
  getLabel: (m) => `${m.number} ${m.name}`,
  detailPath: () => MASTER_MAPPING_PATH, // 상세 화면은 없다 — 행에서 창을 연다
};

export function prepareMasterMapping(api: ApiClient, item: MappingItem, body: MappingUpdateIn): Submission<MappingDetail> {
  return api.preparePut<MappingDetail>(`/${MASTER_MAPPING_RESOURCE}/${item.targetType}/${encodeURIComponent(item.id)}`, item, body);
}
