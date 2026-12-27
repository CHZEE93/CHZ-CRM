"""기본 파이프라인·단계 시드 값 (F-08, ADR-007). 가상 데이터. HTTP·DB를 모르는 순수 규칙.

기본 단계 키 5개는 시드 값이고(로직은 `category`·`allows_quote_send`에 건다), 표시명·순서·활성은 관리자가 바꾸는
설정이다(P6 B-1·B-2). 견적 발송은 `allows_quote_send` 단계(제안·협상)에서만 가능하다(DE 화면 규칙 4).
시드는 이미 있는 단계를 고치지 않는다(P6 B-9) — 첫 판 표시명(검증·수주·실주)의 1회 갱신은 마이그레이션 0024가 했다.
"""

from __future__ import annotations

from dataclasses import dataclass

DEFAULT_PIPELINE_NAME = "기본 파이프라인"


@dataclass(frozen=True)
class StageSeed:
    stage_key: str
    label: str
    category: str
    allows_quote_send: bool
    sort_order: int


STAGES: tuple[StageSeed, ...] = (
    StageSeed("QUALIFICATION", "자격 확인", "OPEN", False, 10),
    StageSeed("PROPOSAL", "제안", "OPEN", True, 20),
    StageSeed("NEGOTIATION", "협상", "OPEN", True, 30),
    StageSeed("WON", "성공", "WON", False, 40),
    StageSeed("LOST", "실패", "LOST", False, 50),
)
