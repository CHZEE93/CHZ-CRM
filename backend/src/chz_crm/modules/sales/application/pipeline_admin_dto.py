"""파이프라인 단계 관리 API 요청·응답 (P6 B-8, api-conventions §3.3). JSON은 camelCase.

- 모든 변경의 `If-Match`·`ETag`는 **`pipeline.version`** 하나다(단계에는 버전이 없다, B-7).
- 변경 응답은 파이프라인 전체(`AdminPipelineOut`)와 새 `ETag`.
- 단계마다 `openOpportunityCount`(기업 전체 열린 기회 수 — 권한 범위와 무관, 기회 이름·담당자는 주지 않는다, B-3)와
  `availableActions`(`update`·`deactivate`·`reactivate`, 사유 코드는 409 코드 그대로, B-8).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from pydantic import Field

from chz_crm.modules.sales.application.opportunity_dto import StageCategory, StageKey
from chz_crm.modules.sales.domain.stage_rules import LABEL_MAX, normalize_label
from chz_crm.shared.api_model import (
    ApiModel,
    ApiRequest,
    AvailableAction,
    VersionedModel,
    raw_text,
)

#: 순서 저장 요청의 단계 수 안전 상한(요청 크기 제한. 실제 검사는 "진행 단계 전체와 같은 집합")
MAX_ORDER_IDS = 500


def _label_errors(data: Mapping[str, Any], *, required: bool) -> list[tuple[str, str, str]]:
    """표시명 길이는 **앞뒤 공백을 자른 뒤** 1~LABEL_MAX자다(스키마는 자르기 전 길이를 보지 않는다).

    다른 필드의 스키마 오류와 한 응답에 모으기 위한 것이고, 스키마를 통과하면 같은 판정을
    `stage_rules.check_label`이 한다(같은 코드·필드).
    """
    if not (required or "label" in data):
        return []
    label = raw_text(data, "label")
    if label is None:
        return []
    value = normalize_label(label)
    if not value:
        return [("label", "REQUIRED", "필수 항목입니다.")]
    if len(value) > LABEL_MAX:
        return [("label", "TOO_LONG", f"{LABEL_MAX}자까지 입력할 수 있습니다.")]
    return []


class AdminPipelineStageOut(ApiModel):
    id: UUID
    stage_key: StageKey
    label: str
    category: StageCategory
    sort_order: int
    #: 진행 단계만 켤 수 있다. 성공·실패는 항상 false
    allows_quote_send: bool
    #: 성공·실패는 항상 true
    is_active: bool
    #: 이 단계에 있는 열린(OPEN) 영업기회 수 — 기업 전체(조회 권한 범위와 무관). 건수만 준다
    open_opportunity_count: int
    #: `update`·`deactivate`·`reactivate`. 불가 사유: `STAGE_PROTECTED`·`STAGE_IN_USE`·`OPEN_STAGE_REQUIRED`·
    #: `QUOTE_SEND_STAGE_REQUIRED`·`INVALID_STATE_TRANSITION`
    available_actions: list[AvailableAction]


class AdminPipelineOut(VersionedModel):
    """`GET /admin/pipeline`과 모든 단계 변경의 응답. `version` = `If-Match`에 쓰는 파이프라인 버전(헤더 `ETag`)."""

    id: UUID
    name: str
    #: 정렬 순(진행 단계 → 성공 → 실패), 비활성 포함
    stages: list[AdminPipelineStageOut]


class StageCreateIn(ApiRequest):
    """진행 단계 추가: `category = OPEN`, 진행 단계의 맨 뒤. 키는 서버가 `CUSTOM_<n>`으로 만든다."""

    @classmethod
    def semantic_errors(cls, data: Mapping[str, Any]) -> list[tuple[str, str, str]]:
        return _label_errors(data, required=True)

    #: 앞뒤 공백을 자른 뒤 1~100자(자른 값으로 저장). 사용 중인 단계와 같은 이름이면 422 `label`·`INVALID_VALUE`
    label: str = Field(min_length=1)
    #: 견적 발송 가능 여부(기본 false)
    allows_quote_send: bool = False


class StagePatchIn(ApiRequest):
    """보낸 필드만 바꾼다(`null` 불가). 성공·실패 단계는 표시명만(발송 변경은 409 `STAGE_PROTECTED`)."""

    @classmethod
    def semantic_errors(cls, data: Mapping[str, Any]) -> list[tuple[str, str, str]]:
        return _label_errors(data, required=False)

    #: 앞뒤 공백을 자른 뒤 1~100자(자른 값으로 저장)
    label: str | None = Field(default=None, min_length=1)
    #: 끄면 그 단계에 있는 기회의 발송만 막힌다. 마지막 발송 가능 단계면 409 `QUOTE_SEND_STAGE_REQUIRED`
    allows_quote_send: bool | None = None


class StageOrderIn(ApiRequest):
    #: 진행 단계 전체(비활성 포함)의 새 순서. 빠짐·중복·성공·실패·모르는 id는 422 `stageIds`·`INVALID_VALUE`
    stage_ids: list[UUID] = Field(min_length=1, max_length=MAX_ORDER_IDS)
