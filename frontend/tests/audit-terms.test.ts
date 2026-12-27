/**
 * 감사 기록의 한글 표기 (QA2-P6-03, screen-spec §9.6). 서버 목록(backend의 행위·권한 선언)과 표를 대조해 빠진 코드를 잡는다.
 * 대조 두 건은 로컬 시험이다: ci.sh의 frontend 이미지에는 backend/src가 없어(openapi.json과 api-conventions.md만 담는다) 거기서는 건너뛴다(PM 결정 2026-12-27).
 * 권한 이름은 CI에서도 live 단계(tests/live-roles)가 실서버의 label과 대조한다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { actionLabel, summarizeChanges } from '../src/admin/audit';
import { permissionLabel } from '../src/admin/permissionLabels';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '../../backend/src/chz_crm');
const AUDIT_PY = resolve(backend, 'shared/audit.py');
const RBAC_PY = resolve(backend, 'modules/iam/domain/rbac.py');
const present = existsSync(AUDIT_PY) && existsSync(RBAC_PY);

describe('서버 목록 대조', () => {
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

  it('모르는 행위·권한·범위·키는 원문 그대로, 깨지지 않는다', () => {
    expect(actionLabel('future.thing')).toBe('future.thing');
    expect(text({ permissions: [[], ['future.thing:REGION:FULL', '모양이 다른 값']] })).toBe("권한: 추가 'future.thing' REGION, 모양이 다른 값");
    expect(text({ future_field: ['a', 'b'] })).toBe('future_field: a → b');
  });
});
