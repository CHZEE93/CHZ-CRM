#!/usr/bin/env python3
"""measure.py 결과 JSON → 보고서용 마크다운 표(순차·동시). 사용: python summarize.py results.json > tables.md"""

from __future__ import annotations

import json
import sys
from typing import Any

WARN_MS = 1000.0
FAIL_MS = 2000.0
N_PLUS_ONE_QUERIES = 30.0  # 요청당 쿼리 수가 이 값을 넘으면 N+1 의심으로 표시


def verdict(p95: float, errors: int, n: int) -> str:
    if n == 0:
        return "측정 실패"
    if p95 > FAIL_MS:
        return "FAIL"
    if p95 > WARN_MS:
        return "주의"
    return "통과" if errors == 0 else "통과(오류 있음)"


def fmt(v: Any) -> str:
    return "-" if v is None else (f"{v:.0f}" if isinstance(v, float) and v >= 100 else f"{v:.1f}")


def main() -> int:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    rows = data["results"]
    seq = [r for r in rows if r["concurrency"] == 1]
    levels = sorted({r["concurrency"] for r in rows if r["concurrency"] > 1})
    print(f"### 순차 (표본 {data['n']}회, 워밍업 {data['warmup']}회) — 단위 ms\n")
    print("| 그룹 | 변형 | 역할 | p50 | p95 | p99 | max | 쿼리/요청 | DB ms/요청 | 응답 B | 판정 |")
    print("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|")
    for r in seq:
        v = verdict(r["p95"], r["errors"], r["n"])
        q = r["queries_per_req"]
        flag = " ⚠N+1?" if q is not None and q > N_PLUS_ONE_QUERIES else ""
        err = f" (오류 {r['errors']}: {r['note'][:60]})" if r["errors"] else ""
        print(
            f"| {r['group']} | {r['label']} | {r['role']} | {fmt(r['p50'])} | {fmt(r['p95'])} | {fmt(r['p99'])} | "
            f"{fmt(r['max'])} | {fmt(q)}{flag} | {fmt(r['db_ms_per_req'])} | {r['bytes']} | {v}{err} |"
        )
    for level in levels:
        print(f"\n### 동시 {level}명 (변형당 {data['concN']}건) — 단위 ms\n")
        print("| 그룹 | 변형 | 역할 | p50 | p95 | p99 | max | 처리량 rps | 오류 | 판정 |")
        print("|---|---|---|---:|---:|---:|---:|---:|---:|---|")
        for r in rows:
            if r["concurrency"] != level:
                continue
            v = verdict(r["p95"], r["errors"], r["n"])
            print(
                f"| {r['group']} | {r['label']} | {r['role']} | {fmt(r['p50'])} | {fmt(r['p95'])} | {fmt(r['p99'])} | "
                f"{fmt(r['max'])} | {fmt(r['rps'])} | {r['errors']} | {v} |"
            )
    worst = sorted(seq, key=lambda r: -r["p95"])[:10]
    print("\n### 순차 p95 상위 10\n")
    for r in worst:
        print(f"- {r['key']}: p95 {fmt(r['p95'])} ms ({r['label']}, {r['role']})")
    for line in data.get("isolation", []):
        print(f"\n- 격리 확인: {line}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
