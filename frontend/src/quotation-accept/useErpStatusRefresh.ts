/**
 * ERP 요청 상태 자동 갱신 (screen-spec §7.4, P6) — 견적 화면과 영업기회 상세가 같은 훅·같은 규칙을 쓴다.
 *
 * - 끝나지 않은 상태(대기·처리중·재시도 대기 — 자동으로 더 진행된다, integration-contract §5.0)일 때만 다시 조회한다.
 *   성공·조치 필요는 사람이 움직여야 하므로 멈춘다.
 * - 조회는 단건 GET이지만 `integration` 요약만 캐시에 덮어쓴다 — version·ETag·개정·폼 상태는 건드리지 않는다.
 * - 숨은 탭에서는 멈추고, 다시 보이면 한 번 바로 조회한 뒤 이어 간다(간격·상한도 새로 센다).
 * - 간격 3·3·5·5·10·15초 뒤 30초. 보이는 동안 10분이 지나면 멈추고 수동 새로 고침을 안내한다.
 * - 자동으로 보내는 조회(주기·창 복귀)는 배경 요청으로 표시한다(유휴 만료를 늘리지 않는다). 수동 새로 고침의 첫 조회만 표시하지 않는다.
 * - 401·403·404는 바로, 그 밖의 실패는 연속 3번이면 멈춘다. 그 전에는 간격을 늘린다(429는 Retry-After 이상).
 */
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api/client';
import { isApiError } from '../api/problem';
import type { IntegrationSummary } from './api';

export const ERP_LIVE_STATUSES: ReadonlySet<IntegrationSummary['status']> = new Set(['PENDING', 'PROCESSING', 'RETRYABLE_FAILURE']);
export const ERP_POLL_DELAYS_MS = [3000, 3000, 5000, 5000, 10_000, 15_000, 30_000] as const;
export const ERP_POLL_LIMIT_MS = 10 * 60_000;
export const ERP_MAX_FAILURES = 3;

/** 상태가 바뀌었을 때 화면 낭독기에 한 번 알리는 문장(대기 ↔ 처리중 같은 중간 전환은 알리지 않는다) */
const ANNOUNCE: Partial<Record<IntegrationSummary['status'], string>> = {
  SUCCEEDED: 'ERP 요청 상태가 성공으로 바뀌었습니다.',
  ACTION_REQUIRED: 'ERP 요청 상태가 조치 필요로 바뀌었습니다.',
  RETRYABLE_FAILURE: 'ERP 요청 상태가 재시도 대기로 바뀌었습니다.',
};

export type ErpStopReason = 'limit' | 'error';

export interface ErpStatusRefresh {
  /** 자동 확인을 멈춘 이유(끝난 상태·수락 전이면 null) */
  stopped: ErpStopReason | null;
  announcement: string;
  /** 수동 새로 고침: 바로 한 번 조회하고 자동 확인을 다시 시작한다 */
  resume: () => void;
}

interface Options {
  api: ApiClient;
  integration: IntegrationSummary | null | undefined;
  /** 화면이 그리는 단건 캐시 */
  queryKey: QueryKey;
  /** 같은 단건의 API 경로 */
  path: string;
}

type WithIntegration = { data: { integration?: IntegrationSummary | null } };

const same = (a: IntegrationSummary | null | undefined, b: IntegrationSummary | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function useErpStatusRefresh({ api, integration, queryKey, path }: Options): ErpStatusRefresh {
  const qc = useQueryClient();
  const live = !!integration && ERP_LIVE_STATUSES.has(integration.status);
  const [stopped, setStopped] = useState<ErpStopReason | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [run, setRun] = useState(0);
  const manual = useRef(false);
  const latest = useRef({ api, integration, queryKey, path });
  useEffect(() => {
    latest.current = { api, integration, queryKey, path };
  });

  // 어떤 경로로 바뀌든(자동 확인·창 복귀 재조회) 사람이 알아야 하는 상태로 바뀌면 한 번 알린다
  const status = integration?.status ?? null;
  const seen = useRef<{ path: string; status: IntegrationSummary['status'] | null }>({ path, status });
  useEffect(() => {
    const before = seen.current;
    seen.current = { path, status };
    if (before.path !== path) setAnnouncement('');
    else if (before.status && status && before.status !== status) setAnnouncement(ANNOUNCE[status] ?? '');
  }, [path, status]);

  useEffect(() => {
    if (!live) return;
    let done = false; // 정리됐거나 멈춤
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;
    let step = 0;
    let failures = 0;

    const clear = () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      ctrl?.abort();
      ctrl = null;
    };
    const stop = (why: ErpStopReason) => {
      done = true;
      clear();
      setStopped(why);
    };
    const nextDelay = () => ERP_POLL_DELAYS_MS[Math.min(step++, ERP_POLL_DELAYS_MS.length - 1)]!;
    const tick = async (byUser = false) => {
      const mine = new AbortController();
      ctrl = mine;
      const { api: client, queryKey: key, path: url } = latest.current;
      try {
        const res = await client.get<WithIntegration['data']>(url, { signal: mine.signal, background: !byUser });
        if (done || mine.signal.aborted) return;
        failures = 0;
        const next = res.data.integration ?? null;
        const before = qc.getQueryState(key)?.dataUpdatedAt;
        qc.setQueryData<WithIntegration>(key, (old) => (!old || same(old.data.integration, next) ? old : { ...old, data: { ...old.data, integration: next } }), { updatedAt: before });
        if (next && ERP_LIVE_STATUSES.has(next.status)) timer = setTimeout(() => void tick(), nextDelay());
        else clearTimeout(deadline);
      } catch (e) {
        if (done || mine.signal.aborted) return;
        const kind = isApiError(e) ? e.problem.kind : null;
        failures += 1;
        if (kind === 'unauthenticated' || kind === 'forbidden' || kind === 'notFound' || failures >= ERP_MAX_FAILURES) {
          stop('error');
          return;
        }
        const backoff = nextDelay() * 2 ** failures;
        const retryAfter = isApiError(e) && e.problem.kind === 'rateLimited' ? (e.problem.retryAfterSeconds ?? 0) * 1000 : 0;
        timer = setTimeout(() => void tick(), Math.max(backoff, retryAfter));
      }
    };
    /** 보이는 동안의 한 구간 시작 */
    const start = (immediate: boolean, byUser = false) => {
      step = 0;
      failures = 0;
      deadline = setTimeout(() => stop('limit'), ERP_POLL_LIMIT_MS);
      if (immediate) void tick(byUser);
      else timer = setTimeout(() => void tick(), nextDelay());
    };
    const onVisibility = () => {
      if (done) return;
      clear();
      if (!document.hidden) start(true);
    };

    const byUser = manual.current;
    manual.current = false;
    if (!document.hidden) start(byUser, byUser);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      done = true;
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
      setStopped(null);
    };
  }, [live, path, run, qc]);

  const resume = useCallback(() => {
    manual.current = true;
    setRun((n) => n + 1);
  }, []);

  return { stopped: live ? stopped : null, announcement, resume };
}
