// ERP 매핑 점검(P6) 가짜 응답 계층 — vitest와 화면 점검(home-mapping-check)이 함께 쓴다. 계약: api-conventions §10.2. 가상 데이터, 실서버 대조 아님.
export const TRACE = '0123456789abcdef0123456789abcdef';

const at = '2026-12-20T01:00:00.000Z';
const editor = { id: 'u-op', name: '문재희' };

function item(targetType, n, name, status, erpId, erpUom = null) {
  const mapped = erpId !== null;
  return {
    targetType,
    id: `${targetType === 'CUSTOMER' ? 'c' : 'p'}-${n}`,
    number: `${targetType === 'CUSTOMER' ? 'AC' : 'P'}-${String(n).padStart(4, '0')}`,
    name,
    status,
    mappingStatus: mapped ? 'MAPPED' : 'UNMAPPED',
    erpId,
    erpUom,
    mappingUpdatedAt: mapped ? at : null,
    mappingUpdatedBy: mapped ? editor : null,
    version: mapped ? 1000 + n : 0,
  };
}

export function defaultMappings() {
  return [
    item('PRODUCT', 1, '유량 센서', 'ACTIVE', 'ERP-I-EA-0001', 'EA'),
    item('PRODUCT', 2, '제어반 케이블 세트 (긴 이름의 예비 부품 묶음)', 'ACTIVE', null),
    item('PRODUCT', 3, '단종 밸브', 'INACTIVE', null),
    item('CUSTOMER', 1, '한빛정밀', 'ACTIVE', 'ERP-C-0001'),
    item('CUSTOMER', 2, '서해중공업', 'ACTIVE', null),
    item('CUSTOMER', 3, '보관된 고객', 'ARCHIVED', null),
  ];
}

const problem = (status, code, extra = {}) => ({
  status,
  headers: {},
  body: JSON.stringify({ type: 'about:blank', title: code, status, detail: extra.detail ?? code, code, traceId: TRACE, ...extra }),
});
const fieldError = (field, code, message) => problem(422, 'VALIDATION_ERROR', { errors: [{ field, code, message }] });
const ok = (body, headers = {}) => ({ status: 200, headers, body: JSON.stringify(body) });

export function createMappingFake({ items = defaultMappings(), manage = true } = {}) {
  const log = [];
  /** 다음 요청 한 번에 돌려줄 응답(시험용) */
  const forced = [];
  const fake = {
    items,
    log,
    force(method, response) {
      forced.push({ method, response });
    },
    /** 다른 사용자가 먼저 고친 상황 */
    touch(id, patch = {}) {
      const m = items.find((x) => x.id === id);
      Object.assign(m, patch, { version: m.version + 1 });
    },
    handle({ method, url, headers = {}, body }) {
      const u = new URL(url, 'http://fake.invalid');
      const path = u.pathname.replace(/^\/api\/v1/, '');
      log.push({ method, path, query: Object.fromEntries(u.searchParams), headers, body: body ? JSON.parse(body) : undefined });
      const i = forced.findIndex((f) => f.method === method);
      if (i >= 0) return forced.splice(i, 1)[0].response;
      if (method === 'GET' && path === '/integration/mappings') return list(u.searchParams);
      const m = /^\/integration\/mappings\/(CUSTOMER|PRODUCT)\/([^/]+)$/.exec(path);
      if (method === 'PUT' && m) return put(m[1], m[2], headers, JSON.parse(body));
      return problem(404, 'NOT_FOUND');
    },
  };

  function list(sp) {
    const type = sp.get('targetType');
    if (type !== 'CUSTOMER' && type !== 'PRODUCT') return problem(400, 'INVALID_FILTER');
    const q = (sp.get('q') ?? '').toLowerCase();
    const sort = sp.get('sort') ?? 'number';
    const key = sort.replace(/^-/, '');
    const rows = items
      .filter((m) => m.targetType === type)
      .filter((m) => !q || [m.number, m.name, m.erpId ?? ''].some((x) => x.toLowerCase().includes(q)))
      .filter((m) => !sp.get('status') || m.status === sp.get('status'))
      .filter((m) => !sp.get('mappingStatus') || m.mappingStatus === sp.get('mappingStatus'))
      .sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? ''), 'ko') * (sort.startsWith('-') ? -1 : 1));
    const page = Number(sp.get('page') ?? 1);
    const pageSize = Number(sp.get('pageSize') ?? 50);
    return ok({ items: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: rows.length });
  }

  function put(type, id, headers, body) {
    const m = items.find((x) => x.targetType === type && x.id === id);
    if (!m) return problem(404, 'NOT_FOUND');
    const ifMatch = headers['if-match'];
    if (!ifMatch) return problem(428, 'PRECONDITION_REQUIRED');
    if (ifMatch !== `"${m.version}"`) return problem(412, 'VERSION_CONFLICT', { currentVersion: m.version });
    const erpId = String(body.erpId ?? '').trim();
    if (!erpId) return fieldError('erpId', 'REQUIRED', 'ERP ID를 입력해 주세요.');
    if (type === 'CUSTOMER' && body.erpUom !== undefined) return fieldError('erpUom', 'INVALID_VALUE', '고객 매핑에는 단위가 없습니다.');
    if (items.some((x) => x !== m && x.targetType === type && x.erpId === erpId)) {
      return fieldError('erpId', 'EXTERNAL_ID_ALREADY_LINKED', `이 ERP ID는 다른 ${type === 'CUSTOMER' ? '고객' : '품목'}에 이미 연결되어 있습니다.`);
    }
    const erpUom = type === 'PRODUCT' ? (body.erpUom ?? null) : null;
    // 계약: 등록은 1, 값(ERP ID·단위)이 바뀐 정정만 +1, 같은 값을 다시 보내면 그대로(매핑 없음은 0)
    if (m.erpId !== erpId || m.erpUom !== erpUom) Object.assign(m, { erpId, erpUom, mappingStatus: 'MAPPED', mappingUpdatedAt: at, mappingUpdatedBy: editor, version: m.version + 1 });
    return ok({ ...m, availableActions: manage ? [{ action: 'update-mapping', enabled: true, reasonCode: null }] : [] }, { ETag: `"${m.version}"` });
  }

  return fake;
}
