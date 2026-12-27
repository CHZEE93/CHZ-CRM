/**
 * TanStack Query 기본 설정·캐시 키·412 재조회 (FE-03b).
 *
 * 캐시 키 규칙(계층 — 앞부분으로 무효화할 수 있게):
 *   [resource]                                    리소스 전체
 *   [resource, 'list']                            그 리소스의 모든 목록
 *   [resource, 'list', [[키, 값], …]]              정규화된 목록 파라미터(list.ts normalizeListParams)
 *   [resource, 'detail', id]                      단건
 *   [resource, 'detail', id, ...sub]              단건의 하위(예: ['quotations','detail',id,'revisions',2])
 * resource는 API 경로의 첫 조각(`accounts`, `quotations`, `admin/users` …).
 *
 * 단건(`'detail'` 키) 재조회가 404·403이면 캐시의 옛 내용을 버린다(screen-spec §10) — 화면은 내용 없이 오류만 받아 없음·권한 없음
 * 안내를 그린다. 그때 저장하지 않은 입력이 있었으면 안내에 그 사실을 덧붙인다(forms/unsaved). 화면마다 따로 처리하지 않는다. 500·네트워크 오류는 보던 내용을 유지한다.
 *
 * 재시도: 조회(query)만, 일시 오류(네트워크·502·503·504)일 때 최대 2번. 변경(mutation)은 재시도하지 않는다.
 */
import { QueryCache, QueryClient, type QueryKey } from '@tanstack/react-query';
import { noteInputLost } from '../forms/unsaved';
import type { ApiClient, ApiResponse } from './client';
import { buildListParams, normalizeListParams, type ListParams } from './list';
import { isApiError, isApiErrorOf, isTransient } from './problem';

export const MAX_QUERY_RETRIES = 2;

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  return isApiError(error) && isTransient(error.problem);
}

/** 대상이 없거나 볼 수 없게 됐다 — 보던 내용도 남기지 않는다 */
export function isGone(error: unknown): boolean {
  return isApiErrorOf(error, 'notFound') || isApiErrorOf(error, 'forbidden');
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.queryKey[1] !== 'detail' || query.state.data === undefined || !isGone(error)) return;
        noteInputLost(); // 이 내용을 고치던 창은 함께 내려간다
        query.setState({ data: undefined, dataUpdatedAt: 0 });
      },
    }),
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 4000),
        staleTime: 15_000,
      },
      mutations: { retry: false },
    },
  });
}

export const queryKeys = {
  all: (resource: string) => [resource] as const,
  lists: (resource: string) => [resource, 'list'] as const,
  list: <Q = undefined>(resource: string, params: ListParams<Q> = {}) =>
    [resource, 'list', normalizeListParams(params)] as const,
  detail: (resource: string, id: string, ...sub: Array<string | number>) => [resource, 'detail', id, ...sub] as const,
};

/** 단건 조회 queryFn (응답 전체 — version·etag·traceId 포함) */
export function detailQuery<T>(api: ApiClient, resource: string, id: string) {
  return {
    queryKey: queryKeys.detail(resource, id),
    queryFn: ({ signal }: { signal: AbortSignal }) => api.get<T>(`/${resource}/${id}`, { signal }),
  };
}

/** 목록 조회 queryFn */
export function listQuery<T, Q = undefined>(api: ApiClient, resource: string, params: ListParams<Q> = {}) {
  return {
    queryKey: queryKeys.list(resource, params),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.get<T>(`/${resource}`, { signal, query: buildListParams(params) }),
  };
}

export interface ConflictRefetch<T> {
  /** 서버가 알려 준 현재 버전(null 가능 — flush 시점 경합) */
  currentVersion: number | null;
  /** 다시 불러온 최신 단건(내 입력과 나란히 보여 줄 값). 캐시에 단건 쿼리가 없으면 undefined */
  latest: ApiResponse<T> | undefined;
}

/**
 * 412 수신 → 해당 리소스 단건을 다시 불러오고 그 목록들을 무효화한다(자동 덮어쓰기 없음, api §7).
 * 412가 아니면 null(호출부가 다른 처리). 화면은 `latest`와 사용자의 입력을 비교해 보여 주고, 사용자가
 * 다시 보낼 때 `latest.data`(새 version)로 새 요청(새 멱등 키)을 만든다.
 *
 * ```ts
 * onError: async (e) => {
 *   const r = await refetchAfterVersionConflict<Account>(qc, e, 'accounts', id);
 *   if (r) showConflictBanner(r.latest);
 * }
 * ```
 */
export async function refetchAfterVersionConflict<T>(
  qc: QueryClient,
  error: unknown,
  resource: string,
  id: string,
): Promise<ConflictRefetch<T> | null> {
  if (!isApiErrorOf(error, 'versionConflict')) return null;
  const key: QueryKey = queryKeys.detail(resource, id);
  await Promise.all([
    qc.refetchQueries({ queryKey: key, exact: true }),
    qc.invalidateQueries({ queryKey: queryKeys.lists(resource) }),
  ]);
  return { currentVersion: error.problem.currentVersion, latest: qc.getQueryData<ApiResponse<T>>(key) };
}
