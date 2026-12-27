/**
 * `/auth/me`·로그인 응답 → 화면용 세션 (FE-04, api-conventions §9). 생성 타입은 api/generated(MeOut).
 * 비밀번호는 로그인 요청 본문에만 있고 이 모듈 밖에 남기지 않는다(상태·로그·오류 보고에 넣지 않음).
 */
import { api, setCsrfToken, type ApiResponse } from '../api';
import { after, now, type Moment } from '../api/activity';
import { adoptMark, checkTab, judge, readMark, sameMark, writeMark } from '../api/tabSession';
import type { MeOut } from '../api/generated';
import type { CompanySettings, CurrentUser, PermissionGrant, Stage } from './user';
import type { Expiry } from './useExpiry';

export interface AuthSession {
  user: CurrentUser;
  companyId: string;
  settings: CompanySettings;
  stages: readonly Stage[];
  csrfToken: string;
  /** 첫 로그인·운영 재설정 뒤 비밀번호를 아직 바꾸지 않았다(서버가 강제 — api §9). true면 셸 대신 비밀번호 변경 화면 */
  mustChangePassword: boolean;
  /** 만료 시각(P7 §2). 오프라인 개발 세션에는 없다 */
  expiry?: Expiry;
  /** 오프라인 개발 세션(서버 없음, 가짜 사용자)만 true — 이때만 화면 사용자 전환이 허용된다 */
  offline?: true;
}

/** 아바타 글자: 한글 이름은 성을 뺀 뒤 두 글자, 그 밖은 앞 두 글자 */
export function initialsOf(displayName: string): string {
  const name = displayName.trim();
  if (!name) return '?';
  const chars = [...name];
  if (/^[가-힣]+$/.test(name)) return chars.length >= 3 ? chars.slice(1, 3).join('') : chars.slice(-2).join('');
  return chars.slice(0, 2).join('').toUpperCase();
}

/** 남은 초는 응답을 받은 시각부터 센다 — PC 시계의 절대 시각이나 서버 시각에 기대지 않는다 */
/** 남은 초는 **요청을 시작한 시각**부터 센다(P7 §2-2) — 응답이 늦어도 서버보다 늦게 가리지 않는다 */
function expiryOf(session: MeOut['session'] | undefined, startedAt: Moment): Expiry | undefined {
  if (!session) return undefined;
  return { idleAt: after(startedAt, session.idleRemainingSeconds * 1000), absoluteAt: after(startedAt, session.absoluteRemainingSeconds * 1000), idleTimeoutMs: session.idleTimeoutSeconds * 1000 };
}

export function sessionFromMe(me: MeOut, startedAt: Moment = now()): AuthSession {
  const grants: PermissionGrant[] = me.permissions.map((p) => ({ permission: p.permission, scope: p.scope, accessLevel: p.accessLevel }));
  // 메뉴·화면을 여는 권한은 FULL 행이 있는 것만(SUMMARY뿐이면 목록 화면 없음 — ui-sitemap §2.3)
  const full = [...new Set(grants.filter((g) => g.accessLevel === 'FULL').map((g) => g.permission))];
  return {
    companyId: me.company.id,
    user: {
      id: me.user.id,
      name: me.user.displayName,
      initials: initialsOf(me.user.displayName),
      email: me.user.email,
      companyName: me.company.name,
      roles: [...me.roles],
      roleRefs: me.roleRefs.map((r) => ({ code: r.code, name: r.name })),
      permissions: full,
      grants,
    },
    settings: {
      baseCurrency: me.companySettings.baseCurrency,
      currencyMinorUnit: me.companySettings.currencyMinorUnit,
      timezone: me.companySettings.timezone,
      locale: me.companySettings.locale,
    },
    stages: [...me.stages].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => ({ ...s })),
    csrfToken: me.csrfToken,
    mustChangePassword: me.mustChangePassword === true,
    expiry: expiryOf(me.session, startedAt),
  };
}

/** 세션을 받으면 CSRF 토큰을 API 클라이언트에 건다(상태 변경 요청의 `X-CSRF-Token`) */
function adopt(me: MeOut, startedAt: Moment): AuthSession {
  const s = sessionFromMe(me, startedAt);
  setCsrfToken(s.csrfToken);
  return s;
}

export async function fetchMe(signal?: AbortSignal, background?: boolean): Promise<AuthSession> {
  const startedAt = now();
  const res = await api.get<MeOut>('/auth/me', { signal, background });
  return adopt(res.data, startedAt);
}

export async function postLogin(email: string, password: string): Promise<AuthSession> {
  const startedAt = now();
  const res = await api.post<MeOut>('/auth/login', { email, password });
  return adopt(res.data, startedAt);
}

/**
 * 본인 비밀번호 변경(`POST /auth/password` → 204). If-Match·멱등 키 없음, CSRF 토큰만(api 클라이언트가 건다).
 * 비밀번호는 요청 본문에만 있고 이 모듈 밖에 남기지 않는다.
 */
export async function postChangePassword(currentPassword: string, newPassword: string): Promise<ApiResponse<null>> {
  return api.post<null>('/auth/password', { currentPassword, newPassword });
}

/** 시작할 때 표시가 계속 바뀌어 누구의 화면인지 정하지 못했다(P7 §1-5) */
export class UnsettledSession extends Error {}

/**
 * `/auth/me`와 탭 표시(P7 §1-5)를 함께 읽는다. 요청 전과 응답 뒤의 표시가 같을 때만 그 응답을 쓰고(다르면 버리고 다시, 최대 3번),
 * 서버가 말한 사용자가 이긴다 — 저장된 표시가 없거나 다른 사용자의 것이면 새로 쓴다.
 */
export async function readSession(signal?: AbortSignal, background?: boolean): Promise<AuthSession> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // 이미 다른 사용자가 된 탭은 /auth/me로도 새 사용자를 받아들이지 않는다 — 다시 연다(P7 §1)
    if (judge() === 'changed') {
      checkTab();
      throw new DOMException('다른 탭에서 사용자가 바뀌었습니다.', 'AbortError');
    }
    const before = readMark();
    const s = await fetchMe(signal, background);
    const after = readMark();
    if (!sameMark(before, after)) continue;
    if (after && after.userId === s.user.id && after.companyId === s.companyId) adoptMark(after);
    else if (after !== undefined) writeMark(s.user.id, s.companyId);
    return s;
  }
  throw new UnsettledSession();
}

/** 서버 세션 종료. 실패해도(만료·네트워크) 호출부가 화면 상태는 정리한다 */
export async function postLogout(): Promise<void> {
  try {
    await api.post('/auth/logout', undefined);
  } finally {
    setCsrfToken(null);
  }
}
