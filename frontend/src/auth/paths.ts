/** 첫 로그인 비밀번호 변경 화면 경로(셸 밖, 로그인 화면과 같은 틀) */
export const PASSWORD_CHANGE_PATH = '/password-change';

/** 로그인(또는 첫 비밀번호 변경) 직후의 이동임을 알리는 기록 상태 — 홈에 볼 것이 없으면 첫 메뉴로 보내는 데 쓴다 */
export const LANDING_STATE = { landing: true } as const;
export const isLanding = (state: unknown): boolean => !!(state as { landing?: unknown } | null)?.landing;
