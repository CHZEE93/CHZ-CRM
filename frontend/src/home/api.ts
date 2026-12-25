/**
 * 홈 요약 (P6, api-conventions §10.1) — `GET /api/v1/home/summary?limit=`. 인증만 필요하고 영역마다 권한이 달라
 * `available: false`(count·items null)인 영역은 화면에서 숨긴다. 날짜·시각은 응답의 `timezone`·`asOfDate` 기준이다.
 *
 * `전체 보기` 주소는 같은 조건의 기존 목록 필터다:
 *   오늘 할 일 = Task 목록 `내 할 일`(기본) + 기한 `오늘`(dueBucket=TODAY, ownerUserId=나, 열린 Task)
 *   지난 할 일 = 같은 목록의 기한 `지연`(dueBucket=OVERDUE)
 *   승인 대기 = 승인함(effectiveStatus=PENDING_APPROVAL 고정) · 조치 필요 = 연동 요청 목록 `조치 필요` 탭(status=ACTION_REQUIRED)
 */
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../api/client';
import type { HomeSummary } from '../api/generated';
import { INTEGRATION_LIST_PATH } from '../integration/api';
import { APPROVAL_LIST_PATH } from '../quotation-flow/ApprovalInboxPage';
import { TASK_LIST_PATH } from '../task/tasks';

export type { HomeSummary };

export const HOME_RESOURCE = 'home/summary';
export const HOME_LIMIT = 5;

export const HOME_LINKS = {
  today: `${TASK_LIST_PATH}?due=today`,
  overdue: `${TASK_LIST_PATH}?due=overdue`,
  pendingApproval: APPROVAL_LIST_PATH,
  actionRequired: `${INTEGRATION_LIST_PATH}?status=ACTION_REQUIRED`,
} as const;

export const taskHref = (id: string) => `${TASK_LIST_PATH}?task=${encodeURIComponent(id)}`;

/** 화면에 들어올 때와 `새로 고침`에서만 읽는다(주기 조회 없음) */
export function useHomeSummary(api: ApiClient) {
  return useQuery({
    queryKey: [HOME_RESOURCE, HOME_LIMIT],
    queryFn: ({ signal }) => api.get<HomeSummary>(`/${HOME_RESOURCE}`, { signal, query: { limit: HOME_LIMIT } }),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}
