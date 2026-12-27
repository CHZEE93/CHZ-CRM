"""파이프라인 단계 관리 규칙 (P6 B-1~B-4·B-8, DE 확정 §D). HTTP·DB를 모르는 순수 규칙.

| 대상 | 허용 | 거부 |
|---|---|---|
| 진행 단계(OPEN) | 추가·이름·견적 발송·순서·비활성화·재활성화 | 열린 기회가 있으면 비활성화 409 `STAGE_IN_USE` |
| 성공·실패(WON·LOST) | 표시명만 | 발송·순서·비활성화·재활성화 409 `STAGE_PROTECTED` |
| 최소 조건(B-4) | — | 활성 진행 단계 0개 409 `OPEN_STAGE_REQUIRED`, 발송 가능 0개 `QUOTE_SEND_STAGE_REQUIRED` |

- 판단은 호출하는 쪽이 `pipeline FOR UPDATE`를 잡은 뒤 **새로 읽은** 단계 전체로 한다(B-7). 이 모듈은 그 값만 본다.
- 표시명은 1~100자(앞뒤 공백 제외), 활성 단계끼리 중복 금지(대소문자 무시) — 422 `label`·`INVALID_VALUE`.
- `availableActions`(api §3.1)도 같은 함수로 만든다 — 규칙은 서버 한 곳에만.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from uuid import UUID

OPEN = "OPEN"

STAGE_PROTECTED = "STAGE_PROTECTED"
STAGE_IN_USE = "STAGE_IN_USE"
OPEN_STAGE_REQUIRED = "OPEN_STAGE_REQUIRED"
QUOTE_SEND_STAGE_REQUIRED = "QUOTE_SEND_STAGE_REQUIRED"
INVALID_STATE_TRANSITION = "INVALID_STATE_TRANSITION"

LABEL_MAX = 100
#: 순서 저장·단계 추가 때 서버가 매기는 간격(진행 단계 10, 20, 30… → 성공 → 실패, B-8)
SORT_STEP = 10
_CUSTOM_KEY = re.compile(r"^CUSTOM_([1-9][0-9]*)$")


@dataclass(frozen=True)
class StageState:
    """판단에 쓰는 단계 값(잠근 뒤 새로 읽은 것)."""

    id: UUID
    stage_key: str
    category: str
    sort_order: int
    allows_quote_send: bool
    is_active: bool
    label: str


class StageRuleViolation(Exception):
    """규칙 위반. `field`가 있으면 422 필드 오류, 없으면 409 `code`."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        field: str | None = None,
        open_opportunity_count: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.field = field
        self.open_opportunity_count = open_opportunity_count


def is_closed(stage: StageState) -> bool:
    return stage.category != OPEN


def ordered(stages: Iterable[StageState]) -> list[StageState]:
    return sorted(stages, key=lambda s: (s.sort_order, s.stage_key))


# ---------------------------------------------------------------- 키·순서


def next_custom_key(existing_keys: Iterable[str]) -> str:
    """`CUSTOM_<그 파이프라인의 최댓값 + 1>`. 단계를 지우지 않으므로 다시 쓰이지 않는다(B-1)."""
    numbers = [int(m.group(1)) for k in existing_keys if (m := _CUSTOM_KEY.match(k))]
    return f"CUSTOM_{max(numbers, default=0) + 1}"


def renumber(open_ids_in_order: Sequence[UUID], closed: Sequence[StageState]) -> dict[UUID, int]:
    """진행 단계를 10, 20, 30…으로, 성공·실패를 그 뒤에(지금 순서대로) 둔다(B-8). 값이 겹치지 않는다."""
    result = {sid: SORT_STEP * (i + 1) for i, sid in enumerate(open_ids_in_order)}
    base = SORT_STEP * len(open_ids_in_order)
    for i, stage in enumerate(ordered(closed)):
        result[stage.id] = base + SORT_STEP * (i + 1)
    return result


def check_order(stages: Sequence[StageState], stage_ids: Sequence[UUID]) -> None:
    """순서 저장 요청: 진행 단계 전체(비활성 포함)를 빠짐·중복 없이. 성공·실패·모르는 id는 422 `stageIds`."""
    open_ids = {s.id for s in stages if not is_closed(s)}
    if len(set(stage_ids)) != len(stage_ids):
        raise StageRuleViolation(
            "INVALID_VALUE", "같은 단계가 두 번 들어 있습니다.", field="stageIds"
        )
    if set(stage_ids) != open_ids:
        raise StageRuleViolation(
            "INVALID_VALUE",
            "진행 단계 전체(사용하지 않는 단계 포함)를 한 번씩 보내 주세요. 성공·실패 단계는 넣지 않습니다.",
            field="stageIds",
        )


# ---------------------------------------------------------------- 표시명


def normalize_label(label: str) -> str:
    return label.strip()


def check_label(stages: Sequence[StageState], label: str, *, stage_id: UUID | None) -> str:
    """표시명 검증 → 저장할 값. `stage_id`는 바꾸는 단계(새 단계면 None). 중복은 **활성** 단계끼리만 본다."""
    value = normalize_label(label)
    if not value:
        raise StageRuleViolation("REQUIRED", "필수 항목입니다.", field="label")
    if len(value) > LABEL_MAX:
        raise StageRuleViolation(
            "TOO_LONG", f"{LABEL_MAX}자까지 입력할 수 있습니다.", field="label"
        )
    if _label_taken(stages, value, except_id=stage_id):
        raise StageRuleViolation(
            "INVALID_VALUE", "같은 이름의 사용 중인 단계가 있습니다.", field="label"
        )
    return value


def _label_taken(stages: Sequence[StageState], value: str, *, except_id: UUID | None) -> bool:
    key = value.casefold()
    return any(
        s.is_active and s.id != except_id and normalize_label(s.label).casefold() == key
        for s in stages
    )


# ---------------------------------------------------------------- 최소 조건 (B-4)


def _minimum_after(
    stages: Sequence[StageState], *, stage_id: UUID, active: bool, allows_quote_send: bool
) -> str | None:
    """`stage_id`를 (active, allows_quote_send)로 바꾼 뒤의 최소 조건 위반 코드. 없으면 None."""
    open_active = [
        (active, allows_quote_send) if s.id == stage_id else (s.is_active, s.allows_quote_send)
        for s in stages
        if not is_closed(s)
    ]
    if not any(a for a, _ in open_active):
        return OPEN_STAGE_REQUIRED
    if not any(a and q for a, q in open_active):
        return QUOTE_SEND_STAGE_REQUIRED
    return None


_MINIMUM_MESSAGES = {
    OPEN_STAGE_REQUIRED: "사용 중인 진행 단계가 하나 이상 있어야 합니다.",
    QUOTE_SEND_STAGE_REQUIRED: "견적을 보낼 수 있는 사용 중인 진행 단계가 하나 이상 있어야 합니다.",
}


# ---------------------------------------------------------------- 행위 판단


def deactivate_block(
    stages: Sequence[StageState], stage: StageState, open_opportunity_count: int
) -> tuple[str, str] | None:
    """비활성화 불가 사유 (코드, 문구). 검사 순서: 보호 → 상태 → 최소 조건 → 사용 중."""
    if is_closed(stage):
        return STAGE_PROTECTED, "성공·실패 단계는 끌 수 없습니다. 표시명만 바꿀 수 있습니다."
    if not stage.is_active:
        return INVALID_STATE_TRANSITION, "이미 사용하지 않는 단계입니다."
    minimum = _minimum_after(
        stages, stage_id=stage.id, active=False, allows_quote_send=stage.allows_quote_send
    )
    if minimum is not None:
        return minimum, _MINIMUM_MESSAGES[minimum]
    if open_opportunity_count > 0:
        return (
            STAGE_IN_USE,
            f"이 단계에 진행 중인 영업기회가 {open_opportunity_count}건 있습니다. "
            "영업 관리자에게 다른 단계로 옮겨 달라고 요청하세요.",
        )
    return None


def reactivate_block(stage: StageState) -> tuple[str, str] | None:
    """재활성화 불가 사유. 표시명 중복(422)은 실제 요청에서만 본다(`check_reactivate`)."""
    if is_closed(stage):
        return STAGE_PROTECTED, "성공·실패 단계는 항상 사용 중입니다."
    if stage.is_active:
        return INVALID_STATE_TRANSITION, "이미 사용 중인 단계입니다."
    return None


def check_deactivate(
    stages: Sequence[StageState], stage: StageState, open_opportunity_count: int
) -> None:
    block = deactivate_block(stages, stage, open_opportunity_count)
    if block is not None:
        code, message = block
        raise StageRuleViolation(
            code,
            message,
            open_opportunity_count=open_opportunity_count if code == STAGE_IN_USE else None,
        )


def check_reactivate(stages: Sequence[StageState], stage: StageState) -> None:
    block = reactivate_block(stage)
    if block is not None:
        raise StageRuleViolation(*block)
    if _label_taken(stages, normalize_label(stage.label), except_id=stage.id):
        raise StageRuleViolation(
            "INVALID_VALUE",
            "같은 이름의 사용 중인 단계가 있습니다. 이 단계의 이름을 바꾼 뒤 다시 사용하세요.",
            field="label",
        )


def check_update(
    stages: Sequence[StageState], stage: StageState, *, allows_quote_send: bool | None
) -> None:
    """수정(PATCH)의 409 규칙: 성공·실패의 발송 변경 보호, 발송 끄기의 최소 조건. 표시명 검증은 `check_label`."""
    if allows_quote_send is None or allows_quote_send == stage.allows_quote_send:
        return
    if is_closed(stage):
        raise StageRuleViolation(
            STAGE_PROTECTED, "성공·실패 단계는 견적 발송 여부를 바꿀 수 없습니다."
        )
    if not allows_quote_send and stage.is_active:
        minimum = _minimum_after(
            stages, stage_id=stage.id, active=stage.is_active, allows_quote_send=False
        )
        if minimum is not None:
            raise StageRuleViolation(minimum, _MINIMUM_MESSAGES[minimum])


#: 단계 `availableActions`의 행위 (권한은 모두 `admin.pipeline.manage` — 조회 자체가 그 권한이다)
STAGE_ACTIONS: tuple[str, ...] = ("update", "deactivate", "reactivate")
