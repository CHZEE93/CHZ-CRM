/**
 * 감사 기록의 한글 표기 (QA2-P6-03, screen-spec §9.6). 서버 목록(backend의 행위·권한 선언)과 표를 대조해 빠진 코드를 잡는다.
 * 대조 두 건은 로컬 시험이다: ci.sh의 frontend 이미지에는 backend/src가 없어(openapi.json과 api-conventions.md만 담는다) 거기서는 건너뛴다(PM 결정 2026-12-27).
 * 권한 이름은 CI에서도 live 단계(tests/live-roles)가 실서버의 label과 대조한다.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { actionLabel, entityLabel, requestRefLabel, summarizeChanges } from '../src/admin/audit';
import { FIELD_LABEL, REQUEST_REF_LABEL } from '../src/admin/auditTerms';
import { permissionLabel } from '../src/admin/permissionLabels';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '../../backend/src/chz_crm');
const AUDIT_PY = resolve(backend, 'shared/audit.py');
const RBAC_PY = resolve(backend, 'modules/iam/domain/rbac.py');
const present = existsSync(AUDIT_PY) && existsSync(RBAC_PY);

/** backend의 파이썬 원문 전부 */
const sources = () => (readdirSync(backend, { recursive: true }) as string[]).filter((p) => p.endsWith('.py')).map((p) => readFileSync(resolve(backend, p), 'utf8'));

/** 감사의 changes에 실릴 수 있는 키 — 감사 대상 테이블의 컬럼(mixin 포함)과 코드가 직접 적는 키 */
function serverChangeKeys(): string[] {
  const audit = readFileSync(AUDIT_PY, 'utf8');
  const entities = new Set([...audit.matchAll(/AuditAction\(\s*"[a-z_.]+",\s*"([a-z_]+)"/g)].map((m) => m[1]!));
  const all = sources();
  const classes = new Map<string, { bases: string[]; body: string }>();
  for (const src of all) for (const m of src.matchAll(/^class (\w+)(?:\(([^)]*)\))?:(.*\n(?:(?:[ \t].*)?\n)*)/gm)) classes.set(m[1]!, { bases: (m[2] ?? '').split(',').map((b) => b.trim()), body: m[3]! });
  const columns = (name: string): string[] => {
    const c = classes.get(name);
    if (!c) return [];
    return [...[...c.body.matchAll(/^ {4}([a-z]\w*): Mapped\[(?![^=\n]*=\s*relationship)/gm)].map((m) => m[1]!), ...c.bases.flatMap(columns)];
  };
  const keys: string[] = [];
  const tables = new Set<string>();
  for (const [name, c] of classes) {
    const table = /__tablename__ = (?:"(\w+)"|([A-Z_]+))/.exec(c.body);
    const value = table?.[1] ?? (table?.[2] ? new RegExp(`^${table[2]}\\s*=\\s*"(\\w+)"`, 'm').exec(all.join('\n'))?.[1] : undefined);
    if (!value || !entities.has(value)) continue;
    tables.add(value);
    // 감사에서 빼기로 선언한 컬럼
    const excluded = new Set([...(/__audit_exclude__ = .*/.exec(c.body)?.[0] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1]!));
    keys.push(...columns(name).filter((k) => !excluded.has(k)));
  }
  expect([...entities].filter((e) => !tables.has(e))).toEqual([]);
  for (const src of all.filter((t) => t.includes('record_audit('))) {
    // 직접 적는 changes={…}·snapshot = {…} 안의 키만
    for (const m of src.matchAll(/(?:changes=|snapshot = )\{/g)) {
      let depth = 1;
      let end = m.index + m[0].length;
      for (; depth > 0 && end < src.length; end += 1) depth += src[end] === '{' ? 1 : src[end] === '}' ? -1 : 0;
      keys.push(...[...src.slice(m.index, end).matchAll(/"([A-Za-z_]+)":/g)].map((k) => k[1]!));
    }
    keys.push(...[...src.matchAll(/diff\["(\w+)"\]/g)].map((m) => m[1]!));
    for (const z of src.matchAll(/zip\(\s*\(([^)]*)\)/g)) keys.push(...[...z[1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!));
  }
  // 감사에 싣지 않는 공통 컬럼(shared/audit.py BOOKKEEPING_FIELDS)과 비밀 값
  const skipped = new Set(['id', 'company_id', 'created_at', 'updated_at', 'created_by', 'updated_by', 'version']);
  return [...new Set(keys)].filter((k) => !skipped.has(k) && !/password|token|secret|api_key|credential/i.test(k));
}

describe('서버 목록 대조', () => {
  it.skipIf(!present)('감사에 실리는 항목 키마다 화면 이름이 있다', () => {
    const keys = serverChangeKeys();
    expect(keys.length).toBeGreaterThan(100);
    for (const known of ['quote_number', 'latest_status', 'displayName', 'external_uom', 'stageOrder', 'base_currency', 'permissions']) expect(keys).toContain(known);
    expect(keys.filter((k) => !FIELD_LABEL[k.replace(/_/g, '').toLowerCase()])).toEqual([]);
  });

  it.skipIf(!present)('요청 참조의 종류마다 화면 이름이 있다', () => {
    const kinds = [...new Set(sources().flatMap((t) => [...t.matchAll(/request_ref=f?"(\w+):/g)].map((m) => m[1]!)))];
    expect(kinds.length).toBeGreaterThan(1);
    expect(kinds.filter((k) => !REQUEST_REF_LABEL[k])).toEqual([]);
  });

  it.skipIf(!present)('매핑 대상 종류마다 화면 이름이 있다', () => {
    const literal = /MappingTargetType = Literal\[([^\]]*)\]/.exec(readFileSync(resolve(backend, 'modules/integration/application/dto.py'), 'utf8'))![1]!;
    const kinds = [...literal.matchAll(/"(\w+)"/g)].map((m) => m[1]!);
    expect(kinds).toContain('CUSTOMER');
    expect(kinds.filter((k) => requestRefLabel(`integration_mapping:${k}:1`).includes(k))).toEqual([]);
  });

  it.skipIf(!present)('감사 대상 종류마다 화면 이름이 있다', () => {
    const types = [...new Set([...readFileSync(AUDIT_PY, 'utf8').matchAll(/AuditAction\(\s*"[a-z_.]+",\s*"([a-z_]+)"/g)].map((m) => m[1]!))];
    expect(types.filter((t) => entityLabel(t) === t && t !== 'Lead')).toEqual([]);
  });

  it.skipIf(!present)('감사 행위 코드마다 한글 이름이 있다', () => {
    const codes = [...readFileSync(AUDIT_PY, 'utf8').matchAll(/AuditAction\(\s*"([a-z_.]+)"/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(50);
    expect(codes.filter((c) => actionLabel(c) === c)).toEqual([]);
  });

  it.skipIf(!present)('권한 이름이 서버의 PERMISSION_LABELS와 같다', () => {
    const src = readFileSync(RBAC_PY, 'utf8');
    const block = /PERMISSION_LABELS[^{]*\{([\s\S]*?)\n\}/.exec(src)![1]!;
    const server = [...block.matchAll(/"([a-z_.]+)":\s*"([^"]+)"/g)].map((m) => [m[1]!, m[2]!]);
    expect(server.length).toBeGreaterThan(50);
    expect(server.map(([code]) => [code, permissionLabel(code!)])).toEqual(server);
  });
});

const text = (changes: Record<string, unknown>) => summarizeChanges(changes, { max: 10 }).text;

describe('변경 요약의 표기', () => {
  it('행위 이름', () => {
    expect(actionLabel('role.rename')).toBe('역할 이름 변경');
    expect(actionLabel('pipeline.reorder_stages')).toBe('진행 단계 순서 변경');
  });

  it('매핑의 ERP ID·단위는 값을 보인다', () => {
    expect(text({ external_id: [null, 'ERP-ITM-100'], external_uom: ['EA', 'BOX'] })).toBe('ERP ID: 없음 → ERP-ITM-100, ERP 단위: EA → BOX');
  });

  it('권한 변경은 빠진 것과 더한 것을 이름·범위로 보인다', () => {
    expect(text({ permissions: [['lead.read:OWN:FULL'], ['lead.read:COMPANY:FULL', 'account.read:COMPANY:SUMMARY']] })).toBe(
      "권한: 추가 'Lead 조회' 기업 전체, '고객 조회·검색' 기업 전체(요약만) / 제거 'Lead 조회' 본인",
    );
    expect(text({ permissions: [[], ['quotation.send:OWN:FULL']] })).toBe("권한: 추가 '견적 발송 기록' 본인");
    const many = ['lead.read', 'lead.create', 'lead.update', 'lead.reopen', 'lead.convert', 'lead.transfer', 'task.read'].map((p) => `${p}:OWN:FULL`);
    expect(text({ permissions: [[], many] })).toMatch(/ 외 2개$/);
  });

  it('바뀐 항목의 키는 화면 용어', () => {
    expect(text({ isActive: [true, false] })).toBe('사용 여부: 예 → 아니오');
    expect(text({ stageOrder: [['A', 'B'], ['B', 'A']] })).toBe('단계 순서: A, B → B, A');
    expect(text({ expected_close_date: ['2026-12-01', '2026-12-31'] })).toBe('예상 수주일: 2026-12-01 → 2026-12-31');
    expect(text({ disqualify_note: [null, '가상'] })).toBe('부적격 메모: 없음 → 가상');
  });

  it('견적 번호·최신 상태의 키도 화면 용어', () => {
    const out = text({ quote_number: [null, 'Q-2026-000088'], latest_status: [null, '값'], latest_revision_no: [null, 1] });
    expect(out).not.toMatch(/[a-z]+_[a-z]+/);
  });

  it('요청 참조는 종류를 화면 용어로, 모르는 모양은 원문', () => {
    expect(requestRefLabel('integration_mapping:PRODUCT:01a2')).toBe('ERP 매핑 · 상품 · 01a2');
    expect(requestRefLabel('integration_mapping:CUSTOMER:01a2')).toBe('ERP 매핑 · 고객사 · 01a2');
    expect(requestRefLabel('integration_request:01a2')).toBe('ERP 연동 요청 · 01a2');
    expect(requestRefLabel('4f2c9a')).toBe('4f2c9a');
    expect(requestRefLabel('future_kind:1')).toBe('future_kind:1');
  });

  it('모르는 행위·권한·범위·키는 원문 그대로, 깨지지 않는다', () => {
    expect(actionLabel('future.thing')).toBe('future.thing');
    expect(text({ permissions: [[], ['future.thing:REGION:FULL', '모양이 다른 값']] })).toBe("권한: 추가 'future.thing' REGION, 모양이 다른 값");
    expect(text({ future_field: ['a', 'b'] })).toBe('future_field: a → b');
  });
});
