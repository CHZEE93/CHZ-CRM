/**
 * 권한 키의 끝 낱말 (AuthProvider의 행위 동사 목록). 서버에 새 행위 낱말이 생기면 여기서 깨진다 — 사람이 그 권한이 조회에 영향을 주는지
 * 판단해 목록에 더하거나 read·manage로 이름을 짓게 한다.
 *
 * 서버 목록(backend/src)은 읽기만 한다. ci.sh의 frontend 이미지에는 backend/src가 없어 그곳에서는 **건너뛴다** —
 * 같은 확인을 실서버 응답으로 하는 것이 tests/live-roles.test.ts이고 ci.sh의 live 단계에서 돈다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { READ_END_WORDS, WRITE_ACTIONS, endWord } from '../src/auth/writeActions';

const RBAC = resolve(__dirname, '../../backend/src/chz_crm/modules/iam/domain/rbac.py');

describe.skipIf(!existsSync(RBAC))('서버 권한 키의 끝 낱말', () => {
  it('모두 화면의 행위 동사 목록이나 read·manage·approve에 든다', () => {
    const text = readFileSync(RBAC, 'utf8');
    // 표시명 사전의 키 = 서버 권한 전부
    const keys = [...text.matchAll(/^\s*"([a-z_]+(?:\.[a-z_]+)+)"\s*:/gm)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(30);
    expect(keys.filter((k) => !WRITE_ACTIONS.has(endWord(k)) && !READ_END_WORDS.has(endWord(k)))).toEqual([]);
  });
});
