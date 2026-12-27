"""역할·권한 모델 (F-05, data-model §3.1 `role`·`role_permission`·`membership_role`).

세 테이블 모두 기업 테이블(`CompanyScoped`, RLS). 기업 생성 시드가 기본 역할 4종과 권한표를 복사한다
(`application.rbac_admin.seed_company_roles`, 원천은 `domain.rbac`).

- `role_permission.scope`: OWN·COMPANY만(CHECK). TEAM은 P1 — P1에서 CHECK를 넓힌다(forward-only).
- `role_permission.access_level`: FULL·SUMMARY (설계 이탈 — data-model ERD에 없는 컬럼. api-conventions §3.2의
  `S`(COMPANY 요약)·`O + S` 칸을 표현한다).
- `membership_role (company_id, membership_id)` → `company_membership(company_id, id)` 복합 FK: 다른 기업
  membership에 역할을 붙일 수 없다. 이를 위해 `company_membership`에 `UNIQUE(company_id, id)`를 더했다(0011).
- 런타임 역할 `crm_app`은 `role`(INSERT·UPDATE)·`role_permission`(INSERT·UPDATE·DELETE)을 쓴다(P6 0023, 이전엔 읽기만).
  `role` DELETE와 `crm_worker`의 쓰기는 없다.
  `membership_role`은 역할 배정(`rbac_admin.assign_roles`)이 쓴다.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Index,
    String,
    UniqueConstraint,
    Uuid,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from chz_crm.shared.db import Base
from chz_crm.shared.model import CompanyScoped, Versioned, company_fk


class Role(CompanyScoped, Versioned, Base):
    __tablename__ = "role"
    __company_table_args__ = (
        UniqueConstraint("company_id", "code"),
        UniqueConstraint("company_id", "name"),
        CheckConstraint("NOT is_system OR is_active", name="system_role_active"),
    )

    #: 시스템 역할 4종(`ADMIN`·`SALES_MANAGER`·`SALES_REP`·`INTEGRATION_OPERATOR`, domain.rbac.RoleCode)
    #: 또는 새 역할 `CUSTOM_<n>`(P6). 코드는 문자열이다 — `RoleCode`는 시드·ADMIN 판정용으로만 쓴다.
    code: Mapped[str] = mapped_column(String(50), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    #: 기본 역할(시드). 새 역할(P6)은 false
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    #: 꺼진 역할은 배정할 수 없고 권한도 주지 않는다(P6). 시스템 역할은 항상 활성(CHECK)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )


#: 역할 이름 대소문자 무시 유일(0025). 0023의 `UNIQUE(company_id, name)`도 그대로 있다
Index("uq_role_company_id_lower_name", Role.company_id, func.lower(Role.name), unique=True)


class RolePermission(CompanyScoped, Base):
    __tablename__ = "role_permission"
    __company_table_args__ = (
        company_fk("role_id", "role"),
        UniqueConstraint("company_id", "role_id", "permission", "scope"),
        CheckConstraint("scope IN ('OWN', 'COMPANY')", name="scope"),
        CheckConstraint("access_level IN ('FULL', 'SUMMARY')", name="access_level"),
    )

    role_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    #: `<resource>.<action>` (domain.rbac.PERMISSIONS)
    permission: Mapped[str] = mapped_column(String(100), nullable=False)
    scope: Mapped[str] = mapped_column(String(10), nullable=False)
    access_level: Mapped[str] = mapped_column(String(10), nullable=False, default="FULL")


class MembershipRole(CompanyScoped, Base):
    __tablename__ = "membership_role"
    __company_table_args__ = (
        company_fk("membership_id", "company_membership"),
        company_fk("role_id", "role"),
        UniqueConstraint("company_id", "membership_id", "role_id"),
    )

    membership_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    role_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
