/**
 * 다시 읽은 상세의 읽을 수 있는 범위가 전보다 줄었다(QA2-P7-09, screen-spec §10, P6 A-6) — 창과 옛 내용을 내리고, 저장하지 않은 입력이
 * 있었으면 셸의 미저장 줄을 띄운다. 저장을 눌러 거절됐든 저장 없이 다시 읽혔든 같다. 수정 권한만 빠진 것(`availableActions`)은
 * 범위가 준 것이 아니다 — 창과 입력이 남는다. 판정은 서버 응답의 값만 쓴다.
 */
import { useLayoutEffect, useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { noteViewNarrowed } from './unsaved';

type Body = Record<string, unknown>;
const at = (o: Body | null | undefined, key: string) => (o?.[key] ?? null) as Body | null;

/** 응답에 있는 범위 값 세 가지: 접근 수준(고객사·담당자), 연결의 `restricted`(Task), 전환 결과의 `null`(Lead) */
export function isNarrower(prev: Body, next: Body): boolean {
  if (prev.accessLevel === 'FULL' && next.accessLevel === 'SUMMARY') return true;
  if (['lead', 'opportunity'].some((k) => at(prev, k)?.restricted === false && at(next, k)?.restricted === true)) return true;
  const before = at(prev, 'conversion');
  const after = at(next, 'conversion');
  return !!before && !!after && ['account', 'contact', 'opportunity'].some((k) => before[k] != null && after[k] == null);
}

/**
 * 옛 전체 보기에서 읽은 것을 캐시에서 버린다. 대상의 상세는 이미 새 응답으로 바뀌었다. 창이 내려가 구독이 풀린 뒤에 돈다.
 */
export function discardOldViews(qc: QueryClient): void {
  setTimeout(() => {
    qc.removeQueries({ type: 'inactive' });
    void qc.resetQueries({ type: 'active', predicate: (q) => q.queryKey[1] !== 'detail' });
  }, 0);
}

/**
 * 상세를 그리는 곳이 부른다. 같은 대상(`id`)의 범위가 줄면 미저장 입력을 표시하고 `close`로 창을 내린다(화면이 통째로 바뀌는 곳은 생략).
 */
export function useNarrowedView(data: object | undefined, close?: () => void): void {
  const qc = useQueryClient();
  const last = useRef(data as Body | undefined);
  useLayoutEffect(() => {
    const prev = last.current;
    const next = data as Body | undefined;
    if (next) last.current = next;
    if (!prev || !next || prev.id !== next.id || !isNarrower(prev, next)) return;
    noteViewNarrowed(); // 창이 아직 그려져 있다 — 입력을 놓기 전이다
    close?.();
    discardOldViews(qc);
    // 상세가 바뀔 때만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
}
