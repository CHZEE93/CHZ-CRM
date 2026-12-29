"""시스템 관리 API (V9, api-conventions §2·§3·§3.2): `/admin/users`·`/admin/roles`·`/admin/company`·`/admin/code-sets`.

- 조회·변경 모두 운영 관리자 권한(`admin.user.manage`·`admin.role.manage`·`admin.company.manage`·`admin.code.manage`).
- 변경은 명령 실행기(인증 → CSRF → 멱등 재생 → 권한 → 범위 → If-Match → 실행): `Idempotency-Key`는 선택, `If-Match`는
  PATCH·행위·PUT·DELETE에 필수(428/412), 생성은 불필요. 모든 변경은 감사 기록을 남긴다(`record_audit`).
- 상태(사용자 활성, 코드값 사용 여부)는 PATCH로 바꾸지 않는다 — `actions/*` 행위 엔드포인트(api §3).
- 업무 규칙은 `application.admin_*` 서비스가 맡는다. 이 파일은 요청·응답 변환과 단계 선언만 한다.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Annotated, Any, cast, get_args
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from chz_crm.modules.iam.api.admin_dto import (
    OWNERSHIP_WARNINGS_LIMIT,
    AdminCodeSetList,
    AdminCodeSetOut,
    AdminCodeValueItem,
    AdminCodeValueList,
    AdminCodeValueOut,
    AdminCompanyOut,
    AdminRoleChangeOut,
    AdminRoleDetailOut,
    AdminRoleList,
    AdminRoleOut,
    AdminUserItem,
    AdminUserOut,
    AdminUserPage,
    AdminUserRolesOut,
    CodeValueCreateIn,
    CodeValuePatchIn,
    CompanyPatchIn,
    GrantAccessLevel,
    GrantScope,
    OwnershipWarningOut,
    RoleCreateIn,
    RoleGrantOut,
    RolePatchIn,
    RolePermissionRowOut,
    RolePermissionsIn,
    UserCreateIn,
    UserDeactivateIn,
    UserPatchIn,
    UserRolesIn,
)
from chz_crm.modules.iam.api.routes import client_ip
from chz_crm.modules.iam.application import (
    admin_codes,
    admin_company,
    admin_users,
    auth_service,
    rbac_admin,
    role_admin,
)
from chz_crm.modules.iam.application.permissions import Permission, context_authorization
from chz_crm.modules.iam.application.rate_limit import LoginRateLimiter
from chz_crm.modules.iam.domain import role_rules
from chz_crm.modules.iam.domain.owned_records import OwnedRecordKind
from chz_crm.modules.iam.domain.rbac import (
    PERMISSION_ORDER,
    Authorization,
    Grant,
    permission_label,
)
from chz_crm.modules.iam.public import SecurityEventReason
from chz_crm.shared.api_model import AvailableAction
from chz_crm.shared.command import (
    Command,
    CommandContext,
    CommandResult,
    CommandRunnerDep,
    VersionedCommandRunnerDep,
)
from chz_crm.shared.concurrency import versioned_response
from chz_crm.shared.errors import ApiError
from chz_crm.shared.hooks import HookRegistry
from chz_crm.shared.listing import parse_sort_choice
from chz_crm.shared.openapi import problem_extension, problem_responses
from chz_crm.shared.uow import UnitOfWorkDep

USER_MANAGE = Permission("admin.user.manage")
ROLE_MANAGE = Permission("admin.role.manage")
COMPANY_MANAGE = Permission("admin.company.manage")
CODE_MANAGE = Permission("admin.code.manage")

USERS = "/admin/users"
ROLES = "/admin/roles"
COMPANY = "/admin/company"
CODE_SETS = "/admin/code-sets"

_OPEN_RECORDS_409 = problem_extension(
    409,
    "OpenRecordsOwnedProblem",
    description=(
        "업무 규칙 거부: OPEN_RECORDS_OWNED(openRecords 포함, 상한 초과면 transferLimit), INACTIVE_ASSIGNEE, "
        "LAST_ADMIN_REQUIRED, SELF_CHANGE_FORBIDDEN, INVALID_STATE_TRANSITION, IDEMPOTENCY_IN_PROGRESS, …"
    ),
    properties={
        "openRecords": {
            "type": "object",
            "description": (
                "OPEN_RECORDS_OWNED일 때만 있다. 대상 사용자의 열린 소유 레코드 종류별 건수(6개 키 항상, 0 포함). "
                "quotations는 표시만 — 영업기회 이관이 함께 옮긴다"
            ),
            "properties": {k.value: {"type": "integer", "minimum": 0} for k in OwnedRecordKind},
            "required": [k.value for k in OwnedRecordKind],
            "additionalProperties": False,
        },
        "transferLimit": {
            "type": "integer",
            "description": (
                "OPEN_RECORDS_OWNED이고 한 번에 이관할 수 있는 건수(견적 제외 합계)를 넘을 때만 있다. "
                "단건 이관으로 먼저 줄인다"
            ),
        },
    },
)


_ROLE_IN_USE_409 = problem_extension(
    409,
    "RoleInUseProblem",
    description=(
        "업무 규칙 거부: ROLE_IN_USE(assignedCount 포함), SYSTEM_ROLE_PROTECTED, SELF_CHANGE_FORBIDDEN, "
        "INVALID_STATE_TRANSITION, IDEMPOTENCY_IN_PROGRESS, …"
    ),
    properties={
        "assignedCount": {
            "type": "integer",
            "minimum": 1,
            "description": (
                "ROLE_IN_USE일 때만 있다. 이 역할을 가진 활성 구성원 수(역할 잠근 뒤 센 값, 이름·이메일은 주지 않는다)"
            ),
        },
    },
)


#: 사용자 등록 거절 응답 코드 → 보안 이벤트 `USER_CREATE_REJECTED`의 사유(P7 §4, PM 판정)
_CREATE_REJECT_REASONS = {
    "EMAIL_ALREADY_REGISTERED": SecurityEventReason.EMAIL_ALREADY_REGISTERED,
    "RATE_LIMITED": SecurityEventReason.RATE_LIMITED,
}


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "Not Found")


def _action(name: str, enabled: bool, reason: str | None = None) -> AvailableAction:
    return AvailableAction(action=name, enabled=enabled, reason_code=None if enabled else reason)


def _may(authorization: Authorization, permission: str) -> bool:
    return authorization.has(permission)


# ------------------------------------------------------------------ 표현


def user_item(row: admin_users.UserRow) -> AdminUserItem:
    return AdminUserItem(
        id=row.user.id,
        email=row.user.email,
        display_name=row.user.display_name,
        status=row.membership.status,
        roles=row.roles,
        last_login_at=row.user.last_login_at,
        created_at=row.membership.created_at,
        deactivated_at=row.membership.deactivated_at,
        must_change_password=row.user.must_change_password,
        version=row.membership.version,
    )


def user_out(
    session: Session, authorization: Authorization, row: admin_users.UserRow
) -> AdminUserOut:
    item = user_item(row)
    state = admin_users.action_state(session, authorization, row)
    actions: list[AvailableAction] = []
    if _may(authorization, "admin.user.manage"):
        actions.append(_action("update", True))
    if _may(authorization, "admin.role.manage"):
        actions.append(_action("assign-roles", state.roles_reason is None, state.roles_reason))
    if _may(authorization, "admin.user.manage"):
        actions.append(
            _action("deactivate", state.deactivate_reason is None, state.deactivate_reason)
        )
        actions.append(
            _action("reactivate", state.reactivate_reason is None, state.reactivate_reason)
        )
    return AdminUserOut(
        **{name: getattr(item, name) for name in AdminUserItem.model_fields},
        available_actions=actions,
    )


def _warnings_out(
    session: Session, hooks: HookRegistry | None, *, company_id: UUID, membership_ids: list[UUID]
) -> tuple[list[OwnershipWarningOut], int]:
    found = admin_users.ownership_warnings(
        session,
        hooks,
        company_id=company_id,
        membership_ids=membership_ids,
        limit=OWNERSHIP_WARNINGS_LIMIT,
    )
    items = [
        OwnershipWarningOut(
            user_id=w.user_id,
            display_name=w.display_name,
            open_leads=w.open_leads,
            open_opportunities=w.open_opportunities,
        )
        for w in found.items
    ]
    return items, found.total


def user_roles_out(
    session: Session,
    hooks: HookRegistry | None,
    authorization: Authorization,
    row: admin_users.UserRow,
) -> AdminUserRolesOut:
    """역할 배정 응답(v1.0.36): 사용자 단건 + 담당자 경고(대상은 그 사용자 한 명, 변경 뒤 상태)."""
    base = user_out(session, authorization, row)
    warnings, total = _warnings_out(
        session,
        hooks,
        company_id=row.membership.company_id,
        membership_ids=[row.membership.id],
    )
    return AdminUserRolesOut(
        **{name: getattr(base, name) for name in AdminUserOut.model_fields},
        ownership_warnings=warnings,
        ownership_warnings_total=total,
    )


def company_out(
    session: Session, authorization: Authorization, view: admin_company.CompanyView
) -> AdminCompanyOut:
    c = view.company
    return AdminCompanyOut(
        id=c.id,
        name=c.name,
        base_currency=c.base_currency,
        base_currency_minor_unit=view.minor_unit,
        timezone=c.timezone,
        locale=c.locale,
        settings=dict(c.settings),
        version=c.version,
        available_actions=[_action("update", True)]
        if _may(authorization, "admin.company.manage")
        else [],
    )


_SCOPE_ORDER = {"OWN": 0, "COMPANY": 1}


def _grants_out(grants: Iterable[Grant], permission: str) -> list[RoleGrantOut]:
    """한 권한의 값들(같은 권한 안에서는 OWN → COMPANY, `role_admin._grants_of`와 같은 순서)."""
    own = sorted(
        (g for g in grants if g.permission == permission),
        key=lambda g: (_SCOPE_ORDER.get(g.scope.value, 9), g.access_level.value),
    )
    return [
        RoleGrantOut(
            scope=cast(GrantScope, g.scope.value),
            access_level=cast(GrantAccessLevel, g.access_level.value),
        )
        for g in own
    ]


def role_out(view: role_admin.RoleView) -> AdminRoleDetailOut:
    """역할 단건(P6 A-12). 이 응답의 행위는 모두 `admin.role.manage`라 권한 여부로 빼는 항목은 없다."""
    role = view.role
    defaults = role_rules.defaults_of(view.facts)  # 복원이 저장하는 표와 같은 원천
    rows = []
    for permission in PERMISSION_ORDER:
        editable = role_rules.is_editable(permission)
        bound = role_rules.scope_bound(permission)
        rows.append(
            RolePermissionRowOut(
                permission=permission,
                label=permission_label(permission),
                grants=_grants_out(view.grants, permission),
                default_grants=(
                    _grants_out(defaults, permission) if defaults is not None else None
                ),
                allowed_scopes=[
                    cast(GrantScope, s.value) for s in role_rules.allowed_scopes(permission)
                ],
                editable=editable,
                locked_reason=None if editable else role_rules.PERMISSION_NOT_ASSIGNABLE,
                scope_bound_by=list(bound[0]) if bound else [],
                scope_bound_mode=bound[1] if bound else None,
                locked_message=role_rules.locked_message(permission),
                notice=role_rules.notice(permission),
            )
        )
    facts = view.facts
    rename_block = role_rules.rename_block(facts)
    permissions_block = role_rules.update_permissions_block(facts)
    copy_block = role_rules.copy_block(facts)
    deactivate_block = role_rules.deactivate_block(facts, view.assigned_count)
    reactivate_block = role_rules.reactivate_block(facts)
    actions = [
        _action("update", rename_block is None, rename_block),
        _action("update-permissions", permissions_block is None, permissions_block),
        _action("copy", copy_block is None, copy_block),
        _action("deactivate", deactivate_block is None, deactivate_block),
        _action("reactivate", reactivate_block is None, reactivate_block),
    ]
    if (
        facts.is_system
    ):  # 새 역할에는 기본값 복원 항목이 없다(A-8). ADMIN은 사유 SYSTEM_ROLE_PROTECTED
        restore_block = role_rules.restore_defaults_block(facts)
        actions.append(_action("restore-defaults", restore_block is None, restore_block))
    return AdminRoleDetailOut(
        id=role.id,
        code=role.code,
        name=role.name,
        is_system=role.is_system,
        is_active=role.is_active,
        assigned_count=view.assigned_count,
        version=role.version,
        permissions=rows,
        available_actions=actions,
    )


def role_change_out(
    session: Session, hooks: HookRegistry | None, view: role_admin.RoleView
) -> AdminRoleChangeOut:
    """역할 권한 교체·기본값 복원 응답(v1.0.36): 역할 단건 + 담당자 경고(대상은 이 역할을 가진 활성 구성원,
    변경 뒤 상태 — 바뀐 것이 없어도 계산한다)."""
    base = role_out(view)
    company_id = view.role.company_id
    warnings, total = _warnings_out(
        session,
        hooks,
        company_id=company_id,
        membership_ids=admin_users.role_holder_membership_ids(
            session, company_id=company_id, role_id=view.role.id
        ),
    )
    return AdminRoleChangeOut(
        **{name: getattr(base, name) for name in AdminRoleDetailOut.model_fields},
        ownership_warnings=warnings,
        ownership_warnings_total=total,
    )


def code_value_item(view: admin_codes.ValueView) -> AdminCodeValueItem:
    v = view.value
    return AdminCodeValueItem(
        id=v.id,
        code_set_id=v.code_set_id,
        code=v.code,
        label=v.label,
        requires_note=v.requires_note,
        sort_order=v.sort_order,
        is_active=v.is_active,
        is_system=view.code_set.is_system,
        version=v.version,
    )


def code_value_out(
    session: Session, hooks: Any, authorization: Authorization, view: admin_codes.ValueView
) -> AdminCodeValueOut:
    item = code_value_item(view)
    actions: list[AvailableAction] = []
    if _may(authorization, "admin.code.manage"):
        active = view.value.is_active
        delete_reason = admin_codes.delete_block_reason(session, hooks, view)
        actions = [
            _action("update", True),
            _action("activate", not active, "INVALID_STATE_TRANSITION"),
            _action("deactivate", active, "INVALID_STATE_TRANSITION"),
            _action("delete", delete_reason is None, delete_reason),
        ]
    return AdminCodeValueOut(
        **{name: getattr(item, name) for name in AdminCodeValueItem.model_fields},
        available_actions=actions,
    )


def build_router() -> APIRouter:
    router = APIRouter(tags=["admin"])

    # ============================================================ 역할·사용자

    @router.get("/admin/roles", response_model=AdminRoleList, responses=problem_responses(401, 403))
    def list_roles(
        _auth: Annotated[Authorization, Depends(USER_MANAGE)],
        uow: UnitOfWorkDep,
        include_inactive: Annotated[
            bool,
            Query(
                alias="includeInactive",
                description="true면 꺼진 역할도 포함(기본 false = 활성만, 배정 폼이 그대로 쓴다).",
            ),
        ] = False,
    ) -> AdminRoleList:
        """역할 목록(시스템 4종 → 새 역할). `assignedCount` = 그 역할을 가진 활성 구성원 수."""

        def fn(s: Session) -> AdminRoleList:
            items = rbac_admin.list_roles(
                s, company_id=_auth.company_id, include_inactive=include_inactive
            )
            return AdminRoleList(
                items=[
                    AdminRoleOut(
                        id=i.id,
                        code=i.code,
                        name=i.name,
                        is_system=i.is_system,
                        is_active=i.is_active,
                        assigned_count=i.assigned_count,
                        version=i.version,
                    )
                    for i in items
                ]
            )

        return uow.run(fn)

    # ------------------------------------------------------------ 역할 조회·복사·이름·권한 (P6 BE-A2)

    @router.get(
        f"{ROLES}/{{role_id}}",
        response_model=AdminRoleDetailOut,
        responses=problem_responses(401, 403, 404),
    )
    def get_role(
        role_id: UUID, auth: Annotated[Authorization, Depends(ROLE_MANAGE)], uow: UnitOfWorkDep
    ) -> Response:
        """역할 단건(비활성 포함) + `ETag`: 권한 편집표(권한 목록 전체, 표 순서)와 `availableActions`.
        없음·다른 기업은 404."""

        def fn(s: Session) -> AdminRoleDetailOut:
            view = role_admin.get_view(s, role_id=role_id, actor_user_id=auth.user_id)
            if view is None:
                raise _not_found()
            return role_out(view)

        body = uow.run(fn)
        return versioned_response(body, body.version)

    @router.post(
        ROLES,
        status_code=201,
        response_model=AdminRoleDetailOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 422),
    )
    def create_role(body: RoleCreateIn, runner: CommandRunnerDep) -> Response:
        """기존 역할 복사로 새 역할 만들기(201 + `Location` + `ETag`): 원본의 권한을 그대로 가져온다. 코드는
        `CUSTOM_<n>`(서버), 사용자 배정은 하지 않는다. 원본이 운영 관리자·비활성·없음이면 422 `sourceRoleId`·
        `INVALID_CHOICE`, 이름 중복 422 `name`·`INVALID_VALUE`(한 응답에 모은다). `Idempotency-Key` 선택."""

        def execute(ctx: CommandContext) -> CommandResult:
            view = role_admin.create_copy(
                ctx.session,
                name=body.name,
                source_role_id=body.source_role_id,
                actor_user_id=ctx.tenant.user_id,
            )
            return CommandResult(
                role_out(view),
                status=201,
                version=view.role.version,
                location=f"/api/v1{ROLES}/{view.role.id}",
                resource_ref=f"role:{view.role.id}",
            )

        return runner.run(Command(authorize=ROLE_MANAGE.authorize, execute=execute))

    def _role_command(
        role_id: UUID, runner: VersionedCommandRunnerDep, run: Any, *, warnings: bool = False
    ) -> Response:
        def scope(ctx: CommandContext) -> None:
            ctx.target = role_admin.lock_for_change(
                ctx.session, role_id=role_id, actor_user_id=ctx.tenant.user_id
            )

        def execute(ctx: CommandContext) -> CommandResult:
            view: role_admin.RoleView = ctx.target
            run(ctx, view)
            body = role_change_out(ctx.session, ctx.hooks, view) if warnings else role_out(view)
            return CommandResult(body, version=view.role.version)

        return runner.run(
            Command(
                authorize=ROLE_MANAGE.authorize,
                scope=scope,
                current_version=lambda ctx: ctx.target.role.version,
                execute=execute,
            )
        )

    @router.patch(
        f"{ROLES}/{{role_id}}",
        response_model=AdminRoleDetailOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 422, 428),
    )
    def rename_role(
        role_id: UUID, body: RolePatchIn, runner: VersionedCommandRunnerDep
    ) -> Response:
        """새 역할의 이름 변경(`If-Match` 필수). 시스템 역할 409 `SYSTEM_ROLE_PROTECTED`, 자신에게 배정된 역할 409
        `SELF_CHANGE_FORBIDDEN`, 이름 중복 422 `name`·`INVALID_VALUE`. 같은 이름이면 version 그대로."""
        return _role_command(
            role_id, runner, lambda ctx, view: role_admin.rename(ctx.session, view, body.name)
        )

    @router.put(
        f"{ROLES}/{{role_id}}/permissions",
        response_model=AdminRoleChangeOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 422, 428),
    )
    def replace_role_permissions(
        role_id: UUID, body: RolePermissionsIn, runner: VersionedCommandRunnerDep
    ) -> Response:
        """권한 전체 교체(`If-Match` 필수). 검사 순서: 운영 관리자 역할 409 `SYSTEM_ROLE_PROTECTED`
        → 자신에게 배정된 역할 409 `SELF_CHANGE_FORBIDDEN` → 규칙 422 `permissions[n]`(모든 위반 한 번에).
        바뀐 것이 없으면 version·감사 그대로.
        바뀐 권한은 그 역할을 가진 사용자의 **다음 요청부터** 적용된다(세션은 유지).
        응답의 `ownershipWarnings`·`ownershipWarningsTotal`(v1.0.36): 이 역할을 가진 활성 구성원 중 변경 뒤 읽을 수 없는
        종류의 열린 Lead·영업기회를 담당한 사람(막지 않고 경고만, 오너 C-8)."""
        requested = [(p.permission, p.scope) for p in body.permissions]
        return _role_command(
            role_id,
            runner,
            lambda ctx, view: role_admin.replace_permissions(ctx.session, view, requested),
            warnings=True,
        )

    @router.post(
        f"{ROLES}/{{role_id}}/actions/deactivate",
        response_model=AdminRoleDetailOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses={**problem_responses(400, 401, 403, 404, 412, 428), **_ROLE_IN_USE_409},
    )
    def deactivate_role(role_id: UUID, runner: VersionedCommandRunnerDep) -> Response:
        """새 역할 비활성화(`If-Match` 필수). 시스템 역할 4종 409 `SYSTEM_ROLE_PROTECTED`, 자신에게 배정된 역할 409
        `SELF_CHANGE_FORBIDDEN`, 이미 꺼짐 409 `INVALID_STATE_TRANSITION`, 활성 구성원에게 배정됨 409 `ROLE_IN_USE`
        (+ `assignedCount`, 먼저 그 사용자들의 역할을 바꾼다). 꺼진 역할은 배정할 수 없고 권한도 주지 않는다."""
        return _role_command(
            role_id, runner, lambda ctx, view: role_admin.deactivate(ctx.session, view)
        )

    @router.post(
        f"{ROLES}/{{role_id}}/actions/reactivate",
        response_model=AdminRoleDetailOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 428),
    )
    def reactivate_role(role_id: UUID, runner: VersionedCommandRunnerDep) -> Response:
        """꺼진 새 역할 다시 켜기(`If-Match` 필수). 시스템 역할 4종 409 `SYSTEM_ROLE_PROTECTED`, 자신에게 배정된
        역할 409 `SELF_CHANGE_FORBIDDEN`, 이미 사용 중 409 `INVALID_STATE_TRANSITION`."""
        return _role_command(
            role_id, runner, lambda ctx, view: role_admin.reactivate(ctx.session, view)
        )

    @router.post(
        f"{ROLES}/{{role_id}}/actions/restore-defaults",
        response_model=AdminRoleChangeOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 428),
    )
    def restore_role_defaults(role_id: UUID, runner: VersionedCommandRunnerDep) -> Response:
        """시스템 역할(운영 관리자 제외)의 권한을 시드 기본값으로 되돌리기(`If-Match` 필수). 운영 관리자 409
        `SYSTEM_ROLE_PROTECTED`, 자신에게 배정된 역할 409 `SELF_CHANGE_FORBIDDEN`, 새 역할 409
        `INVALID_STATE_TRANSITION`(기본값 없음). 이미 기본값이면 200, version·감사 그대로.
        응답에 담당자 경고 `ownershipWarnings`·`ownershipWarningsTotal`(v1.0.36, 권한 교체와 같은 계산)."""
        return _role_command(
            role_id,
            runner,
            lambda ctx, view: role_admin.restore_defaults(ctx.session, view),
            warnings=True,
        )

    @router.get(
        USERS, response_model=AdminUserPage, responses=problem_responses(400, 401, 403, 422)
    )
    def list_users(
        _auth: Annotated[Authorization, Depends(USER_MANAGE)],
        uow: UnitOfWorkDep,
        q: Annotated[
            str | None, Query(max_length=100, description="이메일·표시명 부분 일치")
        ] = None,
        status: Annotated[admin_users.StatusFilter | None, Query()] = None,
        role: Annotated[str | None, Query(max_length=50, description="역할 코드")] = None,
        sort: Annotated[
            str,
            Query(
                description="정렬 키 하나: `displayName`(기본)·`email`·`createdAt`. "
                "허용 밖은 400 INVALID_SORT.",
            ),
        ] = "displayName",
        page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
        page_size: Annotated[int, Query(alias="pageSize", ge=1)] = 50,
    ) -> AdminUserPage:
        """구성원 목록(필터·정렬·페이지는 서버 메모리에서). `sort`: `displayName`(기본)·`email`·`createdAt`."""
        if page_size > 200:  # api §4: 상한 초과는 잘라내지 않고 400
            raise ApiError(
                400, "PAGE_SIZE_EXCEEDED", "Bad Request", detail="pageSize는 200 이하여야 합니다."
            )

        sort_key = cast(
            admin_users.UserSort,
            parse_sort_choice(sort, get_args(admin_users.UserSort), "displayName"),
        )

        def fn(s: Session) -> AdminUserPage:
            rows, total = admin_users.list_users(
                s,
                company_id=_auth.company_id,
                q=q,
                status=status,
                role=role,
                sort=sort_key,
                page=page,
                page_size=page_size,
            )
            return AdminUserPage(
                items=[user_item(r) for r in rows], page=page, page_size=page_size, total=total
            )

        return uow.run(fn)

    @router.get(
        f"{USERS}/{{user_id}}",
        response_model=AdminUserOut,
        responses=problem_responses(401, 403, 404),
    )
    def get_user(
        user_id: UUID, auth: Annotated[Authorization, Depends(USER_MANAGE)], uow: UnitOfWorkDep
    ) -> Response:
        def fn(s: Session) -> AdminUserOut:
            row = admin_users.get_row(s, company_id=auth.company_id, user_id=user_id)
            if row is None:
                raise _not_found()
            return user_out(s, auth, row)

        body = uow.run(fn)
        return versioned_response(body, body.version)

    @router.post(
        USERS,
        status_code=201,
        response_model=AdminUserOut,
        dependencies=[Depends(USER_MANAGE.declared)],
        responses=problem_responses(401, 403, 409, 422, 429),
    )
    def create_user(body: UserCreateIn, request: Request, runner: CommandRunnerDep) -> Response:
        """사용자 생성: 관리자가 이메일·표시명·초기 비밀번호·역할을 정한다.

        등록할 수 없는 이메일(같은 기업·다른 기업에서 이미 쓰임 — 응답으로 구분하지 않는다)은 409
        `EMAIL_ALREADY_REGISTERED`("이 이메일로는 등록할 수 없습니다. 이메일을 확인해 주세요."). 관리자 한 명당 1시간에
        거절 10건에 닿으면 그동안의 등록 요청은 조회 전에 429 `RATE_LIMITED`(+ `Retry-After`, v1.0.36 P7 §4).
        생성된 사용자는 첫 로그인에서 비밀번호를 바꿔야 한다.
        """
        limiter: LoginRateLimiter = request.app.state.user_create_reject_limiter
        #: 거절 기록에 쓸 요청 맥락(권한 단계를 지난 뒤에만 채워진다 — 401·403은 세지도 남기지도 않는다)
        seen: dict[str, Any] = {}

        def execute(ctx: CommandContext) -> CommandResult:
            auth = context_authorization(ctx)
            seen.update(now=ctx.now, company_id=ctx.tenant.company_id, actor=ctx.tenant.user_id)
            if "reserved" in seen:  # 같은 요청의 재시도: 앞 시도의 예약을 먼저 돌려준다
                limiter.release(str(ctx.tenant.user_id), seen.pop("reserved"))
            # 한도 판단과 1회 예약을 한 잠금 안에서(동시 요청이 함께 판단을 지나 한도를 넘기지 않게). 예약은 이메일
            # 거절로 끝날 때만 남고 나머지는 아래 `finally`에서 되돌린다
            wait = limiter.hit(str(ctx.tenant.user_id), ctx.now)
            if (
                wait is not None
            ):  # 한도 중에는 이메일을 조회하지 않는다(있는·없는 이메일이 같은 429)
                raise ApiError(
                    429,
                    "RATE_LIMITED",
                    "Too Many Requests",
                    detail="등록 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
                    next_action="RETRY_LATER",
                    headers={"Retry-After": str(wait)},
                )
            seen["reserved"] = ctx.now
            row = admin_users.create_user(
                ctx.session,
                company_id=ctx.tenant.company_id,
                now=ctx.now,
                email=body.email,
                display_name=body.display_name,
                password=body.password.get_secret_value(),
                roles=body.roles,
            )
            return CommandResult(
                user_out(ctx.session, auth, row),
                status=201,
                version=row.membership.version,
                location=f"/api/v1{USERS}/{row.user.id}",
                resource_ref=f"user:{row.user.id}",
            )

        keep = False  # 예약을 거절 1건으로 남길지(이메일 거절일 때만)
        try:
            return runner.run(Command(authorize=USER_MANAGE.authorize, execute=execute))
        except ApiError as error:
            reason = _CREATE_REJECT_REASONS.get(error.code)
            if reason is not None and seen:
                # 등록 트랜잭션이 되돌아간 뒤: 이메일 거절만 세고, 거절·한도 초과 모두 보안 이벤트로 남긴다
                keep = reason is SecurityEventReason.EMAIL_ALREADY_REGISTERED
                auth_service.record_user_create_rejected(
                    request.app.state.database,
                    request.app.state.hooks,
                    request.app.state.settings,
                    now=seen["now"],
                    company_id=seen["company_id"],
                    actor_user_id=seen["actor"],
                    email=body.email,
                    client_ip=client_ip(request),
                    reason=reason,
                )
            raise
        finally:
            # 성공·다른 422·예외로 끝나면 예약을 되돌린다(정상 등록과 다른 실패는 세지 않는다)
            if not keep and "reserved" in seen:
                limiter.release(str(seen["actor"]), seen["reserved"])

    def _user_scope(user_id: UUID, *, also_lock: UUID | None = None) -> Any:
        def scope(ctx: CommandContext) -> None:
            ctx.target = admin_users.lock_row(
                ctx.session, company_id=ctx.tenant.company_id, user_id=user_id, also_lock=also_lock
            )

        return scope

    def _user_command(
        user_id: UUID,
        runner: VersionedCommandRunnerDep,
        permission: Permission,
        run: Any,
        *,
        also_lock: UUID | None = None,
        out: Any = None,
    ) -> Response:
        def execute(ctx: CommandContext) -> CommandResult:
            auth = context_authorization(ctx)
            row = run(ctx, auth)
            body = (
                out(ctx.session, ctx.hooks, auth, row)
                if out is not None
                else user_out(ctx.session, auth, row)
            )
            return CommandResult(body, version=row.membership.version)

        return runner.run(
            Command(
                authorize=permission.authorize,
                scope=_user_scope(user_id, also_lock=also_lock),
                current_version=lambda ctx: ctx.target.membership.version,
                execute=execute,
            )
        )

    @router.patch(
        f"{USERS}/{{user_id}}",
        response_model=AdminUserOut,
        dependencies=[Depends(USER_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 412, 422, 428),
    )
    def update_user(
        user_id: UUID, body: UserPatchIn, runner: VersionedCommandRunnerDep
    ) -> Response:
        """표시명 수정. 상태·역할은 이 경로로 바꾸지 않는다."""
        sent = body.model_fields_set
        if not sent:
            raise admin_users.invalid("", "바꿀 필드를 하나 이상 보내 주세요.")
        if "display_name" in sent and body.display_name is None:
            raise admin_users.invalid("displayName", "비울 수 없는 필드입니다.")

        return _user_command(
            user_id,
            runner,
            USER_MANAGE,
            lambda ctx, auth: admin_users.update_user(
                ctx.session, ctx.target, display_name=body.display_name, now=ctx.now
            ),
        )

    @router.put(
        f"{USERS}/{{user_id}}/roles",
        response_model=AdminUserRolesOut,
        dependencies=[Depends(ROLE_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 409, 412, 422, 428),
    )
    def assign_roles(
        user_id: UUID, body: UserRolesIn, runner: VersionedCommandRunnerDep
    ) -> Response:
        """역할 전체 교체(`iam.assign_roles`). 마지막 활성 관리자의 ADMIN 제거는 409 `LAST_ADMIN_REQUIRED`,
        자기 자신의 역할 변경은 409 `SELF_CHANGE_FORBIDDEN`. 바뀌면 그 사용자의 세션이 모두 무효화된다.
        응답에 담당자 경고 `ownershipWarnings`·`ownershipWarningsTotal`(v1.0.36): 변경 뒤 그 사용자가 읽을 수 없는
        종류의 열린 Lead·영업기회 건수(막지 않고 경고만)."""
        return _user_command(
            user_id,
            runner,
            ROLE_MANAGE,
            lambda ctx, auth: admin_users.assign_roles(
                ctx.session,
                ctx.target,
                actor_user_id=ctx.tenant.user_id,
                roles=body.roles,
                now=ctx.now,
            ),
            out=user_roles_out,
        )

    @router.post(
        f"{USERS}/{{user_id}}/actions/deactivate",
        response_model=AdminUserOut,
        dependencies=[Depends(USER_MANAGE.declared)],
        responses={
            **problem_responses(401, 403, 404, 412, 422, 428),
            **_OPEN_RECORDS_409,
        },
    )
    def deactivate_user(
        user_id: UUID, runner: VersionedCommandRunnerDep, body: UserDeactivateIn | None = None
    ) -> Response:
        """비활성화(세션 즉시 폐기). 검사 순서: 이미 비활성 409 `INVALID_STATE_TRANSITION` → 자기 자신 409
        `SELF_CHANGE_FORBIDDEN` → 마지막 활성 관리자 409 `LAST_ADMIN_REQUIRED` → 열린 소유 레코드가 있는데
        `transferToUserId`가 없으면 409 `OPEN_RECORDS_OWNED`(`openRecords` 종류별 건수, 상한 초과면 `transferLimit`)
        → 이관 대상이 없음·다른 기업·비활성이면 409 `INACTIVE_ASSIGNEE`, 자기 자신·이관 자격 없음이면 422
        (`transferToUserId`·`INVALID_VALUE`) → 같은 트랜잭션에서 이관 + 비활성화. 운영 관리자가 영업 레코드 소유자를
        바꿀 수 있는 유일한 경로다(`*.transfer` 권한·행 범위 검사 없음, 레코드마다 기존 이관 감사)."""
        transfer_to = body.transfer_to_user_id if body is not None else None
        return _user_command(
            user_id,
            runner,
            USER_MANAGE,
            lambda ctx, auth: admin_users.deactivate(
                ctx.session,
                ctx.target,
                actor_user_id=ctx.tenant.user_id,
                now=ctx.now,
                hooks=ctx.hooks,
                transfer_to_user_id=transfer_to,
            ),
            also_lock=transfer_to,
        )

    @router.post(
        f"{USERS}/{{user_id}}/actions/reactivate",
        response_model=AdminUserOut,
        dependencies=[Depends(USER_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 409, 412, 428),
    )
    def reactivate_user(user_id: UUID, runner: VersionedCommandRunnerDep) -> Response:
        """재활성화. 이미 활성이면 409 `INVALID_STATE_TRANSITION`."""
        return _user_command(
            user_id,
            runner,
            USER_MANAGE,
            lambda ctx, auth: admin_users.reactivate(ctx.session, ctx.target, now=ctx.now),
        )

    @router.post(
        f"{USERS}/{{user_id}}/actions/unlock-login",
        status_code=204,
        dependencies=[Depends(USER_MANAGE.declared)],
        responses=problem_responses(401, 403, 404),
    )
    def unlock_login(user_id: UUID, request: Request, runner: CommandRunnerDep) -> Response:
        """로그인 잠금 해제(v1.0.36, P7 §3, 오너 C-5). 그 사용자의 로그인 실패 횟수와 잠금을 지운다. 잠겨 있지
        않아도 204(본문 없음). `If-Match` 없음(버전 있는 자원이 아니다). 검사 순서: 권한 → 같은 기업 구성원(아니면
        404) → 해제. 잠겨 있었으면 보안 이벤트 `ACCOUNT_UNLOCKED`(사유 `MANUAL`, 행위자)를 남긴다.
        비밀번호 변경 화면의 오입력 잠금은 풀지 않는다(로그인 잠금만)."""

        def execute(ctx: CommandContext) -> CommandResult:
            row: admin_users.UserRow = ctx.target
            auth_service.unlock_account(
                ctx.session,
                ctx.hooks,
                user_id=row.user.id,
                now=ctx.now,
                actor_user_id=ctx.tenant.user_id,
                settings=request.app.state.settings,
                company_id=row.membership.company_id,
            )
            return CommandResult(None, status=204)

        return runner.run(
            Command(
                authorize=USER_MANAGE.authorize,
                scope=_user_scope(user_id),
                execute=execute,
            )
        )

    # ============================================================ 기업 설정

    @router.get(COMPANY, response_model=AdminCompanyOut, responses=problem_responses(401, 403))
    def get_company(
        auth: Annotated[Authorization, Depends(COMPANY_MANAGE)], uow: UnitOfWorkDep
    ) -> Response:
        def fn(s: Session) -> AdminCompanyOut:
            return company_out(s, auth, admin_company.get_view(s, company_id=auth.company_id))

        body = uow.run(fn)
        return versioned_response(body, body.version)

    @router.patch(
        COMPANY,
        response_model=AdminCompanyOut,
        dependencies=[Depends(COMPANY_MANAGE.declared)],
        responses=problem_responses(401, 403, 409, 412, 422, 428),
    )
    def update_company(body: CompanyPatchIn, runner: VersionedCommandRunnerDep) -> Response:
        """기업 설정 수정. 기준 통화는 금액 데이터(견적·영업기회)가 있으면 409 `BASE_CURRENCY_LOCKED`."""
        changes = {name: getattr(body, name) for name in body.model_fields_set}

        def execute(ctx: CommandContext) -> CommandResult:
            auth = context_authorization(ctx)
            view = admin_company.update(ctx.session, ctx.hooks, ctx.target, changes)
            return CommandResult(company_out(ctx.session, auth, view), version=view.company.version)

        def scope(ctx: CommandContext) -> None:
            ctx.target = admin_company.lock(ctx.session, company_id=ctx.tenant.company_id)

        return runner.run(
            Command(
                authorize=COMPANY_MANAGE.authorize,
                scope=scope,
                current_version=lambda ctx: ctx.target.version,
                execute=execute,
            )
        )

    # ============================================================ 공통 코드

    @router.get(CODE_SETS, response_model=AdminCodeSetList, responses=problem_responses(401, 403))
    def list_code_sets(
        _auth: Annotated[Authorization, Depends(CODE_MANAGE)], uow: UnitOfWorkDep
    ) -> AdminCodeSetList:
        """코드 그룹(트리). 값 수가 작아 페이지 없음."""

        def fn(s: Session) -> AdminCodeSetList:
            return AdminCodeSetList(
                items=[
                    AdminCodeSetOut(
                        id=cs.id,
                        code=cs.code,
                        name=cs.name,
                        is_system=cs.is_system,
                        value_count=n,
                    )
                    for cs, n in admin_codes.list_sets(s)
                ]
            )

        return uow.run(fn)

    @router.get(
        f"{CODE_SETS}/{{code_set_id}}/values",
        response_model=AdminCodeValueList,
        responses=problem_responses(401, 403, 404),
    )
    def list_code_values(
        code_set_id: UUID, _auth: Annotated[Authorization, Depends(CODE_MANAGE)], uow: UnitOfWorkDep
    ) -> AdminCodeValueList:
        """코드값(비활성 포함, 정렬 순서 → 코드)."""

        def fn(s: Session) -> AdminCodeValueList:
            views = admin_codes.list_values(s, code_set_id)
            if views is None:
                raise _not_found()
            return AdminCodeValueList(items=[code_value_item(v) for v in views])

        return uow.run(fn)

    @router.get(
        f"{CODE_SETS}/{{code_set_id}}/values/{{value_id}}",
        response_model=AdminCodeValueOut,
        responses=problem_responses(401, 403, 404),
    )
    def get_code_value(
        code_set_id: UUID,
        value_id: UUID,
        auth: Annotated[Authorization, Depends(CODE_MANAGE)],
        uow: UnitOfWorkDep,
        request: Request,
    ) -> Response:
        def fn(s: Session) -> AdminCodeValueOut:
            view = admin_codes.get_view(s, code_set_id, value_id)
            if view is None:
                raise _not_found()
            return code_value_out(s, request.app.state.hooks, auth, view)

        body = uow.run(fn)
        return versioned_response(body, body.version)

    @router.post(
        f"{CODE_SETS}/{{code_set_id}}/values",
        status_code=201,
        response_model=AdminCodeValueOut,
        dependencies=[Depends(CODE_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 422),
    )
    def create_code_value(
        code_set_id: UUID, body: CodeValueCreateIn, runner: CommandRunnerDep
    ) -> Response:
        """코드값 추가. 같은 그룹에 같은 코드가 있으면 422."""

        def execute(ctx: CommandContext) -> CommandResult:
            auth = context_authorization(ctx)
            view = admin_codes.create_value(
                ctx.session,
                code_set_id,
                code=body.code,
                label=body.label,
                requires_note=body.requires_note,
                sort_order=body.sort_order,
            )
            return CommandResult(
                code_value_out(ctx.session, ctx.hooks, auth, view),
                status=201,
                version=view.value.version,
                location=f"/api/v1{CODE_SETS}/{code_set_id}/values/{view.value.id}",
                resource_ref=f"code_value:{view.value.id}",
            )

        return runner.run(Command(authorize=CODE_MANAGE.authorize, execute=execute))

    def _value_command(
        code_set_id: UUID, value_id: UUID, runner: VersionedCommandRunnerDep, run: Any
    ) -> Response:
        def scope(ctx: CommandContext) -> None:
            ctx.target = admin_codes.lock_view(ctx.session, code_set_id, value_id)

        def execute(ctx: CommandContext) -> CommandResult:
            auth = context_authorization(ctx)
            result = run(ctx)
            if result is None:  # 삭제
                return CommandResult(None, status=204)
            return CommandResult(
                code_value_out(ctx.session, ctx.hooks, auth, result), version=result.value.version
            )

        return runner.run(
            Command(
                authorize=CODE_MANAGE.authorize,
                scope=scope,
                current_version=lambda ctx: ctx.target.value.version,
                execute=execute,
            )
        )

    @router.patch(
        f"{CODE_SETS}/{{code_set_id}}/values/{{value_id}}",
        response_model=AdminCodeValueOut,
        dependencies=[Depends(CODE_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 409, 412, 422, 428),
    )
    def update_code_value(
        code_set_id: UUID, value_id: UUID, body: CodeValuePatchIn, runner: VersionedCommandRunnerDep
    ) -> Response:
        """표시명·순서·메모 필수·코드 수정. 시스템 그룹의 `code`·`requiresNote` 변경은 409 `SYSTEM_CODE_PROTECTED`."""
        changes = {name: getattr(body, name) for name in body.model_fields_set}
        if not changes:
            raise admin_users.invalid("", "바꿀 필드를 하나 이상 보내 주세요.")
        nulls = [n for n, v in changes.items() if v is None]
        if nulls:
            raise admin_users.invalid(nulls[0], "비울 수 없는 필드입니다.")
        return _value_command(
            code_set_id,
            value_id,
            runner,
            lambda ctx: admin_codes.update_value(ctx.session, ctx.target, changes),
        )

    @router.post(
        f"{CODE_SETS}/{{code_set_id}}/values/{{value_id}}/actions/activate",
        response_model=AdminCodeValueOut,
        dependencies=[Depends(CODE_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 409, 412, 428),
    )
    def activate_code_value(
        code_set_id: UUID, value_id: UUID, runner: VersionedCommandRunnerDep
    ) -> Response:
        return _value_command(
            code_set_id,
            value_id,
            runner,
            lambda ctx: admin_codes.set_active(ctx.session, ctx.target, active=True),
        )

    @router.post(
        f"{CODE_SETS}/{{code_set_id}}/values/{{value_id}}/actions/deactivate",
        response_model=AdminCodeValueOut,
        dependencies=[Depends(CODE_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 409, 412, 428),
    )
    def deactivate_code_value(
        code_set_id: UUID, value_id: UUID, runner: VersionedCommandRunnerDep
    ) -> Response:
        return _value_command(
            code_set_id,
            value_id,
            runner,
            lambda ctx: admin_codes.set_active(ctx.session, ctx.target, active=False),
        )

    @router.delete(
        f"{CODE_SETS}/{{code_set_id}}/values/{{value_id}}",
        status_code=204,
        dependencies=[Depends(CODE_MANAGE.declared)],
        responses=problem_responses(401, 403, 404, 409, 412, 428),
    )
    def delete_code_value(
        code_set_id: UUID, value_id: UUID, runner: VersionedCommandRunnerDep
    ) -> Response:
        """삭제. 시스템 그룹의 값은 409 `SYSTEM_CODE_PROTECTED`, 사용 중인 코드는 409 `CODE_IN_USE`(비활성화만)."""
        return _value_command(
            code_set_id,
            value_id,
            runner,
            lambda ctx: admin_codes.delete_value(ctx.session, ctx.hooks, ctx.target),
        )

    return router
