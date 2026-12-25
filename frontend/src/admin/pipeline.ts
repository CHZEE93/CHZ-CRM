/**
 * 파이프라인 단계 관리 도메인 (P6 FE-B1) — 계약: `/api/v1/admin/pipeline`(api-conventions §3.3).
 *
 * 모든 변경의 If-Match = `pipeline.version`(단계에는 버전이 없다)이고, 응답은 파이프라인 전체 + 새 버전이다.
 * 추가·비활성화·재활성화는 새 멱등 키를 가진 `Submission`(응답을 잃었을 때만 같은 키 재전송), 수정(PATCH)·순서(PUT)는
 * 기존 클라이언트 규칙대로 키 없이 If-Match만 보낸다.
 * 무엇을 할 수 있는지는 단계의 `availableActions`와 불가 사유 코드만 본다(화면에 규칙을 복제하지 않는다).
 */
import type { ApiClient, ApiResponse, Submission as PostSubmission } from '../api/client';
import type { AdminPipelineOut, AdminPipelineStageOut, StageCreateIn, StageOrderIn, StagePatchIn } from '../api/generated';
import type { Submission } from '../forms/core';

export type Pipeline = AdminPipelineOut;
export type AdminStage = AdminPipelineStageOut;

export const PIPELINE_PATH = '/admin/pipeline';
const stagePath = (id: string) => `${PIPELINE_PATH}/stages/${encodeURIComponent(id)}`;

export const pipelineQuery = (api: ApiClient) => ({
  queryKey: ['admin/pipeline', 'detail'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<Pipeline>(PIPELINE_PATH, { signal }),
});

export function prepareCreateStage(api: ApiClient, target: Pipeline, body: StageCreateIn): PostSubmission<Pipeline> {
  return api.prepareAction<Pipeline>(`${PIPELINE_PATH}/stages`, target, body);
}

export function preparePatchStage(api: ApiClient, target: Pipeline, stageId: string, body: StagePatchIn): Submission<Pipeline> {
  const send = (): Promise<ApiResponse<Pipeline>> => api.patch<Pipeline>(stagePath(stageId), target, body);
  return { send, resend: send, canResend: false };
}

/** 진행 단계 **전체**(비활성 포함)를 새 순서로 보낸다 */
export function putStageOrder(api: ApiClient, target: Pipeline, body: StageOrderIn): Promise<ApiResponse<Pipeline>> {
  return api.put<Pipeline>(`${PIPELINE_PATH}/stages/order`, target, body);
}

export function prepareStageActive(api: ApiClient, target: Pipeline, stageId: string, active: boolean): PostSubmission<Pipeline> {
  return api.prepareAction<Pipeline>(`${stagePath(stageId)}/actions/${active ? 'reactivate' : 'deactivate'}`, target);
}

/** `from` 자리의 항목을 `to` 자리로 옮긴 새 배열 */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x!);
  return out;
}
