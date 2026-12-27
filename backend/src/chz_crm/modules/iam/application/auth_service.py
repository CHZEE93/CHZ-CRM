"""로그인·세션·로그아웃·현재 사용자 (ADR-012, api-conventions §9, rules §1·§5).

트랜잭션 구성
- **로그인** (`login`):
  1. 주 풀, 기업 컨텍스트 없음: `app_user`(이메일) → 기본 `company_membership` (RLS 제외 테이블).
  2. 주 풀, **그 기업 컨텍스트 설정 뒤** `company` 조회(RLS) — 컨텍스트 전에 `company`를 읽지 않는다(rules §1).
  3. 비밀번호 검증(트랜잭션 밖, Argon2id). 없는 계정도 더미 해시를 검증한다.
  4. **보조 풀 독립 트랜잭션**(rules §5 방식 B, T-2): `login_throttle` 행(키 = 정규화 이메일 HMAC, 없는 계정도
     같음) `FOR UPDATE` → 잠금 판정·실패 횟수·잠금·해제·성공 시 행 삭제·끝난 잠금 행 정리(최대 100건)
     + 보안 이벤트 기록(`SECURITY_EVENT_RECORDER`, 기록기마다 SAVEPOINT — 기록 실패는 오류 로그만
     남기고 계속). 실패 횟수·잠금 상태 갱신이 실패하면 요청이 실패한다. 요청이 뒤에서 실패해도 남는다.
  5. 주 풀, 기업 컨텍스트: membership 재확인 → `user_session` 생성.
- **요청 인증** (`authenticate`): 주 풀 짧은 트랜잭션. 토큰 해시로 세션 조회 → 무효·만료 판정 → 사용자·
  membership 활성 재확인(비활성이면 그 자리에서 세션 무효화) → 마지막 활동·유휴 만료 갱신. 업무 트랜잭션 전.
- **로그아웃**: 주 풀에서 세션 무효화 → 보조 풀에서 보안 이벤트.
- 실패 응답: 없는 계정·틀린 비밀번호·비활성 사용자·비활성 membership·시스템 사용자는 **모두 같은 401**.
  잠금 중(맞는 비밀번호 포함, 없는 계정도 같음)은 429 `ACCOUNT_LOCKED` + `Retry-After`(api §6.1 "로그인 시도 제한").
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from chz_crm.modules.iam import public as contracts
from chz_crm.modules.iam.application import ports, tokens
from chz_crm.modules.iam.domain.auth import (
    CLEARED,
    LockoutPolicy,
    LockoutState,
    SessionPolicy,
    SessionState,
    after_failure,
    is_stale,
    mask_email,
    normalize_email,
    session_state,
    unlocked,
)
from chz_crm.modules.iam.infrastructure import identity_repository as repo
from chz_crm.modules.iam.infrastructure import passwords
from chz_crm.modules.iam.infrastructure.models import (
    ACTIVE,
    INACTIVE,
    AppUser,
    CompanyMembership,
    LoginThrottle,
    UserSession,
)
from chz_crm.modules.iam.public import (
    PasswordResetRefused,
    PasswordResetResult,
    Principal,
    RevokeReason,
)
from chz_crm.shared.config import Settings
from chz_crm.shared.db import Database
from chz_crm.shared.hooks import HookRegistry
from chz_crm.shared.tenancy import TenantContext

Reason = contracts.SecurityEventReason
EventType = contracts.SecurityEventType


class LoginThrottleKeyMissing(RuntimeError):
    """로그인 실패 제한 키(`CRM_LOGIN_THROTTLE_KEY`)가 없거나 짧다. API를 시작하지 않는다."""


MIN_THROTTLE_KEY_LENGTH = 32


@dataclass(frozen=True)
class AuthPolicy:
    session: SessionPolicy
    lockout: LockoutPolicy
    #: 정규화 이메일 HMAC 비밀 키 (repr에 나오지 않게)
    throttle_secret: str = field(repr=False, default="")
    #: 잠기지 않은 부분 실패 행을 지우는 기준(마지막 실패 후)과 한 번에 지우는 최대 건수
    throttle_stale_after: timedelta = timedelta(hours=24)
    throttle_purge_batch: int = 100


@dataclass(frozen=True)
class IssuedSession:
    token: str
    csrf_token: str
    principal: Principal
    absolute_expires_at: datetime


class LoginFailed(Exception):
    """401: 자격 증명이 맞지 않거나 로그인할 수 없는 계정. 사유는 응답에 내보내지 않는다."""

    def __init__(self, reason: Reason) -> None:
        super().__init__(reason.value)
        self.reason = reason


class AccountLocked(Exception):
    """429: 연속 실패로 잠긴 계정."""

    def __init__(self, retry_after_seconds: int) -> None:
        super().__init__(f"locked for {retry_after_seconds}s")
        self.retry_after_seconds = retry_after_seconds


class SessionRejected(Exception):
    """401: 세션 없음·무효(`UNAUTHENTICATED`) 또는 만료(`SESSION_EXPIRED`)."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


UNAUTHENTICATED = "UNAUTHENTICATED"
SESSION_EXPIRED = "SESSION_EXPIRED"


# ---------------------------------------------------------------- 로그인


@dataclass(frozen=True)
class _Candidate:
    user_id: UUID
    password_hash: str | None
    company_id: UUID | None
    #: 로그인 가능 여부 판정(비밀번호와 무관). None이면 가능
    ineligible: Reason | None


def _load_candidate(database: Database, now: datetime, email: str) -> _Candidate | None:
    def read(session: Session) -> _Candidate | None:
        user = repo.find_user_by_email(session, email)
        if user is None:
            return None
        membership = repo.find_default_membership(session, user.id)
        ineligible: Reason | None = None
        if user.is_system:
            ineligible = Reason.SYSTEM_USER
        elif user.status != ACTIVE:
            ineligible = Reason.USER_INACTIVE
        elif membership is None or membership.status != ACTIVE:
            ineligible = Reason.NO_ACTIVE_MEMBERSHIP
        return _Candidate(
            user_id=user.id,
            password_hash=user.password_hash,
            company_id=membership.company_id if membership is not None else None,
            ineligible=ineligible,
        )

    candidate: _Candidate | None = database.unit_of_work(now=now, tenant=None).run(read)
    if candidate is None or candidate.ineligible is not None or candidate.company_id is None:
        return candidate

    # 기업이 정해진 뒤에만 기업 컨텍스트를 설정하고 company(RLS)를 읽는다 (rules §1 로그인 순서)
    tenant = TenantContext(company_id=candidate.company_id, user_id=candidate.user_id)

    def company_active(session: Session) -> bool:
        company = repo.get_company(session, candidate.company_id)  # type: ignore[arg-type]
        return company is not None and company.status == ACTIVE

    if not database.unit_of_work(now=now, tenant=tenant).run(company_active):
        return _Candidate(
            user_id=candidate.user_id,
            password_hash=candidate.password_hash,
            company_id=candidate.company_id,
            ineligible=Reason.COMPANY_INACTIVE,
        )
    return candidate


@dataclass(frozen=True)
class _Verdict:
    ok: bool
    reason: Reason | None = None
    retry_after: int | None = None


def _record(hooks: HookRegistry, session: Session, event: contracts.SecurityEvent) -> None:
    ports.record_security_event(hooks, session, event)  # 실패는 SAVEPOINT로 격리·로그 (요청은 계속)


def _apply_attempt(
    session: Session,
    hooks: HookRegistry,
    policy: AuthPolicy,
    *,
    now: datetime,
    email: str,
    key: str,
    client_ip: str | None,
    candidate: _Candidate | None,
    password_ok: bool,
) -> _Verdict:
    """보조 풀 독립 트랜잭션 안: 잠금 판정·실패 횟수(`login_throttle`)·이벤트. 결과와 무관하게 커밋된다.

    실패 횟수·잠금은 **정규화 이메일 키** 기준이다 — 없는 계정도 같은 규칙으로 세고 잠긴다(계정 존재 노출 방지).
    로그인할 수 없는 계정(비활성·시스템 등)은 비밀번호가 맞아도 실패로 센다(어느 경우든 같은 응답).
    """

    def event(event_type: EventType, reason: Reason | None = None, **kw: object) -> None:
        _record(
            hooks,
            session,
            contracts.SecurityEvent(
                event_type=event_type,
                occurred_at=now,
                user_id=candidate.user_id if candidate is not None else None,
                email_hmac=key,
                email_masked=mask_email(email),
                client_ip=client_ip,
                reason=reason,
                **kw,  # type: ignore[arg-type]
            ),
        )

    throttle = repo.lock_throttle(session, key, now)
    state = LockoutState(failed_count=throttle.failed_count, locked_until=throttle.locked_until)
    if state.is_locked(now):
        event(EventType.LOGIN_FAILED, Reason.ACCOUNT_LOCKED)
        assert state.locked_until is not None  # noqa: S101 - is_locked가 보장
        wait = math.ceil((state.locked_until - now).total_seconds())
        _purge(session, policy, now, key)
        return _Verdict(ok=False, reason=Reason.ACCOUNT_LOCKED, retry_after=max(1, wait))
    state, expired = _settle(throttle, policy, now)
    if expired:
        # 잠금 이벤트와 같은 이메일 키 + 계정이 있으면 로그인 성공 이벤트와 같은 기본 기업(기업별 조회에서 보이게)
        event(
            EventType.ACCOUNT_UNLOCKED,
            Reason.LOCK_EXPIRED,
            company_id=candidate.company_id if candidate is not None else None,
        )

    reason: Reason | None = None
    user: AppUser | None = None
    if candidate is None:
        reason = Reason.UNKNOWN_ACCOUNT
    elif not password_ok:
        reason = Reason.WRONG_PASSWORD
    else:
        # 비밀번호는 맞다. 사용자 상태는 잠근 행으로 다시 본다(1단계 뒤 바뀌었을 수 있음).
        user = repo.get_user(session, candidate.user_id, for_update=True)
        reason = candidate.ineligible
        if reason is None and (user is None or user.status != ACTIVE):
            reason = Reason.USER_INACTIVE

    if reason is not None:
        nxt = after_failure(state, policy.lockout, now)
        throttle.failed_count = nxt.failed_count
        throttle.locked_until = nxt.locked_until
        throttle.updated_at = now
        event(EventType.LOGIN_FAILED, reason)
        if nxt.locked_until is not None:
            event(EventType.ACCOUNT_LOCKED, Reason.TOO_MANY_FAILURES)
        _purge(session, policy, now, key)
        return _Verdict(ok=False, reason=reason)

    assert candidate is not None and user is not None  # noqa: S101 - 위 분기가 보장
    session.delete(throttle)  # 성공: 그 이메일 키의 횟수 초기화 = 행 삭제
    user.last_login_at = now
    user.updated_at = now
    event(EventType.LOGIN_SUCCEEDED, company_id=candidate.company_id)
    _purge(session, policy, now, key)
    return _Verdict(ok=True)


def _settle(
    throttle: LoginThrottle, policy: AuthPolicy, now: datetime
) -> tuple[LockoutState, bool]:
    """잠기지 않은 키 행의 지금 셀 상태(P7 §3-3·4). 끝난 잠금은 `locked_until`만 비우고 횟수는 둔다(해제 이벤트 대상이면
    두 번째 값 True — 행을 비운 뒤라 같은 잠금의 해제 이벤트는 한 번만 남는다). 마지막 실패(`updated_at`) 뒤
    `throttle_stale_after`(24시간)가 지났으면 0에서 다시 센다. `updated_at`은 실패 시각만 뜻하므로 건드리지 않는다."""
    state = LockoutState(failed_count=throttle.failed_count, locked_until=throttle.locked_until)
    expired = state.lock_expired(now)
    if expired:
        state = unlocked(state)
        throttle.locked_until = None
    if state.failed_count and is_stale(throttle.updated_at, now, policy.throttle_stale_after):
        state = CLEARED
        throttle.failed_count = 0
    return state, expired


def _purge(session: Session, policy: AuthPolicy, now: datetime, keep: str) -> None:
    repo.purge_expired_locks(
        session,
        now=now,
        keep=keep,
        stale_after=policy.throttle_stale_after,
        batch=policy.throttle_purge_batch,
    )


def login(
    database: Database,
    hooks: HookRegistry,
    policy: AuthPolicy,
    *,
    email: str,
    password: str,
    client_ip: str | None,
    now: datetime,
) -> IssuedSession:
    """성공하면 새 세션. 실패는 `LoginFailed`(401) 또는 `AccountLocked`(429)."""
    login_id = normalize_email(email)
    candidate = _load_candidate(database, now, login_id)
    # 없는 계정도 같은 파라미터의 더미 해시로 Argon2 검증을 한 번 한다(응답 시간 차이 방지)
    password_ok = passwords.verify_password(
        candidate.password_hash if candidate is not None else None, password
    )
    key = tokens.login_key(policy.throttle_secret, login_id)

    verdict: _Verdict = database.unit_of_work(now=now, tenant=None, aux=True).run(
        lambda s: _apply_attempt(
            s,
            hooks,
            policy,
            now=now,
            email=login_id,
            key=key,
            client_ip=client_ip,
            candidate=candidate,
            password_ok=password_ok,
        )
    )
    if not verdict.ok:
        if verdict.retry_after is not None:
            raise AccountLocked(verdict.retry_after)
        raise LoginFailed(verdict.reason or Reason.WRONG_PASSWORD)

    assert candidate is not None and candidate.company_id is not None  # noqa: S101 - ok면 보장
    return _create_session(
        database, policy.session, candidate, password=password, client_ip=client_ip, now=now
    )


def _create_session(
    database: Database,
    policy: SessionPolicy,
    candidate: _Candidate,
    *,
    password: str,
    client_ip: str | None,
    now: datetime,
) -> IssuedSession:
    assert candidate.company_id is not None  # noqa: S101
    tenant = TenantContext(company_id=candidate.company_id, user_id=candidate.user_id)
    token = tokens.new_session_token()
    csrf = tokens.csrf_token_for(token)

    def create(session: Session) -> Principal:
        membership = repo.get_membership(
            session, company_id=tenant.company_id, user_id=tenant.user_id, for_update=True
        )
        if membership is None or membership.status != ACTIVE:
            raise LoginFailed(Reason.NO_ACTIVE_MEMBERSHIP)  # 검증 뒤 비활성화된 경합
        user = repo.get_user(session, tenant.user_id)
        if user is not None and user.password_hash and passwords.needs_rehash(user.password_hash):
            user.password_hash = passwords.hash_password(password)
            user.updated_at = now
        row = UserSession(
            user_id=tenant.user_id,
            company_id=tenant.company_id,
            token_hash=tokens.token_hash(token),
            csrf_token_hash=tokens.token_hash(csrf),
            created_at=now,
            last_seen_at=now,
            idle_expires_at=policy.idle_expiry(now),
            absolute_expires_at=policy.absolute_expiry(now),
        )
        session.add(row)
        session.flush()
        return Principal(
            user_id=row.user_id,
            company_id=row.company_id,
            session_id=row.id,
            csrf_token_hash=row.csrf_token_hash,
            must_change_password=user is not None and user.must_change_password,
            idle_expires_at=row.idle_expires_at,
            absolute_expires_at=row.absolute_expires_at,
        )

    principal: Principal = database.unit_of_work(now=now, tenant=tenant).run(create)
    return IssuedSession(
        token=token,
        csrf_token=csrf,
        principal=principal,
        absolute_expires_at=policy.absolute_expiry(now),
    )


# ---------------------------------------------------------------- 요청 인증


@dataclass(frozen=True)
class _Rejection:
    code: str


def authenticate(
    database: Database, policy: SessionPolicy, *, token: str, now: datetime, refresh: bool = True
) -> Principal:
    """세션 토큰으로 주체를 찾는다. 실패는 `SessionRejected`. 성공하면 유휴 만료를 늘린다(`refresh=False`면 늘리지 않고
    세션 행에 쓰지도 않는다 — 자동 조회 `X-Background-Request`, `chz_crm.shared.background_request`)."""

    def check(session: Session) -> Principal | _Rejection:
        row = repo.find_session_by_token_hash(session, tokens.token_hash(token))
        if row is None:
            return _Rejection(UNAUTHENTICATED)
        state = session_state(
            now=now,
            revoked_at=row.revoked_at,
            idle_expires_at=row.idle_expires_at,
            absolute_expires_at=row.absolute_expires_at,
        )
        if state is SessionState.REVOKED:
            return _Rejection(UNAUTHENTICATED)
        if state is not SessionState.VALID:
            return _Rejection(SESSION_EXPIRED)
        user = repo.get_user(session, row.user_id)
        membership = repo.get_membership(session, company_id=row.company_id, user_id=row.user_id)
        reason: RevokeReason | None = None
        if user is None or user.status != ACTIVE:
            reason = RevokeReason.USER_DEACTIVATED
        elif membership is None or membership.status != ACTIVE:
            reason = RevokeReason.MEMBERSHIP_DEACTIVATED
        if reason is not None:
            row.revoked_at = now
            row.revoked_reason = reason.value
            return _Rejection(UNAUTHENTICATED)
        if refresh:
            row.last_seen_at = now
            row.idle_expires_at = policy.idle_expiry(now)
        return Principal(
            user_id=row.user_id,
            company_id=row.company_id,
            session_id=row.id,
            csrf_token_hash=row.csrf_token_hash,
            must_change_password=user is not None and user.must_change_password,
            idle_expires_at=row.idle_expires_at,
            absolute_expires_at=row.absolute_expires_at,
        )

    result: Principal | _Rejection = database.unit_of_work(now=now, tenant=None).run(check)
    if isinstance(result, _Rejection):
        raise SessionRejected(result.code)
    return result


# ---------------------------------------------------------------- 로그아웃


def logout(
    database: Database,
    hooks: HookRegistry,
    principal: Principal,
    *,
    client_ip: str | None,
    now: datetime,
) -> None:
    database.unit_of_work(now=now, tenant=None).run(
        lambda s: repo.revoke_session(
            s,
            session_id=principal.session_id,
            user_id=principal.user_id,
            now=now,
            reason=RevokeReason.LOGOUT.value,
        )
    )
    database.unit_of_work(now=now, tenant=None, aux=True).run(
        lambda s: _record(
            hooks,
            s,
            contracts.SecurityEvent(
                event_type=EventType.LOGOUT,
                occurred_at=now,
                user_id=principal.user_id,
                company_id=principal.company_id,
                client_ip=client_ip,
                session_id=principal.session_id,
            ),
        )
    )


# ------------------------------------------------ 세션 무효화·membership·잠금 해제 (호출하는 쪽 트랜잭션)


def revoke_membership_sessions(
    session: Session, *, company_id: UUID, user_id: UUID, now: datetime, reason: RevokeReason
) -> int:
    """그 기업 membership으로 발급된 유효 세션을 모두 무효화한다. F-05가 역할 변경 시
    `reason=RevokeReason.ROLES_CHANGED`로 같은 트랜잭션에서 부른다. 무효화한 건수."""
    return repo.revoke_sessions(
        session, user_id=user_id, company_id=company_id, now=now, reason=reason.value
    )


def revoke_user_sessions(
    session: Session, *, user_id: UUID, now: datetime, reason: RevokeReason
) -> int:
    """사용자의 모든 기업 세션을 무효화한다(사용자 비활성화 등)."""
    return repo.revoke_sessions(session, user_id=user_id, now=now, reason=reason.value)


def deactivate_membership(
    session: Session, *, company_id: UUID, user_id: UUID, now: datetime
) -> bool:
    """membership 비활성화 + 그 membership 세션 즉시 무효화. 이미 비활성이면 False.

    rules §3.1 잠금 순서의 첫 자리(`company_membership`)를 `FOR UPDATE`로 잠근다.
    """
    membership: CompanyMembership | None = repo.get_membership(
        session, company_id=company_id, user_id=user_id, for_update=True
    )
    if membership is None or membership.status != ACTIVE:
        return False
    membership.status = INACTIVE
    membership.deactivated_at = now
    membership.updated_at = now
    session.flush()
    revoke_membership_sessions(
        session,
        company_id=company_id,
        user_id=user_id,
        now=now,
        reason=RevokeReason.MEMBERSHIP_DEACTIVATED,
    )
    return True


def unlock_account(
    session: Session,
    hooks: HookRegistry,
    *,
    user_id: UUID,
    now: datetime,
    actor_user_id: UUID,
    settings: Settings,
    company_id: UUID | None = None,
) -> bool:
    """운영 관리자의 수동 잠금 해제(owner-decisions §6·§8 C-5, P7 §3). 그 사용자 이메일 키의 로그인 실패 횟수·잠금을
    지운다(잠겨 있지 않아도 횟수는 0 — P7 §3-5 "초기화: 수동 해제"). 잠겨 있었을 때만 True와 보안 이벤트
    `ACCOUNT_UNLOCKED`(사유 `MANUAL`, 행위자)를 남긴다. 비밀번호 변경 오입력 잠금(다른 키)은 건드리지 않는다.
    `settings`는 실패 제한 키(HMAC 비밀 키)를 얻는 데 쓴다.

    이벤트는 잠금 이벤트(`ACCOUNT_LOCKED`)와 같은 이메일 키(`email_hmac`·`email_masked`)로 짝지어지고, `company_id`는
    해제한 관리 행위의 기업이다(대상은 그 기업의 구성원 — 기업별 감사 조회에서 보이게, P7 검수 보완).

    호출하는 쪽 트랜잭션(관리 행위 `POST /admin/users/{id}/actions/unlock-login`)에서 부르고, 보안 이벤트도 같은
    세션에 기록한다(행위가 롤백되면 함께 롤백). 키 행을 잠근 뒤 판단하므로 같은 키의 로그인 시도와는 행 잠금 순서로
    차례가 정해진다.
    """
    user = repo.get_user(session, user_id)
    if user is None:
        return False
    normalized = normalize_email(user.email)
    key = tokens.login_key(policy_from_settings(settings).throttle_secret, normalized)
    throttle = repo.lock_throttle(session, key, now)
    was_locked = LockoutState(throttle.failed_count, throttle.locked_until).is_locked(now)
    session.delete(throttle)  # 횟수·잠금 초기화 = 행 삭제(방금 만든 빈 행도 남기지 않는다)
    if not was_locked:
        return False
    _record(
        hooks,
        session,
        contracts.SecurityEvent(
            event_type=EventType.ACCOUNT_UNLOCKED,
            occurred_at=now,
            user_id=user_id,
            company_id=company_id,
            email_hmac=key,
            email_masked=mask_email(normalized),
            reason=Reason.MANUAL,
            actor_user_id=actor_user_id,
        ),
    )
    return True


def record_user_create_rejected(
    database: Database,
    hooks: HookRegistry,
    settings: Settings,
    *,
    now: datetime,
    company_id: UUID,
    actor_user_id: UUID,
    email: str,
    client_ip: str | None,
    reason: contracts.SecurityEventReason,
) -> None:
    """사용자 등록 거절 보안 이벤트 `USER_CREATE_REJECTED`(P7 §4·C-6, PM 판정). 등록 트랜잭션은 되돌아가므로 보조 풀의
    독립 트랜잭션으로 쓴다. 이메일 원문 없이 HMAC(로그인 실패 제한 키와 같은 키·정규화)과 가린 이메일만 남기고,
    기존 사용자(다른 기업일 수 있음)의 id는 남기지 않는다. 기록이 실패해도 응답은 바뀌지 않는다(로그만)."""
    normalized = normalize_email(email)
    event = contracts.SecurityEvent(
        event_type=EventType.USER_CREATE_REJECTED,
        occurred_at=now,
        company_id=company_id,
        actor_user_id=actor_user_id,
        email_hmac=tokens.login_key(throttle_secret(settings), normalized),
        email_masked=mask_email(normalized),
        client_ip=client_ip,
        reason=reason,
    )
    try:
        database.unit_of_work(now=now, tenant=None, aux=True).run(
            lambda s: _record(hooks, s, event)
        )
    except Exception:
        ports.logger.exception(
            "security event record failed",
            extra={
                "fields": {
                    "event": "security_event.record_failed",
                    "securityEventType": event.event_type.value,
                }
            },
        )


def reset_password_by_email(
    session: Session,
    hooks: HookRegistry,
    *,
    email: str,
    new_password: str,
    now: datetime,
    actor_user_id: UUID,
    settings: Settings,
    trace_id: str | None = None,
    actor_detail: Mapping[str, Any] | None = None,
) -> PasswordResetResult | None:
    """관리자 비밀번호 재설정(P3-0b, 운영 명령). 그 이메일의 사용자가 없으면 None.

    성공·실패(대상 없음·시스템 사용자) 모두 보안 이벤트를 남긴다(`PASSWORD_RESET`·`PASSWORD_RESET_FAILED`).
    시스템 사용자는
    이벤트를 남긴 뒤 `PasswordResetRefused`를 던진다(호출하는 쪽이 예외 전에 커밋해야 이벤트가 남는다).

    한 트랜잭션에서: 새 Argon2id 해시 저장 → 그 사용자의 **모든 세션 무효화**(`PASSWORD_RESET`) → 이메일 키의
    실패 횟수·잠금 삭제 → 보안 이벤트 `PASSWORD_RESET`(대상 사용자·행위자, 비밀번호·이메일 원문 없음).
    호출하는 쪽이 커밋한다. 비밀번호는 로그·예외·반환값에 담지 않는다.
    """
    normalized = normalize_email(email)
    key = tokens.login_key(policy_from_settings(settings).throttle_secret, normalized)

    def record(event_type: EventType, reason: Reason, target: UUID | None, **kw: object) -> None:
        _record(
            hooks,
            session,
            contracts.SecurityEvent(
                event_type=event_type,
                occurred_at=now,
                user_id=target,
                reason=reason,
                actor_user_id=actor_user_id,
                trace_id=trace_id,
                detail=actor_detail,
                **kw,  # type: ignore[arg-type]
            ),
        )

    user = repo.find_user_by_email(session, normalized)
    if user is None:
        record(
            EventType.PASSWORD_RESET_FAILED,
            Reason.UNKNOWN_ACCOUNT,
            None,
            email_hmac=key,
            email_masked=mask_email(normalized),
        )
        return None
    if user.is_system:
        record(EventType.PASSWORD_RESET_FAILED, Reason.SYSTEM_USER, user.id)
        raise PasswordResetRefused("시스템 사용자는 비밀번호를 재설정할 수 없다")
    user = repo.get_user(session, user.id, for_update=True) or user
    user.password_hash = passwords.hash_password(new_password)
    user.updated_at = now
    user.must_change_password = True  # 관리자가 정한 비밀번호 - 본인이 첫 로그인에서 바꾼다
    session.flush()
    revoked = repo.revoke_sessions(
        session, user_id=user.id, now=now, reason=RevokeReason.PASSWORD_RESET.value
    )
    throttle = repo.lock_throttle(session, key, now)
    cleared = throttle.failed_count > 0 or throttle.locked_until is not None
    session.delete(throttle)
    record(EventType.PASSWORD_RESET, Reason.MANUAL, user.id)
    return PasswordResetResult(user_id=user.id, revoked_sessions=revoked, lock_cleared=cleared)


# ---------------------------------------------------------------- 본인 비밀번호 변경


#: 필드 오류 `(field, code, message)` - 호출하는 쪽이 한 번에 422로 돌려준다
FieldProblem = tuple[str, str, str]


WRONG_CURRENT: FieldProblem = ("currentPassword", "INVALID_VALUE", "현재 비밀번호가 맞지 않습니다.")
_SAME_PASSWORD: FieldProblem = (
    "newPassword",
    "INVALID_VALUE",
    "현재 비밀번호와 다른 비밀번호를 입력해 주세요.",
)
PASSWORD_CHANGE_SCOPE = {"scope": "PASSWORD_CHANGE"}


def _password_change_event(
    principal: Principal,
    event_type: EventType,
    reason: Reason | None,
    *,
    now: datetime,
    client_ip: str | None,
    **kw: object,
) -> contracts.SecurityEvent:
    return contracts.SecurityEvent(
        event_type=event_type,
        occurred_at=now,
        user_id=principal.user_id,
        company_id=principal.company_id,
        client_ip=client_ip,
        session_id=principal.session_id,
        reason=reason,
        **kw,  # type: ignore[arg-type]
    )


def _locked_wait(state: LockoutState, now: datetime) -> int:
    assert state.locked_until is not None  # noqa: S101 - is_locked가 보장
    return max(1, math.ceil((state.locked_until - now).total_seconds()))


def check_password_change_allowed(
    database: Database,
    hooks: HookRegistry,
    policy: AuthPolicy,
    principal: Principal,
    *,
    client_ip: str | None,
    now: datetime,
) -> None:
    """요청 앞단(스키마 검증 전)의 잠금 확인. 잠겨 있으면 `AccountLocked`(429)와 거부 보안 이벤트
    (`PASSWORD_CHANGE_FAILED`/`ACCOUNT_LOCKED`, 독립 커밋). 잠그지 않고 읽는다 - 한도를 넘겨 허용되지 않게 하는
    판정은 `change_password`의 행 잠금 안에서 다시 한다."""
    key = tokens.password_change_key(policy.throttle_secret, principal.user_id)

    def read(session: Session) -> int | None:
        row = repo.get_throttle(session, key)
        if row is None:
            return None
        state = LockoutState(failed_count=row.failed_count, locked_until=row.locked_until)
        if not state.is_locked(now):
            return None
        _record(
            hooks,
            session,
            _password_change_event(
                principal,
                EventType.PASSWORD_CHANGE_FAILED,
                Reason.ACCOUNT_LOCKED,
                now=now,
                client_ip=client_ip,
            ),
        )
        return _locked_wait(state, now)

    wait: int | None = database.unit_of_work(now=now, tenant=None, aux=True).run(read)
    if wait is not None:
        raise AccountLocked(wait)


@dataclass(frozen=True)
class _CurrentCheck:
    #: 현재 비밀번호가 맞는다. 맞을 때 확인한 해시(그 뒤 다른 곳에서 바뀌지 않았는지 보는 데 쓴다)
    ok: bool
    verified_hash: str | None = None
    #: 잠겨 있다(남은 초)
    retry_after: int | None = None


def _check_current_password(
    session: Session,
    hooks: HookRegistry,
    policy: AuthPolicy,
    principal: Principal,
    *,
    key: str,
    current_password: str,
    client_ip: str | None,
    now: datetime,
) -> _CurrentCheck:
    """보조 풀 독립 트랜잭션(결과와 무관하게 커밋): 그 사용자 키 행을 **잠근 채** 잠금 판정과 현재 비밀번호 확인.

    행 잠금이 같은 사용자의 동시 시도를 줄 세워 횟수가 유실되거나 한도를 넘어 확인되지 않는다.
    틀리면 횟수 +1(한도에 닿으면 잠금). 맞으면 횟수는 그대로(성공 확정 뒤 `delete_throttle`로 초기화).
    """

    def event(event_type: EventType, reason: Reason | None, **kw: object) -> None:
        _record(
            hooks,
            session,
            _password_change_event(
                principal, event_type, reason, now=now, client_ip=client_ip, **kw
            ),
        )

    throttle = repo.lock_throttle(session, key, now)
    state = LockoutState(failed_count=throttle.failed_count, locked_until=throttle.locked_until)
    if state.is_locked(now):
        event(EventType.PASSWORD_CHANGE_FAILED, Reason.ACCOUNT_LOCKED)
        _purge(session, policy, now, key)
        return _CurrentCheck(ok=False, retry_after=_locked_wait(state, now))
    state, expired = _settle(throttle, policy, now)
    if expired:
        event(EventType.ACCOUNT_UNLOCKED, Reason.LOCK_EXPIRED, detail=PASSWORD_CHANGE_SCOPE)

    user = repo.get_user(session, principal.user_id)
    if user is None:
        session.delete(throttle)
        raise SessionRejected(UNAUTHENTICATED)
    if passwords.verify_password(user.password_hash, current_password):
        if state.failed_count == 0:
            session.delete(throttle)  # 방금 만든 빈 행을 남기지 않는다
        _purge(session, policy, now, key)
        return _CurrentCheck(ok=True, verified_hash=user.password_hash)

    nxt = after_failure(state, policy.lockout, now)
    throttle.failed_count = nxt.failed_count
    throttle.locked_until = nxt.locked_until
    throttle.updated_at = now
    event(EventType.PASSWORD_CHANGE_FAILED, Reason.WRONG_PASSWORD)
    if nxt.locked_until is not None:
        event(EventType.ACCOUNT_LOCKED, Reason.TOO_MANY_FAILURES, detail=PASSWORD_CHANGE_SCOPE)
    _purge(session, policy, now, key)
    return _CurrentCheck(ok=False)


def change_password(
    database: Database,
    hooks: HookRegistry,
    policy: AuthPolicy,
    principal: Principal,
    *,
    current_password: str,
    new_password: str,
    client_ip: str | None,
    now: datetime,
) -> list[FieldProblem]:
    """본인 비밀번호 변경. 필드 오류가 있으면 아무것도 바꾸지 않고 오류 목록을 돌려준다(빈 목록 = 성공).
    현재 비밀번호 오입력이 한도를 넘으면 `AccountLocked`(429, 로그인 제한과 같은 한도·창·잠금 시간).

    1단계(보조 풀, 사용자 키 행 잠금): 잠금 판정 + 현재 비밀번호 확인 + 오입력 횟수 -> 요청이 거부돼도 커밋된다.
    2단계(한 트랜잭션): 사용자 행 `FOR UPDATE` -> 새 비밀번호가 현재와 같은지 확인(모든 필드 오류를 한 번에) ->
    새 해시 저장 + `must_change_password` 해제 -> **다른 세션 폐기(현재 세션은 유지)** -> 보안 이벤트
    `PASSWORD_CHANGED`. 3단계: 성공하면 오입력 카운터 초기화. 비밀번호는 응답·로그·이벤트·예외에 담지 않는다.
    """
    key = tokens.password_change_key(policy.throttle_secret, principal.user_id)
    check: _CurrentCheck = database.unit_of_work(now=now, tenant=None, aux=True).run(
        lambda s: _check_current_password(
            s,
            hooks,
            policy,
            principal,
            key=key,
            current_password=current_password,
            client_ip=client_ip,
            now=now,
        )
    )
    if check.retry_after is not None:
        raise AccountLocked(check.retry_after)
    same_as_current = new_password == current_password
    if not check.ok:
        problems = [WRONG_CURRENT]
        if same_as_current:
            problems.append(_SAME_PASSWORD)
        return problems

    def apply(session: Session) -> tuple[list[FieldProblem], bool]:
        user = repo.get_user(session, principal.user_id, for_update=True)
        if user is None:
            raise SessionRejected(UNAUTHENTICATED)
        problems: list[FieldProblem] = []
        # 1단계 뒤 다른 세션이 비밀번호를 바꿨으면(해시가 다르면) 다시 확인한다
        wrong_current = user.password_hash != check.verified_hash and not passwords.verify_password(
            user.password_hash, current_password
        )
        if wrong_current:
            problems.append(WRONG_CURRENT)
        if same_as_current:
            problems.append(_SAME_PASSWORD)
        if problems:
            return problems, wrong_current
        user.password_hash = passwords.hash_password(new_password)
        user.must_change_password = False
        user.updated_at = now
        session.flush()
        repo.revoke_sessions(
            session,
            user_id=user.id,
            now=now,
            reason=RevokeReason.PASSWORD_CHANGED.value,
            except_session_id=principal.session_id,
        )
        _record(
            hooks,
            session,
            contracts.SecurityEvent(
                event_type=EventType.PASSWORD_CHANGED,
                occurred_at=now,
                user_id=user.id,
                company_id=principal.company_id,
                client_ip=client_ip,
                session_id=principal.session_id,
                actor_user_id=user.id,
            ),
        )
        return [], False

    problems, wrong_current = database.unit_of_work(now=now, tenant=None).run(apply)
    if wrong_current:
        # 드문 경합(1단계 뒤 비밀번호가 바뀜): 같은 확인을 다시 거쳐 오입력으로 센다
        recheck: _CurrentCheck = database.unit_of_work(now=now, tenant=None, aux=True).run(
            lambda s: _check_current_password(
                s,
                hooks,
                policy,
                principal,
                key=key,
                current_password=current_password,
                client_ip=client_ip,
                now=now,
            )
        )
        if recheck.retry_after is not None:
            raise AccountLocked(recheck.retry_after)
    elif not problems:
        database.unit_of_work(now=now, tenant=None, aux=True).run(
            lambda s: repo.delete_throttle(s, key)
        )  # 성공: 그 사용자 키의 오입력 횟수 초기화
    return problems


# ---------------------------------------------------------------- 현재 사용자 (/auth/me)


@dataclass(frozen=True)
class MeView:
    user_id: UUID
    email: str
    display_name: str
    company_id: UUID
    company_name: str
    base_currency: str
    currency_minor_unit: int | None
    timezone: str
    locale: str
    authorization: contracts.AuthorizationSummary
    stages: tuple[contracts.StageSummary, ...]
    must_change_password: bool = False


def current_user(
    database: Database, hooks: HookRegistry, principal: Principal, *, now: datetime
) -> MeView:
    """기업 컨텍스트(세션의 기업)를 설정한 트랜잭션에서 사용자·기업·제공자 값을 모은다."""

    def read(session: Session) -> MeView:
        user = repo.get_user(session, principal.user_id)
        company = repo.get_company(session, principal.company_id)
        if user is None or company is None:
            raise SessionRejected(UNAUTHENTICATED)
        return MeView(
            user_id=user.id,
            email=user.email,
            display_name=user.display_name,
            company_id=company.id,
            company_name=company.name,
            base_currency=company.base_currency,
            currency_minor_unit=ports.currency_minor_unit(
                hooks, session, currency_code=company.base_currency
            ),
            timezone=company.timezone,
            locale=company.locale,
            authorization=ports.authorization_for(
                hooks, session, company_id=company.id, user_id=user.id
            ),
            stages=ports.stages(hooks, session, company_id=company.id),
            must_change_password=user.must_change_password,
        )

    view: MeView = database.unit_of_work(now=now, tenant=principal.tenant).run(read)
    return view


def policy_from_settings(settings: Settings) -> AuthPolicy:
    """운영 수치는 모두 설정 값 (owner-decisions §6)."""
    return AuthPolicy(
        session=SessionPolicy(
            idle_timeout=timedelta(minutes=settings.session_idle_timeout_minutes),
            absolute_timeout=timedelta(hours=settings.session_absolute_timeout_hours),
        ),
        lockout=LockoutPolicy(
            steps=tuple((n, timedelta(seconds=s)) for n, s in settings.login_lock_steps)
        ),
        throttle_secret=throttle_secret(settings),
        throttle_stale_after=timedelta(hours=settings.login_throttle_stale_hours),
        throttle_purge_batch=settings.login_throttle_purge_batch,
    )


def throttle_secret(settings: Settings) -> str:
    """설정의 실패 제한 키. 없거나 32자 미만이면 `LoginThrottleKeyMissing`(값은 메시지에 넣지 않는다)."""
    secret = settings.login_throttle_key
    value = secret.get_secret_value() if secret is not None else ""
    if len(value) < MIN_THROTTLE_KEY_LENGTH:
        raise LoginThrottleKeyMissing(
            f"CRM_LOGIN_THROTTLE_KEY가 없거나 {MIN_THROTTLE_KEY_LENGTH}자 미만이다 — API를 시작하지 않는다"
        )
    return value
