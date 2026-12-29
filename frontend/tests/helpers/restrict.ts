// 가짜 응답의 Lead·영업기회 연결을 "읽을 수 없음"(P7 §5: 이름·번호 null + restricted)으로 바꾼다
export const RESTRICTED = '접근 권한이 없는 거래';

export function restrict(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(restrict);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const ref = v as Record<string, unknown> | null;
      if (ref && typeof ref === 'object' && !Array.isArray(ref) && typeof ref.id === 'string') {
        if (k === 'lead') return [k, { id: ref.id, companyName: null, restricted: true }];
        if (k === 'opportunity') return [k, { id: ref.id, name: null, opportunityNumber: null, restricted: true }];
        if (k === 'target' && ref.type !== 'ACCOUNT') return [k, { type: ref.type, id: ref.id, label: null, restricted: true }];
      }
      return [k, restrict(v)];
    }),
  );
}

/** 가짜 서버의 Task·활동 응답에만 적용한다(Lead·영업기회 자체의 응답은 그대로) */
export function restrictLinks<S extends { fetch: typeof fetch }>(server: S): S {
  const inner = server.fetch;
  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    const path = new URL(String(input instanceof Request ? input.url : input), 'http://x').pathname;
    if (!/\/(tasks|activities)(\/|$)/.test(path) || res.status === 204 || !res.ok) return res;
    return new Response(JSON.stringify(restrict(await res.json())), { status: res.status, headers: res.headers });
  }) as typeof fetch;
  return server;
}
