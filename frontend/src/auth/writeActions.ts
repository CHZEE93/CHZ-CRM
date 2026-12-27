/**
 * 설계 규칙: 조회 범위나 보이는 값을 좌우하는 권한은 키의 끝 낱말이 `read` 또는 `manage`다. 아래 행위 동사로 끝나는 권한은 GET이나
 * 가림 판단에 쓰지 않는다. 이 목록은 권한 이름이 아니라 그 행위 동사 규칙의 사본이며, "화면 로직에 권한 이름을 적지 않는다" 원칙의
 * 문서화된 예외다(Architect 결정). 목록에 없는 낱말(`read`·`manage`·`approve`·새 권한)은 조회에 영향이 있는 것으로 보고 비운다.
 * 서버에 새 행위 낱말이 생기면 `tests/write-actions.test.ts`와 live-roles가 깨진다.
 */
export const WRITE_ACTIONS = new Set(['create', 'update', 'transfer', 'archive', 'reactivate', 'deactivate', 'convert', 'reopen', 'transition', 'change_stage', 'lose', 'accept', 'send', 'submit', 'withdraw', 'retry', 'complete', 'cancel', 'change_due', 'reassign']);

/** 조회에 영향을 주는 것으로 알고 있는 끝 낱말 — 시험이 쓴다 */
export const READ_END_WORDS: ReadonlySet<string> = new Set(['read', 'manage', 'approve']);

/** 권한 키(`quotation.evidence.read`, 범위가 붙으면 `lead.read:OWN`)의 끝 낱말 */
export const endWord = (key: string) => key.split(':')[0]!.split('.').at(-1)!;
