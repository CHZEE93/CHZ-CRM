"""같은 IP의 로그인 시도 제한(owner-decisions §6: 분당 20회 초과 → 429 `RATE_LIMITED`)과 관리자별 사용자 등록 거절 제한
(P7 §4·C-6: 1시간 거절 10건 → 429 `RATE_LIMITED`, 거절만 센다 — 판단과 예약을 한 잠금에서 하는 `hit`, 거절이 아니면
`release`로 되돌린다).

프로세스 메모리의 고정 길이 슬라이딩 창이다. 시각은 요청의 업무 시각(Clock)을 받아 테스트에서 옮길 수 있다.
판단(F-04): API 프로세스가 여러 개면 프로세스마다 따로 센다(MVP는 단일 API 프로세스 가정, architecture §1).
여러 인스턴스에서 합산이 필요해지면 저장소를 DB로 옮긴다 — 계정 잠금(연속 실패)은 DB에 있어 영향이 없다.
"""

from __future__ import annotations

import math
import threading
from collections import deque
from datetime import datetime, timedelta

_MAX_TRACKED_KEYS = 10_000


class LoginRateLimiter:
    def __init__(self, *, max_attempts: int, window: timedelta) -> None:
        self.max_attempts = max_attempts
        self.window = window
        self._hits: dict[str, deque[datetime]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, now: datetime) -> int | None:
        """시도 1회를 센다. 허용이면 None, 초과면 다시 시도할 수 있을 때까지의 초(`Retry-After`)."""
        with self._lock:
            wait = self._wait(key, now)
            if wait is None:
                self._add(key, now)
            return wait

    def retry_after(self, key: str, now: datetime) -> int | None:
        """세지 않고 판단만 한다(한도에 닿았으면 남은 초). 거절만 세는 제한(사용자 등록 P7 §4)이 `add`와 함께 쓴다."""
        with self._lock:
            return self._wait(key, now)

    def add(self, key: str, now: datetime) -> None:
        """판단 없이 1회를 센다(거절이 난 뒤)."""
        with self._lock:
            self._add(key, now)

    def release(self, key: str, at: datetime) -> None:
        """`hit`이 `at`에 세운 1회를 되돌린다(예약했지만 세지 않을 결과 — 사용자 등록에서 이메일 거절이 아닌 끝).
        같은 시각의 기록 하나를 지운다. 이미 창 밖으로 빠졌거나 없으면 아무것도 하지 않는다."""
        with self._lock:
            hits = self._hits.get(key)
            if hits and at in hits:
                hits.remove(at)

    def _wait(self, key: str, now: datetime) -> int | None:
        hits = self._hits.get(key)
        if not hits:
            return None
        cutoff = now - self.window
        while hits and hits[0] <= cutoff:
            hits.popleft()
        if len(hits) >= self.max_attempts:
            wait = (hits[0] + self.window - now).total_seconds()
            return max(1, math.ceil(wait))
        return None

    def _add(self, key: str, now: datetime) -> None:
        self._hits.setdefault(key, deque()).append(now)
        if len(self._hits) > _MAX_TRACKED_KEYS:
            self._prune(now - self.window)

    def _prune(self, cutoff: datetime) -> None:
        for key in [k for k, v in self._hits.items() if not v or v[-1] <= cutoff]:
            del self._hits[key]
