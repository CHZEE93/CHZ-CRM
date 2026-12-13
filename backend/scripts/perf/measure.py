#!/usr/bin/env python3
"""PHASE 4 성능 측정: 실제 HTTP(api)로 엔드포인트·변형마다 순차 표본 + 동시 부하의 p50/p95/p99를 잰다.

표준 라이브러리만 쓴다(새 의존성 없음). DB 쪽 요청당 쿼리 수·DB 시간은 `--dsn`을 주면
pg_stat_statements 차이로 함께 기록한다.
자격 증명은 환경 변수(`PERF_DEV_PASSWORD`·`PERF_ADMIN_PASSWORD`)로만 받는다. 사용법은 README.md.
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import http.client
import json
import math
import os
import sys
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any
from urllib.parse import quote, urlsplit

ROLES = {
    "REP": ("PERF_REP_EMAIL", "sales-rep@example.invalid", "PERF_DEV_PASSWORD"),
    "MGR": ("PERF_MGR_EMAIL", "sales-manager@example.invalid", "PERF_DEV_PASSWORD"),
    "INTEG": ("PERF_INTEG_EMAIL", "integration-operator@example.invalid", "PERF_DEV_PASSWORD"),
    "ADMIN": ("PERF_ADMIN_EMAIL", "admin-a@example.invalid", "PERF_ADMIN_PASSWORD"),
}
Q_NONE = "zzzqx9"


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


class Api:
    """세션 하나 = 연결 하나(keep-alive) + 쿠키 + CSRF 토큰. 요청 시간은 요청 전송~본문 끝까지."""

    def __init__(self, base: str) -> None:
        parts = urlsplit(base)
        self.base = base.rstrip("/")
        self.host = parts.hostname or "127.0.0.1"
        self.port = parts.port or 80
        self.conn: http.client.HTTPConnection | None = None
        self.cookie = ""
        self.csrf = ""
        self.user_id = ""
        self.last_error = ""

    def _connection(self) -> http.client.HTTPConnection:
        if self.conn is None:
            self.conn = http.client.HTTPConnection(self.host, self.port, timeout=60)
        return self.conn

    def raw(
        self, method: str, path: str, body: Any = None, headers: dict[str, str] | None = None
    ) -> tuple[int, dict[str, str], bytes, float]:
        hdrs = {"Accept": "application/json", "Origin": self.base}
        if self.cookie:
            hdrs["Cookie"] = self.cookie
        if method not in ("GET", "HEAD") and self.csrf:
            hdrs["X-CSRF-Token"] = self.csrf
        payload: bytes | None = None
        if body is not None:
            payload = json.dumps(body).encode()
            hdrs["Content-Type"] = "application/json"
        hdrs.update(headers or {})
        for attempt in (0, 1):
            conn = self._connection()
            try:
                t0 = time.perf_counter()
                conn.request(method, path, body=payload, headers=hdrs)
                resp = conn.getresponse()
                data = resp.read()
                ms = (time.perf_counter() - t0) * 1000
                if resp.status >= 400:
                    self.last_error = data[:400].decode("utf-8", "replace")
                return resp.status, {k.lower(): v for k, v in resp.getheaders()}, data, ms
            except http.client.HTTPException, OSError:
                conn.close()
                self.conn = None
                if attempt:
                    raise
        raise RuntimeError("unreachable")

    def login(self, email: str, password: str) -> None:
        status, headers, data, _ = self.raw(
            "POST", "/api/v1/auth/login", {"email": email, "password": password}
        )
        if status != 200:
            raise SystemExit(f"로그인 실패 {email}: {status} {data[:200]!r}")
        self.cookie = headers["set-cookie"].split(";", 1)[0]
        body = json.loads(data)
        self.csrf = body["csrfToken"]
        self.user_id = body["user"]["id"]

    def get(self, path: str) -> Any:
        status, _, data, _ = self.raw("GET", path)
        if status != 200:
            raise SystemExit(f"GET {path} → {status} {data[:300]!r}")
        return json.loads(data)


def percentile(sorted_ms: list[float], p: float) -> float:
    """가장 가까운 순위(nearest-rank) 백분위."""
    if not sorted_ms:
        return float("nan")
    rank = max(1, math.ceil(p / 100 * len(sorted_ms)))
    return sorted_ms[rank - 1]


@dataclass
class Variant:
    key: str
    role: str
    group: str
    label: str
    run: Callable[[Api, int], tuple[int, float, int]]  # (api, i) → (HTTP 상태, ms, 응답 바이트)
    conc: bool = False  # 동시 부하 대상
    write: bool = False


def getter(path_of: Callable[[int], str]) -> Callable[[Api, int], tuple[int, float, int]]:
    def run(api: Api, i: int) -> tuple[int, float, int]:
        status, _, data, ms = api.raw("GET", path_of(i))
        return status, ms, len(data)

    return run


def const(path: str) -> Callable[[Api, int], tuple[int, float, int]]:
    return getter(lambda _i: path)


def rotate(pool: list[str], template: str) -> Callable[[Api, int], tuple[int, float, int]]:
    return getter(lambda i: template.format(pool[i % len(pool)]))


class Db:
    """pg_stat_statements 차이로 요청당 쿼리 수·DB 실행 시간을 얻는다(crm_app 역할, 트랜잭션·SET 제외)."""

    SQL = (
        "SELECT coalesce(sum(s.calls), 0)::bigint, coalesce(sum(s.total_exec_time), 0)::float8 "
        "FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid WHERE r.rolname = 'crm_app' "
        "AND s.query !~* '^(begin|commit|rollback|set |select set_config|reset|discard|savepoint|release)'"
    )

    def __init__(self, dsn: str) -> None:
        import psycopg  # 런타임 이미지에 있다(운영 의존성). 없으면 DB 통계만 빠진다.

        self.conn = psycopg.connect(dsn, autocommit=True)

    def snapshot(self) -> tuple[int, float]:
        row = self.conn.execute(self.SQL).fetchone()
        if row is None:
            raise RuntimeError("pg_stat_statements 조회 결과 없음")
        return int(row[0]), float(row[1])


@dataclass
class Result:
    key: str
    role: str
    group: str
    label: str
    n: int
    errors: int
    p50: float
    p95: float
    p99: float
    max: float
    mean: float
    bytes: int
    queries_per_req: float | None = None
    db_ms_per_req: float | None = None
    concurrency: int = 1
    rps: float | None = None
    note: str = ""


def summarize(
    v: Variant, ms: list[float], errors: int, size: int, note: str, conc: int = 1
) -> Result:
    s = sorted(ms)
    return Result(
        v.key,
        v.role,
        v.group,
        v.label,
        len(ms),
        errors,
        percentile(s, 50),
        percentile(s, 95),
        percentile(s, 99),
        s[-1] if s else float("nan"),
        sum(s) / len(s) if s else float("nan"),
        size,
        concurrency=conc,
        note=note,
    )


def run_sequential(v: Variant, api: Api, n: int, warmup: int, db: Db | None) -> Result:
    note = ""
    for i in range(warmup):
        v.run(api, i)
    before = db.snapshot() if db else None
    ms: list[float] = []
    errors = 0
    size = 0
    for i in range(warmup, warmup + n):
        status, t, size = v.run(api, i)
        if 200 <= status < 300:
            ms.append(t)
        else:
            errors += 1
            note = note or f"HTTP {status} {api.last_error}"
    res = summarize(v, ms, errors, size, note)
    if db and before:
        after = db.snapshot()
        done = max(n, 1)
        res.queries_per_req = (after[0] - before[0]) / done
        res.db_ms_per_req = (after[1] - before[1]) / done
    return res


def run_concurrent(v: Variant, apis: list[Api], total: int, warmup: int) -> Result:
    """동시 `len(apis)`명(각자 세션·연결)이 `total`건을 나눠 요청한다. 시간은 요청별 지연."""
    for i in range(warmup):
        v.run(apis[i % len(apis)], i)
    counter = iter(range(warmup, warmup + total))
    lock = threading.Lock()
    ms: list[float] = []
    errors = 0
    note = ""
    size = 0

    def worker(api: Api) -> None:
        nonlocal errors, note, size
        while True:
            with lock:
                i = next(counter, None)
            if i is None:
                return
            status, t, sz = v.run(api, i)
            with lock:
                size = sz
                if 200 <= status < 300:
                    ms.append(t)
                else:
                    errors += 1
                    note = note or f"HTTP {status}"

    t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(apis)) as pool:
        list(pool.map(worker, apis))
    wall = time.perf_counter() - t0
    res = summarize(v, ms, errors, size, note, conc=len(apis))
    res.rps = total / wall if wall > 0 else None
    return res


# ---------------------------------------------------------------- 표본 값(ID 풀) 준비


@dataclass
class Ctx:
    apis: dict[str, Api]
    today: date = field(default_factory=lambda: date(2026, 1, 1))
    asof: datetime = field(default_factory=lambda: datetime(2026, 1, 1, tzinfo=UTC))
    pools: dict[str, list[str]] = field(default_factory=dict)
    vals: dict[str, Any] = field(default_factory=dict)


def ids(items: list[dict[str, Any]], key: str = "id") -> list[str]:
    return [str(x[key]) for x in items]


def deep_page(api: Api, path: str, size: int, back: int = 2) -> int:
    """`path`(쿼리 포함, page 제외)의 마지막에서 `back`번째 쪽 번호."""
    sep = "&" if "?" in path else "?"
    total = int(api.get(f"{path}{sep}pageSize={size}&page=1")["total"])
    return max(1, math.ceil(total / size) - back)


def craft_cursor(real_cursor: str, first_key: str, id_key: str) -> str:
    """실제 nextCursor의 정렬 서명을 그대로 쓰고 키만 뒤쪽 위치로 바꾼다(깊은 cursor)."""
    padded = real_cursor + "=" * (-len(real_cursor) % 4)
    data = json.loads(base64.urlsafe_b64decode(padded))
    data["k"][0] = first_key
    data["k"][-1] = id_key
    raw = json.dumps(data, separators=(",", ":"))
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def prepare(apis: dict[str, Api]) -> Ctx:
    ctx = Ctx(apis)
    rep, mgr, integ, admin = apis["REP"], apis["MGR"], apis["INTEG"], apis["ADMIN"]
    pr = ctx.pools
    # 서버 시각(asOf)으로 "오늘"을 얻는다.
    asof = rep.get("/api/v1/reports/pipeline-summary")["asOf"]
    ctx.asof = datetime.fromisoformat(asof.replace("Z", "+00:00"))
    ctx.today = ctx.asof.date()
    stages = rep.get("/api/v1/pipeline-stages")["items"]
    ctx.vals["stage"] = {s["stageKey"]: s["id"] for s in stages}
    ctx.vals["rep_id"] = rep.user_id
    # 고객
    pr["acc_own"] = ids(
        rep.get(f"/api/v1/accounts?ownerUserId={rep.user_id}&status=ACTIVE&pageSize=100")["items"]
    )
    others = rep.get("/api/v1/accounts?pageSize=100&page=5")["items"]
    pr["acc_summary"] = [str(x["id"]) for x in others if x.get("accessLevel") == "SUMMARY"]
    pr["acc_mgr"] = ids(mgr.get("/api/v1/accounts?pageSize=100&page=7")["items"])
    pr["con_rep"] = ids(rep.get("/api/v1/contacts?pageSize=100")["items"])
    pr["con_mgr"] = ids(mgr.get("/api/v1/contacts?pageSize=100&page=9")["items"])
    pr["lead_rep"] = ids(rep.get("/api/v1/leads?pageSize=100")["items"])
    pr["lead_mgr"] = ids(mgr.get("/api/v1/leads?pageSize=100&page=3")["items"])
    pr["opp_rep"] = ids(rep.get("/api/v1/opportunities?pageSize=100&status=OPEN")["items"])
    pr["opp_mgr"] = ids(mgr.get("/api/v1/opportunities?pageSize=100&page=11")["items"])
    pr["task_rep"] = ids(rep.get("/api/v1/tasks?pageSize=100")["items"])
    pr["task_mgr"] = ids(mgr.get("/api/v1/tasks?pageSize=100&page=4")["items"])
    pr["act_rep"] = ids(rep.get("/api/v1/activities?limit=100")["items"])
    quotes = rep.get("/api/v1/quotations?pageSize=200")["items"]
    pr["quo_rep"] = ids(quotes)
    pr["quo_rev2"] = [str(x["id"]) for x in quotes if int(x["latestRevisionNo"]) >= 2] or pr[
        "quo_rep"
    ]
    ctx.vals["quo_rev_no"] = {str(x["id"]): int(x["latestRevisionNo"]) for x in quotes}
    pr["quo_mgr"] = ids(mgr.get("/api/v1/quotations?pageSize=100&page=5")["items"])
    ctx.vals["quo_mgr_rev_no"] = {
        str(x["id"]): int(x["latestRevisionNo"])
        for x in mgr.get("/api/v1/quotations?pageSize=100&page=5")["items"]
    }
    # 깊은 쪽
    ctx.vals["deep"] = {
        ("REP", "accounts"): deep_page(rep, "/api/v1/accounts", 50),
        ("MGR", "accounts"): deep_page(mgr, "/api/v1/accounts", 50),
        ("REP", "contacts"): deep_page(rep, "/api/v1/contacts", 50),
        ("MGR", "contacts"): deep_page(mgr, "/api/v1/contacts", 50),
        ("REP", "leads"): deep_page(rep, "/api/v1/leads", 50),
        ("MGR", "leads"): deep_page(mgr, "/api/v1/leads", 50),
        ("REP", "opportunities"): deep_page(rep, "/api/v1/opportunities", 50),
        ("MGR", "opportunities"): deep_page(mgr, "/api/v1/opportunities", 50),
        ("REP", "tasks"): deep_page(rep, "/api/v1/tasks", 50),
        ("MGR", "tasks"): deep_page(mgr, "/api/v1/tasks", 50),
        ("REP", "quotations"): deep_page(rep, "/api/v1/quotations", 50),
        ("MGR", "quotations"): deep_page(mgr, "/api/v1/quotations", 50),
    }
    # cursor: 활동·감사는 실제 서명 + 뒤쪽 키, 연동 요청은 끝까지 걸어서 얻는다
    old = (ctx.asof - timedelta(days=450)).isoformat()
    zero = "00000000-0000-0000-0000-000000000000"
    for role, api in (("REP", rep), ("MGR", mgr)):
        first = api.get("/api/v1/activities?limit=50")
        ctx.vals[f"act_cursor_{role}"] = craft_cursor(first["nextCursor"], old, zero)
    first = admin.get("/api/v1/audit-logs?limit=50")
    ctx.vals["aud_cursor"] = craft_cursor(first["nextCursor"], old, zero)
    ctx.vals["aud_entity"] = (first["items"][0]["entityType"], first["items"][0]["entityId"])
    ctx.vals["aud_actor"] = (
        first["items"][0]["actor"]["id"] if first["items"][0].get("actor") else rep.user_id
    )
    cursor, last, pool_req, pool_act = None, None, [], []
    while True:
        page = integ.get(
            f"/api/v1/integration/requests?limit=200{'&cursor=' + cursor if cursor else ''}"
        )
        for x in page["items"]:
            pool_req.append(str(x["id"]))
            if x["status"] == "ACTION_REQUIRED":
                pool_act.append(str(x["id"]))
        last = cursor
        cursor = page.get("nextCursor")
        if not cursor:
            break
        ctx.vals["req_cursor_deep"] = cursor
    pr["req"] = pool_req
    pr["req_action"] = pool_act or pool_req
    ctx.vals.setdefault("req_cursor_deep", last or "")
    pr["user_admin"] = ids(admin.get("/api/v1/admin/users?pageSize=50")["items"])
    return ctx


# ---------------------------------------------------------------- 변형 정의


def rev_path(pool: list[str], rev_no: dict[str, int], i: int) -> str:
    qid = pool[i % len(pool)]
    return f"/api/v1/quotations/{qid}/revisions/{rev_no[qid]}"


def build(ctx: Ctx) -> list[Variant]:
    vs: list[Variant] = []
    pr, vals = ctx.pools, ctx.vals
    deep = vals["deep"]
    stage = vals["stage"]
    to = ctx.today
    frm = to - timedelta(days=90)
    period = f"?from={frm.isoformat()}&to={to.isoformat()}"

    def add(
        key: str,
        role: str,
        group: str,
        label: str,
        run: Callable[[Api, int], tuple[int, float, int]],
        conc: bool = False,
        write: bool = False,
    ) -> None:
        vs.append(Variant(key, role, group, label, run, conc, write))

    def path(key: str, role: str, group: str, label: str, p: str, conc: bool = False) -> None:
        add(key, role, group, label, const(p), conc)

    for role in ("REP", "MGR"):
        r = role.lower()
        # ---- 고객
        a = "/api/v1/accounts"
        path(f"accounts.list.default.{r}", role, "고객 목록", "기본(name 정렬) 1쪽", a, conc=True)
        path(
            f"accounts.list.sort.{r}", role, "고객 목록", "정렬 -updatedAt", f"{a}?sort=-updatedAt"
        )
        path(
            f"accounts.list.filter.{r}",
            role,
            "고객 목록",
            "필터 status=ACTIVE&classification",
            f"{a}?status=ACTIVE&sort=-createdAt",
        )
        path(
            f"accounts.list.deep.{r}",
            role,
            "고객 목록",
            f"깊은 쪽 page={deep[(role, 'accounts')]}",
            f"{a}?page={deep[(role, 'accounts')]}",
            conc=True,
        )
        path(
            f"accounts.search.prefix.{r}",
            role,
            "고객 검색",
            "q 앞부분 '한빛'",
            f"{a}?q={quote('한빛')}",
            conc=True,
        )
        path(
            f"accounts.search.mid.{r}", role, "고객 검색", "q 중간 '솔루'", f"{a}?q={quote('솔루')}"
        )
        path(f"accounts.search.number.{r}", role, "고객 검색", "q 번호 'C-0042'", f"{a}?q=C-0042")
        path(f"accounts.search.none.{r}", role, "고객 검색", "q 결과 없음", f"{a}?q={Q_NONE}")
        # ---- 담당자
        c = "/api/v1/contacts"
        path(f"contacts.list.default.{r}", role, "담당자 목록", "기본 1쪽", c)
        path(
            f"contacts.list.deep.{r}",
            role,
            "담당자 목록",
            f"깊은 쪽 page={deep[(role, 'contacts')]}",
            f"{c}?page={deep[(role, 'contacts')]}",
        )
        path(
            f"contacts.search.mid.{r}",
            role,
            "담당자 검색",
            "q 중간 'contact2.'",
            f"{c}?q=contact2.",
        )
        path(f"contacts.search.none.{r}", role, "담당자 검색", "q 결과 없음", f"{c}?q={Q_NONE}")
        # ---- Lead
        le = "/api/v1/leads"
        path(f"leads.list.default.{r}", role, "Lead 목록", "기본(-createdAt) 1쪽", le)
        path(f"leads.list.filter.{r}", role, "Lead 목록", "필터 status=NEW", f"{le}?status=NEW")
        path(
            f"leads.list.deep.{r}",
            role,
            "Lead 목록",
            f"깊은 쪽 page={deep[(role, 'leads')]}",
            f"{le}?page={deep[(role, 'leads')]}",
        )
        path(
            f"leads.search.prefix.{r}",
            role,
            "Lead 검색",
            "q 앞부분 '한빛'",
            f"{le}?q={quote('한빛')}",
        )
        path(f"leads.search.none.{r}", role, "Lead 검색", "q 결과 없음", f"{le}?q={Q_NONE}")
        # ---- 영업기회
        o = "/api/v1/opportunities"
        path(
            f"opps.list.default.{r}",
            role,
            "영업기회 목록",
            "기본(expectedCloseDate) 1쪽",
            o,
            conc=True,
        )
        path(
            f"opps.list.sort.{r}", role, "영업기회 목록", "정렬 -updatedAt", f"{o}?sort=-updatedAt"
        )
        path(
            f"opps.list.sortamount.{r}",
            role,
            "영업기회 목록",
            "정렬 -expectedAmount",
            f"{o}?sort=-expectedAmount",
        )
        path(
            f"opps.list.kanban.{r}",
            role,
            "영업기회 목록",
            "칸반 단계별 stageId=PROPOSAL&status=OPEN",
            f"{o}?status=OPEN&stageId={stage['PROPOSAL']}&pageSize=100",
            conc=True,
        )
        path(
            f"opps.list.filter.{r}",
            role,
            "영업기회 목록",
            "필터 status=WON&-closedAt",
            f"{o}?status=WON&sort=-closedAt",
        )
        path(
            f"opps.list.deep.{r}",
            role,
            "영업기회 목록",
            f"깊은 쪽 page={deep[(role, 'opportunities')]}",
            f"{o}?page={deep[(role, 'opportunities')]}",
            conc=True,
        )
        path(
            f"opps.search.prefix.{r}",
            role,
            "영업기회 검색",
            "q 앞부분 '한빛'",
            f"{o}?q={quote('한빛')}",
            conc=True,
        )
        path(
            f"opps.search.mid.{r}", role, "영업기회 검색", "q 중간 '증설'", f"{o}?q={quote('증설')}"
        )
        path(
            f"opps.search.number.{r}",
            role,
            "영업기회 검색",
            "q 번호 'O-2026-0042'",
            f"{o}?q=O-2026-0042",
        )
        path(f"opps.search.none.{r}", role, "영업기회 검색", "q 결과 없음", f"{o}?q={Q_NONE}")
        path(
            f"opps.board.summary.{r}",
            role,
            "영업기회 보드",
            "stage-summary(칸반 헤더)",
            f"{o}/stage-summary",
            conc=True,
        )
        # ---- 활동·Task
        ac = "/api/v1/activities"
        path(
            f"activities.list.default.{r}",
            role,
            "활동 목록",
            "기본(-occurredAt) 1쪽(cursor)",
            ac,
            conc=True,
        )
        path(
            f"activities.list.deep.{r}",
            role,
            "활동 목록",
            "cursor 뒤쪽(450일 전)",
            f"{ac}?cursor={vals[f'act_cursor_{role}']}",
        )
        path(
            f"activities.list.type.{r}",
            role,
            "활동 목록",
            "필터 activityType=CALL",
            f"{ac}?activityType=CALL",
        )
        path(
            f"activities.search.mid.{r}",
            role,
            "활동 검색",
            "q 중간 '견적 문의'",
            f"{ac}?q={quote('견적 문의')}",
        )
        path(f"activities.search.none.{r}", role, "활동 검색", "q 결과 없음", f"{ac}?q={Q_NONE}")
        t = "/api/v1/tasks"
        path(f"tasks.list.default.{r}", role, "Task 목록", "기본(dueAt) 1쪽", t)
        path(
            f"tasks.mine.open.{r}",
            role,
            "Task 목록",
            "내 할 일 status=OPEN&ownerUserId=나",
            f"{t}?status=OPEN&ownerUserId={vals['rep_id']}",
            conc=True,
        )
        path(
            f"tasks.mine.overdue.{r}",
            role,
            "Task 목록",
            "내 할 일 dueBucket=OVERDUE",
            f"{t}?status=OPEN&dueBucket=OVERDUE&ownerUserId={vals['rep_id']}",
        )
        path(
            f"tasks.mine.today.{r}",
            role,
            "Task 목록",
            "내 할 일 dueBucket=TODAY",
            f"{t}?status=OPEN&dueBucket=TODAY&ownerUserId={vals['rep_id']}",
        )
        path(
            f"tasks.list.deep.{r}",
            role,
            "Task 목록",
            f"깊은 쪽 page={deep[(role, 'tasks')]}",
            f"{t}?page={deep[(role, 'tasks')]}",
        )
        path(f"tasks.search.mid.{r}", role, "Task 검색", "q 중간 '후속'", f"{t}?q={quote('후속')}")
        path(f"tasks.search.none.{r}", role, "Task 검색", "q 결과 없음", f"{t}?q={Q_NONE}")
        # ---- 견적
        q = "/api/v1/quotations"
        path(f"quotes.list.default.{r}", role, "견적 목록", "기본(-updatedAt) 1쪽", q, conc=True)
        path(
            f"quotes.list.sort.{r}",
            role,
            "견적 목록",
            "정렬 -latestGrandTotal",
            f"{q}?sort=-latestGrandTotal",
        )
        path(f"quotes.list.status.{r}", role, "견적 목록", "필터 status=SENT", f"{q}?status=SENT")
        path(
            f"quotes.list.deep.{r}",
            role,
            "견적 목록",
            f"깊은 쪽 page={deep[(role, 'quotations')]}",
            f"{q}?page={deep[(role, 'quotations')]}",
        )
        path(
            f"quotes.search.number.{r}",
            role,
            "견적 검색",
            "q 번호 'Q-2026-0042'",
            f"{q}?q=Q-2026-0042",
        )
        path(f"quotes.search.none.{r}", role, "견적 검색", "q 결과 없음", f"{q}?q={Q_NONE}")
        path(
            f"quotes.inbox.{r}",
            role,
            "견적 승인함",
            "effectiveStatus=PENDING_APPROVAL (-updatedAt)",
            f"{q}?effectiveStatus=PENDING_APPROVAL",
            conc=True,
        )
        path(
            f"quotes.inbox.submitted.{r}",
            role,
            "견적 승인함",
            "effectiveStatus=PENDING_APPROVAL&sort=submittedAt(상관 서브쿼리)",
            f"{q}?effectiveStatus=PENDING_APPROVAL&sort=submittedAt",
        )
        path(
            f"quotes.inbox.expired.{r}",
            role,
            "견적 승인함",
            "effectiveStatus=EXPIRED(만료 반영 식)",
            f"{q}?effectiveStatus=EXPIRED",
        )
        # ---- 대시보드 4종
        for name, ep, has_period in (
            ("pipeline", "pipeline-summary", True),
            ("close", "close-performance", True),
            ("owner", "owner-performance", True),
            ("quotation", "quotation-summary", False),
        ):
            base = f"/api/v1/reports/{ep}"
            path(
                f"reports.{name}.noperiod.{r}", role, "대시보드", f"{ep} 기간 없음", base, conc=True
            )
            if has_period:
                path(
                    f"reports.{name}.period.{r}",
                    role,
                    "대시보드",
                    f"{ep} 최근 90일",
                    f"{base}{period}",
                    conc=True,
                )
        # ---- 조회(lookup)·공통
        path(
            f"lookups.members.{r}",
            role,
            "조회(lookup)",
            "assignable-members",
            "/api/v1/lookups/assignable-members",
            conc=True,
        )
        path(
            f"lookups.codeset.{r}",
            role,
            "조회(lookup)",
            "code-sets/LEAD_SOURCE/values",
            "/api/v1/lookups/code-sets/LEAD_SOURCE/values",
        )
        path(
            f"lookups.stages.{r}",
            role,
            "조회(lookup)",
            "pipeline-stages",
            "/api/v1/pipeline-stages",
        )
        path(
            f"products.list.{r}",
            role,
            "조회(lookup)",
            "products 목록 q='패키지'",
            f"/api/v1/products?q={quote('패키지')}",
        )
        path(f"auth.me.{r}", role, "공통", "auth/me(화면 진입마다)", "/api/v1/auth/me", conc=True)
        # ---- 상세 (풀 순회)
        if role == "REP":
            add(
                "accounts.detail.full.rep",
                role,
                "고객 상세",
                "본인 고객(FULL, availableActions·relatedCounts)",
                rotate(pr["acc_own"], "/api/v1/accounts/{}"),
                conc=True,
            )
            add(
                "accounts.detail.summary.rep",
                role,
                "고객 상세",
                "타인 고객(SUMMARY 요약 상세)",
                rotate(pr["acc_summary"], "/api/v1/accounts/{}"),
            )
            add(
                "contacts.detail.rep",
                role,
                "담당자 상세",
                "담당자 상세",
                rotate(pr["con_rep"], "/api/v1/contacts/{}"),
            )
            add(
                "leads.detail.rep",
                role,
                "Lead 상세",
                "Lead 상세",
                rotate(pr["lead_rep"], "/api/v1/leads/{}"),
            )
            add(
                "opps.detail.rep",
                role,
                "영업기회 상세",
                "기회 상세(availableActions)",
                rotate(pr["opp_rep"], "/api/v1/opportunities/{}"),
                conc=True,
            )
            add(
                "opps.history.rep",
                role,
                "영업기회 상세",
                "단계 이력",
                rotate(pr["opp_rep"], "/api/v1/opportunities/{}/stage-history"),
            )
            add(
                "tasks.detail.rep",
                role,
                "Task 상세",
                "Task 상세",
                rotate(pr["task_rep"], "/api/v1/tasks/{}"),
            )
            add(
                "activities.detail.rep",
                role,
                "활동 상세",
                "활동 상세",
                rotate(pr["act_rep"], "/api/v1/activities/{}"),
            )
            add(
                "accounts.timeline.rep",
                role,
                "활동 목록",
                "고객별 타임라인 accountId=",
                rotate(pr["acc_own"], "/api/v1/activities?accountId={}"),
                conc=True,
            )
            add(
                "opps.timeline.rep",
                role,
                "활동 목록",
                "기회별 타임라인 opportunityId=",
                rotate(pr["opp_rep"], "/api/v1/activities?opportunityId={}"),
            )
            add(
                "accounts.opptab.rep",
                role,
                "영업기회 목록",
                "고객 상세 기회 탭 accountId=",
                rotate(pr["acc_own"], "/api/v1/opportunities?accountId={}"),
            )
            add(
                "accounts.quotetab.rep",
                role,
                "견적 목록",
                "고객 상세 견적 탭 accountId=",
                rotate(pr["acc_own"], "/api/v1/quotations?accountId={}"),
            )
            add(
                "quotes.detail.rep",
                role,
                "견적 상세",
                "견적 단건",
                rotate(pr["quo_rep"], "/api/v1/quotations/{}"),
                conc=True,
            )
            add(
                "quotes.revisions.rep",
                role,
                "견적 상세",
                "개정 목록(2개 이상)",
                rotate(pr["quo_rev2"], "/api/v1/quotations/{}/revisions"),
            )
            add(
                "quotes.revision.lines.rep",
                role,
                "견적 상세",
                "개정 단건(라인 포함, 최신)",
                getter(lambda i: rev_path(pr["quo_rep"], vals["quo_rev_no"], i)),
                conc=True,
            )
        else:
            add(
                "accounts.detail.full.mgr",
                role,
                "고객 상세",
                "고객 상세(COMPANY)",
                rotate(pr["acc_mgr"], "/api/v1/accounts/{}"),
            )
            add(
                "contacts.detail.mgr",
                role,
                "담당자 상세",
                "담당자 상세",
                rotate(pr["con_mgr"], "/api/v1/contacts/{}"),
            )
            add(
                "leads.detail.mgr",
                role,
                "Lead 상세",
                "Lead 상세",
                rotate(pr["lead_mgr"], "/api/v1/leads/{}"),
            )
            add(
                "opps.detail.mgr",
                role,
                "영업기회 상세",
                "기회 상세",
                rotate(pr["opp_mgr"], "/api/v1/opportunities/{}"),
            )
            add(
                "tasks.detail.mgr",
                role,
                "Task 상세",
                "Task 상세",
                rotate(pr["task_mgr"], "/api/v1/tasks/{}"),
            )
            add(
                "accounts.timeline.mgr",
                role,
                "활동 목록",
                "고객별 타임라인 accountId=",
                rotate(pr["acc_mgr"], "/api/v1/activities?accountId={}"),
            )
            add(
                "quotes.detail.mgr",
                role,
                "견적 상세",
                "견적 단건",
                rotate(pr["quo_mgr"], "/api/v1/quotations/{}"),
            )
            add(
                "quotes.revision.lines.mgr",
                role,
                "견적 상세",
                "개정 단건(라인 포함, 최신)",
                getter(lambda i: rev_path(pr["quo_mgr"], vals["quo_mgr_rev_no"], i)),
            )

    # ---- 연동 운영자
    rq = "/api/v1/integration/requests"
    path(
        "integration.list.default", "INTEG", "연동 요청", "목록 기본(-createdAt) 1쪽", rq, conc=True
    )
    path(
        "integration.list.status",
        "INTEG",
        "연동 요청",
        "필터 status=ACTION_REQUIRED",
        f"{rq}?status=ACTION_REQUIRED",
        conc=True,
    )
    path(
        "integration.list.deep",
        "INTEG",
        "연동 요청",
        "cursor 뒤쪽(끝 쪽)",
        f"{rq}?limit=200&cursor={vals['req_cursor_deep']}",
    )
    path(
        "integration.search.number",
        "INTEG",
        "연동 요청",
        "q 견적번호 'Q-2026-0042' (JSON ILIKE)",
        f"{rq}?q=Q-2026-0042",
    )
    path(
        "integration.search.name",
        "INTEG",
        "연동 요청",
        "q 고객명 '한빛' (JSON ILIKE)",
        f"{rq}?q={quote('한빛')}",
    )
    path("integration.search.none", "INTEG", "연동 요청", "q 결과 없음", f"{rq}?q={Q_NONE}")
    path("integration.summary", "INTEG", "연동 요청", "summary", f"{rq}/summary", conc=True)
    path(
        "integration.summary.q",
        "INTEG",
        "연동 요청",
        "summary q='한빛'",
        f"{rq}/summary?q={quote('한빛')}",
    )
    add(
        "integration.detail",
        "INTEG",
        "연동 요청",
        "상세(시도 이력·매핑·availableActions)",
        rotate(pr["req"], rq + "/{}"),
        conc=True,
    )
    add(
        "integration.detail.action",
        "INTEG",
        "연동 요청",
        "상세 ACTION_REQUIRED",
        rotate(pr["req_action"], rq + "/{}"),
    )

    # ---- 관리자: 감사·사용자
    au = "/api/v1/audit-logs"
    et, eid = vals["aud_entity"]
    path("audit.list.default", "ADMIN", "감사 기록", "기본(-occurredAt) 1쪽(cursor)", au, conc=True)
    path(
        "audit.list.entity",
        "ADMIN",
        "감사 기록",
        "필터 entityType+entityId",
        f"{au}?entityType={et}&entityId={eid}",
    )
    path(
        "audit.list.action",
        "ADMIN",
        "감사 기록",
        "필터 action=opportunity.update",
        f"{au}?action=opportunity.update",
    )
    path(
        "audit.list.range",
        "ADMIN",
        "감사 기록",
        "필터 occurredAt 최근 7일",
        f"{au}?occurredAt[gte]={quote((ctx.asof - timedelta(days=7)).isoformat())}",
    )
    path(
        "audit.list.actor",
        "ADMIN",
        "감사 기록",
        "필터 actorUserId",
        f"{au}?actorUserId={vals['aud_actor']}",
    )
    path(
        "audit.list.deep",
        "ADMIN",
        "감사 기록",
        "cursor 뒤쪽(450일 전)",
        f"{au}?cursor={vals['aud_cursor']}",
        conc=True,
    )
    path(
        "audit.list.deepaction",
        "ADMIN",
        "감사 기록",
        "cursor 뒤쪽 + action 필터",
        f"{au}?action=account.create&cursor={vals['aud_cursor']}",
    )
    path("admin.users.list", "ADMIN", "사용자(관리)", "목록 기본", "/api/v1/admin/users", conc=True)
    path(
        "admin.users.search",
        "ADMIN",
        "사용자(관리)",
        "q 'perf-rep-a-1'",
        "/api/v1/admin/users?q=perf-rep-a-1",
    )
    add(
        "admin.users.detail",
        "ADMIN",
        "사용자(관리)",
        "상세",
        rotate(pr["user_admin"], "/api/v1/admin/users/{}"),
    )

    # ---- 쓰기 대표 3개(+calculate): p95만 참고
    unique = uuid.uuid4().hex[:8]

    def create_account(api: Api, i: int) -> tuple[int, float, int]:
        body = {"name": f"성능측정 신규고객 {unique}-{api.user_id[-4:]}-{i}"}
        status, _, data, ms = api.raw("POST", "/api/v1/accounts", body)
        return status, ms, len(data)

    add("write.account.create", "REP", "쓰기(참고)", "고객 생성", create_account, write=True)

    open_q: list[tuple[str, int]] = []

    def load_open() -> None:
        for pg in (1, 2, 3):
            page = ctx.apis["REP"].get(f"/api/v1/opportunities?status=OPEN&pageSize=200&page={pg}")
            open_q.extend((str(x["id"]), int(x["version"])) for x in page["items"])

    def change_stage(api: Api, i: int) -> tuple[int, float, int]:
        if not open_q:
            load_open()
        oid, ver = open_q[i % len(open_q)]
        _, hdr, cur, _ = api.raw("GET", f"/api/v1/opportunities/{oid}")
        etag = hdr.get("etag", f'"{ver}"')
        now_stage = json.loads(cur)["stage"]["id"]
        target = stage["NEGOTIATION"] if now_stage == stage["PROPOSAL"] else stage["PROPOSAL"]
        status, _, data, ms = api.raw(
            "POST",
            f"/api/v1/opportunities/{oid}/actions/change-stage",
            {"stageId": target, "reason": "성능 측정"},
            {"If-Match": etag},
        )
        return status, ms, len(data)

    add(
        "write.opportunity.change_stage",
        "REP",
        "쓰기(참고)",
        "영업기회 단계 변경(진행 단계 간 이동)",
        change_stage,
        write=True,
    )

    drafts: list[str] = []

    def product_pool() -> list[str]:
        if "prod" not in pr:
            pr["prod"] = ids(ctx.apis["REP"].get("/api/v1/products?pageSize=50")["items"])
        return pr["prod"]

    dead: set[str] = set()  # 종결 기회에 달린 초안(409)은 건너뛴다 — 시드 분포상 존재하는 정상 거부

    def save_lines(api: Api, i: int) -> tuple[int, float, int]:
        if not drafts:
            page = ctx.apis["REP"].get("/api/v1/quotations?status=DRAFT&pageSize=100")
            drafts.extend(str(x["id"]) for x in page["items"])
        products = product_pool()
        status, ms, size = 0, 0.0, 0
        for step in range(len(drafts)):
            qid = drafts[(i + step) % len(drafts)]
            if qid in dead:
                continue
            _, _, data0, _ = api.raw("GET", f"/api/v1/quotations/{qid}")
            rev_no = json.loads(data0)["latestRevisionNo"]
            _, hdr, data, _ = api.raw("GET", f"/api/v1/quotations/{qid}/revisions/{rev_no}")
            rev = json.loads(data)
            lines = [
                {
                    "productId": products[(i + k) % len(products)],
                    "quantity": str(1 + (i + k) % 9) + ".0000",
                    "unitPrice": "100000.0000",
                    "discountRate": "5.00",
                }
                for k in range(6)
            ]
            etag = hdr.get("etag", f'"{rev.get("version", 1)}"')
            path = f"/api/v1/quotations/{qid}/revisions/{rev_no}/lines"
            status, _, out, ms = api.raw("PUT", path, {"lines": lines}, {"If-Match": etag})
            size = len(out)
            if status == 409:
                dead.add(qid)
                continue
            break
        return status, ms, size

    add(
        "write.quotation.save_lines",
        "REP",
        "쓰기(참고)",
        "견적 저장(라인 6행 교체·서버 금액 계산)",
        save_lines,
        write=True,
    )

    def calc(api: Api, i: int) -> tuple[int, float, int]:
        products = product_pool()
        lines = [
            {
                "productId": products[(i + k) % len(products)],
                "quantity": "3.0000",
                "unitPrice": "123450.0000",
                "discountRate": "7.50",
            }
            for k in range(6)
        ]
        status, _, data, ms = api.raw("POST", "/api/v1/quotations/calculate", {"lines": lines})
        return status, ms, len(data)

    add(
        "write.quotation.calculate",
        "REP",
        "쓰기(참고)",
        "견적 금액 미리보기(calculate, 저장 없음)",
        calc,
        write=True,
    )
    return vs


# ---------------------------------------------------------------- 격리 확인(기업 B)


def isolation_check(base: str, a_ctx: Ctx) -> list[str]:
    """기업 B 사용자가 A의 ID를 못 보고, 목록 건수가 B 몫인지 확인한다. 결과 문장 목록."""
    out: list[str] = []
    email = os.environ.get("PERF_B_REP_EMAIL", "sales-rep-b@example.invalid")
    mgr_email = os.environ.get("PERF_B_MGR_EMAIL", "sales-manager-b@example.invalid")
    pw = os.environ["PERF_DEV_PASSWORD"]
    for label, em in (("B 영업 담당자", email), ("B 영업 관리자", mgr_email)):
        api = Api(base)
        api.login(em, pw)
        leaks = 0
        probes = [
            ("accounts", a_ctx.pools["acc_mgr"]),
            ("opportunities", a_ctx.pools["opp_mgr"]),
            ("quotations", a_ctx.pools["quo_mgr"]),
        ]
        for res, pool in probes:
            for i in pool[:20]:
                status, _, _, _ = api.raw("GET", f"/api/v1/{res}/{i}")
                if status != 404:
                    leaks += 1
        totals = {
            "accounts": api.get("/api/v1/accounts?pageSize=1")["total"],
            "opportunities": api.get("/api/v1/opportunities?pageSize=1")["total"],
        }
        out.append(f"{label}: A 기업 ID 60건 조회 중 404가 아닌 것 {leaks}건, 목록 total={totals}")
    return out


# ---------------------------------------------------------------- 진입점


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--base", default=os.environ.get("PERF_BASE", "http://api:8000"))
    ap.add_argument("--n", type=int, default=200, help="순차 표본 수(워밍업 제외)")
    ap.add_argument("--warmup", type=int, default=20)
    ap.add_argument(
        "--conc", default="10,25", help="동시 사용자 수 목록(쉼표). 빈 문자열이면 동시 측정 생략"
    )
    ap.add_argument("--conc-n", type=int, default=300, help="동시 측정 요청 수(변형당)")
    ap.add_argument("--only", default="", help="키에 이 문자열이 들어간 변형만(쉼표 구분 가능)")
    ap.add_argument("--skip-writes", action="store_true")
    ap.add_argument(
        "--dsn",
        default=os.environ.get("PERF_DSN", ""),
        help="pg_stat_statements 조회용 DSN(관리자)",
    )
    ap.add_argument("--out", default="")
    ap.add_argument("--isolation", action="store_true", help="기업 B 격리 확인도 수행")
    args = ap.parse_args()

    apis: dict[str, Api] = {}
    for role, (email_env, email_default, pw_env) in ROLES.items():
        api = Api(args.base)
        api.login(os.environ.get(email_env, email_default), os.environ[pw_env])
        apis[role] = api
    log("로그인 완료, 표본 값 준비 중…")
    ctx = prepare(apis)
    variants = build(ctx)
    if args.only:
        keys = [k for k in args.only.split(",") if k]
        variants = [v for v in variants if any(k in v.key for k in keys)]
    if args.skip_writes:
        variants = [v for v in variants if not v.write]
    db = Db(args.dsn) if args.dsn else None

    results: list[Result] = []
    log(f"순차 측정 {len(variants)}개 변형 × (워밍업 {args.warmup} + 표본 {args.n})")
    for v in variants:
        # 유휴 30분 만료를 피하려고 변형마다 새로 로그인한다(로그인 시간은 측정에 포함하지 않는다)
        email_env, email_default, pw_env = ROLES[v.role]
        apis[v.role].login(os.environ.get(email_env, email_default), os.environ[pw_env])
        res = run_sequential(v, apis[v.role], args.n, args.warmup, db)
        results.append(res)
        log(
            f"{v.key:45s} p50={res.p50:7.1f} p95={res.p95:7.1f} p99={res.p99:7.1f} "
            f"max={res.max:7.1f} err={res.errors} q/req={res.queries_per_req}"
        )

    conc_levels = [int(x) for x in args.conc.split(",") if x]
    sessions: dict[tuple[str, int], list[Api]] = {}
    for level in conc_levels:
        targets = [v for v in variants if v.conc and not v.write]
        log(f"동시 {level} 측정 {len(targets)}개 변형 × {args.conc_n}건")
        for v in targets:
            key = (v.role, level)
            if key not in sessions:
                pool: list[Api] = []
                for _ in range(level):
                    api = Api(args.base)
                    email_env, email_default, pw_env = ROLES[v.role]
                    api.login(os.environ.get(email_env, email_default), os.environ[pw_env])
                    pool.append(api)
                sessions[key] = pool
            res = run_concurrent(v, sessions[key], args.conc_n, 10)
            results.append(res)
            log(
                f"[c={level}] {v.key:40s} p50={res.p50:7.1f} p95={res.p95:7.1f} "
                f"p99={res.p99:7.1f} rps={res.rps:.1f} err={res.errors}"
            )

    iso: list[str] = []
    if args.isolation:
        iso = isolation_check(args.base, ctx)
        for line in iso:
            log(line)

    payload = {
        "asOf": ctx.asof.isoformat(),
        "n": args.n,
        "warmup": args.warmup,
        "concN": args.conc_n,
        "isolation": iso,
        "results": [
            {
                k: (None if isinstance(x, float) and math.isnan(x) else x)
                for k, x in r.__dict__.items()
            }
            for r in results
        ],
    }
    text = json.dumps(payload, ensure_ascii=False, indent=1, default=str)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
