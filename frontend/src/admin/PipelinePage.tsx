/**
 * 파이프라인 단계 관리 (P6 FE-B1, screen-spec §9.6) — `/admin/pipeline`, 영역 이름 `pipeline-stages`(진행 단계) · `pipeline-closed`(성공·실패).
 *
 *   행          순서 · 표시명 · 견적 발송 · 사용 여부 · 열린 영업기회 · 행위
 *   행위        단계의 `availableActions`대로: `편집`(update) · `비활성화`(deactivate) / `재활성화`(reactivate).
 *               `enabled: false`는 비활성 버튼 + 눌러 보기 전에 보이는 사유 한 줄. 이미 그 상태(`INVALID_STATE_TRANSITION`)인 전환은 그리지 않는다
 *   순서        `⋯`의 `위로 이동`·`아래로 이동`(키보드) 또는 끌어 놓기 — 진행 단계 전체를 바로 저장(PUT). 412면 원래 순서로 돌리고 `최신 내용 불러오기`
 * 성공·실패 단계는 순서 저장 대상이 아니다(계약: `stageIds`는 진행 단계 전체). 화면은 `category`로 묶을 뿐 무엇이 막히는지는 판단하지 않는다.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { useWatch } from 'react-hook-form';
import { Link } from 'react-router';
import type { ApiClient } from '../api/client';
import { describeError } from '../api/errorCatalog';
import { isApiError, isApiErrorOf } from '../api/problem';
import { canAny, PERM } from '../auth/user';
import { useCurrentUser } from '../auth/UserContext';
import { useApi } from '../customer/api';
import { ActionButton, resolveActions, type ActionSpec, type ResolvedAction } from '../detail/actions';
import { CheckboxField, ConfirmDialog, ErrorBanner, ModalForm, TextField, useAppForm, useModalFlow } from '../forms';
import { refreshStageData } from '../opportunity/api';
import { ForbiddenState } from '../pages/states';
import type { FocusTarget } from '../ui/focus';
import { MenuButton } from '../ui/Menu';
import { EmptyContent, ErrorContent, LoadingBox, stateAttrs } from '../ui/states';
import { useToast } from '../ui/toast';
import { useSettleFocus } from '../ui/useSettleFocus';
import { moved, pipelineQuery, prepareCreateStage, preparePatchStage, prepareStageActive, putStageOrder, type AdminStage, type Pipeline } from './pipeline';

export const PIPELINE_TEXT = {
  openTitle: '진행 단계',
  closedTitle: '성공·실패 단계',
  orderHint: '순서는 ⋯ 메뉴나 끌어 놓기로 바꾸며 바로 저장됩니다.',
  closedHint: '표시명만 바꿀 수 있습니다. 영업기회의 상태 표시(성공·실패)는 이름을 바꿔도 그대로입니다.',
  moveOthers: '영업 관리자에게 옮겨 달라고 요청하세요.',
  inUse: (n: number) => `이 단계에 진행 중인 영업기회가 ${n}건 있습니다. 먼저 영업기회를 다른 단계로 옮겨 주세요.`,
  list: '영업기회 목록 보기',
} as const;

const SPECS: readonly ActionSpec[] = [
  { action: 'update', label: '편집', placement: 'secondary' },
  { action: 'deactivate', label: '비활성화', placement: 'secondary', danger: true },
  { action: 'reactivate', label: '재활성화', placement: 'secondary' },
];

/**
 * 그릴 버튼과 사유 줄. 이미 그 상태라 뜻이 없는 전환은 뺀다. 비활성화·재활성화가 둘 다 비활성이고 사유 코드가 같으면
 * 두 버튼을 빼고 사유만 한 번 남긴다. 판단은 서버의 enabled·reasonCode만 쓴다.
 */
function rowActions(s: AdminStage): { actions: ResolvedAction[]; blocked: { key: string; label: string | null; action: ResolvedAction }[] } {
  const available = s.availableActions.filter((a) => !((a.action === 'deactivate' || a.action === 'reactivate') && !a.enabled && a.reasonCode === 'INVALID_STATE_TRANSITION'));
  const all = resolveActions(SPECS, available).secondary;
  const off = all.find((a) => a.action === 'deactivate' && !a.enabled);
  const on = all.find((a) => a.action === 'reactivate' && !a.enabled);
  const same = off && on && off.source?.reasonCode === on.source?.reasonCode ? off : null;
  const actions = same ? all.filter((a) => a.action !== 'deactivate' && a.action !== 'reactivate') : all;
  const blocked = actions.filter((a) => !a.enabled).map((a) => ({ key: a.action, label: a.label as string | null, action: a }));
  if (same) blocked.push({ key: 'toggle', label: null, action: same });
  return { actions, blocked };
}

type Flow = 'create' | 'edit' | 'toggle';

export function PipelinePage() {
  const api = useApi();
  const q = useQuery(pipelineQuery(api));
  const p = q.data?.data;
  if (!p) {
    if (isApiErrorOf(q.error, 'forbidden')) return <ForbiddenState traceId={describeError(q.error).traceId ?? undefined} />;
    return (
      <div className="c-page">
        <section className="p-card" aria-label="파이프라인 단계" {...stateAttrs(q.isError ? 'error' : 'loading', 'pipeline-stages')}>
          {q.isError ? <ErrorContent error={q.error} title="파이프라인 단계를 불러오지 못했습니다." onRetry={() => void q.refetch()} /> : <LoadingBox text="파이프라인 단계를 불러오고 있습니다…" />}
        </section>
      </div>
    );
  }
  return <Loaded api={api} pipeline={p} />;
}

function Loaded({ api, pipeline }: { api: ApiClient; pipeline: Pipeline }) {
  const qc = useQueryClient();
  const toast = useToast();
  const user = useCurrentUser();
  const flow = useModalFlow<Flow>();
  const [targetId, setTargetId] = useState<string | null>(null);
  const target = pipeline.stages.find((s) => s.id === targetId) ?? null;
  const canOpenList = canAny(user, [PERM.opportunityRead]);

  const open = pipeline.stages.filter((s) => s.category === 'OPEN');
  const closed = pipeline.stages.filter((s) => s.category !== 'OPEN');

  /** 변경 응답(파이프라인 전체 + 새 버전)을 화면에 반영하고 다른 화면의 단계 조회를 새로 읽게 한다 */
  const apply = (res: Awaited<ReturnType<typeof putStageOrder>>) => {
    qc.setQueryData(pipelineQuery(api).queryKey, res);
    void refreshStageData(qc);
  };
  const latest = async (): Promise<Pipeline> => (await qc.fetchQuery({ ...pipelineQuery(api), staleTime: 0 })).data;

  // ------------------------------------------------------------ 순서
  const [order, setOrder] = useState<readonly string[] | null>(null); // 저장 중인 순서(낙관적)
  const [orderError, setOrderError] = useState<unknown>(null);
  const saving = useRef(false); // 같은 틱의 두 번째 이동도 막는다
  const refocus = useRef<string | null>(null);
  const dragId = useRef<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const shown = order ? order.map((id) => open.find((s) => s.id === id)).filter((s): s is AdminStage => !!s) : open;

  // 행이 옮겨 그려지며 초점을 잃으면 같은 단계의 `⋯`로 돌려준다
  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    const a = document.activeElement;
    if (!a || a === document.body) document.querySelector<HTMLElement>(`[data-focus-key="move-${id}"]`)?.focus();
    if (!order) refocus.current = null;
  });

  const move = async (stageId: string, to: number) => {
    const from = shown.findIndex((s) => s.id === stageId);
    if (saving.current || from < 0 || to < 0 || to >= shown.length || from === to) return;
    saving.current = true;
    const stageIds = moved(shown.map((s) => s.id), from, to);
    const label = shown[from]!.label;
    refocus.current = stageId;
    setOrder(stageIds);
    setOrderError(null);
    try {
      apply(await putStageOrder(api, pipeline, { stageIds }));
      toast(`'${label}' 단계의 순서를 바꿨습니다.`);
    } catch (e) {
      setOrderError(e); // 원래 순서로 돌아간다. 412·422·네트워크 모두 최신 내용을 불러와 다시 옮긴다(자동 재전송 없음)
    } finally {
      saving.current = false;
      setOrder(null);
    }
  };

  const reloadOrder = () =>
    void latest()
      .then(() => setOrderError(null))
      .catch((e: unknown) => setOrderError(e));

  const dragProps = (s: AdminStage, index: number) => ({
    draggable: !order,
    onDragStart: (e: DragEvent) => {
      dragId.current = s.id;
      e.dataTransfer.setData('text/plain', s.id);
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragOver: (e: DragEvent) => {
      if (!dragId.current || dragId.current === s.id) return;
      e.preventDefault();
      if (over !== s.id) setOver(s.id);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const id = dragId.current;
      dragId.current = null;
      setOver(null);
      if (id) void move(id, index);
    },
    onDragEnd: () => {
      dragId.current = null;
      setOver(null);
    },
    'data-drop': over === s.id ? 'over' : undefined,
  });

  // ------------------------------------------------------------ 비활성화·재활성화
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  // 응답을 잃은 같은 요청을 다시 누르면 같은 멱등 키로 보낸다
  const pending = useRef<{ sig: string; sub: ReturnType<typeof prepareStageActive> } | null>(null);
  const inflight = useRef(false);
  const settle = useSettleFocus({
    open: flow.key !== null,
    version: pipeline.version,
    // 바뀐 반대 전환 버튼(없으면 편집)
    find: () => ['reactivate', 'deactivate', 'update'].map((a) => document.querySelector<HTMLElement>(`tr[data-row-id="${targetId}"] [data-action="${a}"]`)).find((el) => !!el) ?? null,
  });
  const openFor = (s: AdminStage, key: Flow) => {
    setTargetId(s.id);
    setErr(null);
    flow.open(key);
  };

  const toggle = async () => {
    if (!target || inflight.current) return;
    inflight.current = true;
    const activate = !target.isActive;
    const sig = `${target.id}:${activate}:${pipeline.version}`;
    const prev = pending.current;
    const sub = prev && prev.sig === sig && prev.sub.canResend ? prev.sub : prepareStageActive(api, pipeline, target.id, activate);
    pending.current = { sig, sub };
    setBusy(true);
    setErr(null);
    try {
      apply(await (sub.canResend ? sub.resend() : sub.send()));
      pending.current = null;
      settle();
      flow.closeSettled();
      toast(activate ? `'${target.label}' 단계를 다시 사용합니다.` : `'${target.label}' 단계를 비활성화했습니다.`);
    } catch (e) {
      setErr(e);
      // 409는 화면의 건수·사유가 낡았다는 뜻 — 창은 그대로 두고 행을 다시 읽는다
      if (isApiErrorOf(e, 'conflict')) void latest().catch(() => undefined);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  const inUseCount = isApiError(err) && err.code === 'STAGE_IN_USE' ? ((err.problem.body as { openOpportunityCount?: unknown } | null)?.openOpportunityCount ?? null) : null;

  const inUseNote = (stage: AdminStage, count: number) => (
    <>
      {PIPELINE_TEXT.inUse(count)}{' '}
      {canOpenList ? (
        <Link className="p-link" to={`/opportunities?stage=${encodeURIComponent(stage.id)}`} data-action="stage-opportunities">
          {PIPELINE_TEXT.list}
        </Link>
      ) : (
        PIPELINE_TEXT.moveOthers
      )}
    </>
  );

  const rowsOf = (stages: readonly AdminStage[], sortable: boolean) =>
    stages.map((s, i) => {
      const { actions, blocked } = rowActions(s);
      return (
        <tr key={s.id} data-row-id={s.id} data-stage={s.stageKey} {...(sortable ? dragProps(s, i) : {})}>
          {sortable && <td className="num">{i + 1}</td>}
          <td className="c-hist-chg">
            <b>{s.label}</b> <span className={`p-chip ${s.isActive ? 'success' : 'gray'}`}>{s.isActive ? '사용' : '비활성'}</span>{' '}
            <span className="p-chip line">{s.allowsQuoteSend ? '견적 발송 가능' : '견적 발송 불가'}</span>
            {blocked.map(({ key, label, action: a }) => (
              // 사유는 버튼에도 붙어 있다(보조 기술) — 여기는 눌러 보기 전에 눈으로 읽는 줄
              <div className="p-hint" key={key} data-slot="blocked-reason" data-reason={a.source?.reasonCode ?? undefined}>
                <span aria-hidden="true">ⓘ </span>
                {label && `${label} 불가: `}
                {a.source?.reasonCode === 'STAGE_IN_USE' ? inUseNote(s, s.openOpportunityCount) : a.reason}
              </div>
            ))}
          </td>
          <td className="num" data-slot="open-count">
            {s.openOpportunityCount}건
          </td>
          <td>
            <div className="c-actions">
              {actions.map((a) => (
                <ActionButton key={a.action} action={a} onAction={(x) => openFor(s, x.action === 'update' ? 'edit' : 'toggle')} />
              ))}
              {sortable && (
                <MenuButton
                  className="p-btn icon"
                  menuLabel={`${s.label} 순서 바꾸기`}
                  buttonLabel={`${s.label} 순서 바꾸기`}
                  alignEnd
                  data-focus-key={`move-${s.id}`}
                  items={[
                    { label: '위로 이동', disabled: !!order || i === 0, onSelect: () => void move(s.id, i - 1) },
                    { label: '아래로 이동', disabled: !!order || i === stages.length - 1, onSelect: () => void move(s.id, i + 1) },
                  ]}
                >
                  ⋯
                </MenuButton>
              )}
            </div>
          </td>
        </tr>
      );
    });

  const table = (stages: readonly AdminStage[], sortable: boolean, labelledBy: string) => (
    <div className="c-tablewrap">
      <table className="p-table" aria-labelledby={labelledBy}>
        <thead>
          <tr>
            {sortable && (
              <th scope="col" className="num">
                순서
              </th>
            )}
            <th scope="col">단계</th>
            <th scope="col" className="num">
              열린 영업기회
            </th>
            <th scope="col">
              <span className="c-sr">행위</span>
            </th>
          </tr>
        </thead>
        <tbody>{rowsOf(stages, sortable)}</tbody>
      </table>
    </div>
  );

  const orderDisplay = orderError ? describeError(orderError) : null;

  return (
    <div className="c-page" data-record="pipeline">
      <section className="p-card" aria-labelledby="pipeline-open" {...stateAttrs(open.length === 0 ? 'empty' : undefined, 'pipeline-stages')}>
        <div className="p-card-h">
          <h2 id="pipeline-open">{PIPELINE_TEXT.openTitle}</h2>
          <span className="p-count">{open.length}</span>
          <span className="c-spacer" />
          <button className="p-btn primary" type="button" onClick={() => flow.open('create')} data-action="new-stage" data-focus-key="new-stage">
            ＋ 단계 추가
          </button>
        </div>
        <p className="p-hint c-gridbody-pad">{PIPELINE_TEXT.orderHint}</p>
        {orderDisplay && <ErrorBanner display={orderDisplay} actions={[{ key: 'reload', label: '최신 내용 불러오기', onClick: reloadOrder }]} />}
        {open.length === 0 ? <EmptyContent title="진행 단계가 없습니다." hint="단계 추가 버튼으로 등록해보세요." /> : table(shown, true, 'pipeline-open')}
      </section>
      <section className="p-card" aria-labelledby="pipeline-closed" {...stateAttrs(closed.length === 0 ? 'empty' : undefined, 'pipeline-closed')}>
        <div className="p-card-h">
          <h2 id="pipeline-closed">{PIPELINE_TEXT.closedTitle}</h2>
        </div>
        <p className="p-hint c-gridbody-pad">{PIPELINE_TEXT.closedHint}</p>
        {closed.length === 0 ? <EmptyContent title="단계가 없습니다." /> : table(closed, false, 'pipeline-closed')}
      </section>

      {flow.key === 'create' && (
        <StageModal
          api={api}
          pipeline={pipeline}
          latest={latest}
          returnFocus={flow.returnFocus}
          onClose={flow.close}
          onSaved={(res, label) => {
            apply(res);
            flow.close();
            toast(`'${label}' 단계를 추가했습니다.`);
          }}
        />
      )}
      {flow.key === 'edit' && target && (
        <StageModal
          api={api}
          pipeline={pipeline}
          stage={target}
          latest={latest}
          returnFocus={flow.returnFocus}
          onClose={flow.close}
          onSaved={(res, label) => {
            apply(res);
            flow.close();
            toast(`'${label}' 단계를 수정했습니다.`);
          }}
        />
      )}
      {flow.key === 'toggle' && target && (
        <ConfirmDialog
          title={target.isActive ? `'${target.label}' 단계를 비활성화합니다.` : `'${target.label}' 단계를 다시 사용합니다.`}
          icon={target.isActive}
          body={
            <>
              <p>{target.isActive ? '영업기회의 단계 선택지와 Kanban에서 빠집니다. 과거 단계 이력에는 (비활성) 표시와 함께 남고, 언제든 다시 사용할 수 있습니다.' : '영업기회의 단계 선택지와 Kanban에 다시 나타납니다.'}</p>
              {typeof inUseCount === 'number' && <p data-slot="in-use">{inUseNote(target, inUseCount)}</p>}
            </>
          }
          confirmLabel={target.isActive ? '비활성화' : '재활성화'}
          pendingLabel="처리 중…"
          busy={busy}
          error={err}
          onReload={() => void latest().then(() => setErr(null))}
          onConfirm={() => void toggle()}
          onCancel={flow.close}
          returnFocus={flow.returnFocus}
          actions={{ confirm: 'toggle-confirm', cancel: 'toggle-cancel' }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 추가·수정 모달

interface Values {
  label: string;
  allowsQuoteSend: boolean;
}

/** 서버는 앞뒤 공백을 자른 뒤 1~100자(글자 수)로 검사한다 — 화면도 자른 값으로 본다. 빈 값은 필수 안내가 맡는다 */
const LABEL_MAX = 100;
const labelTooLong = (v: unknown) => ([...String(v ?? '').trim()].length > LABEL_MAX ? `${LABEL_MAX}자까지 입력할 수 있습니다.` : null);

function StageModal({
  api,
  pipeline,
  stage,
  latest,
  onClose,
  returnFocus,
  onSaved,
}: {
  api: ApiClient;
  pipeline: Pipeline;
  stage?: AdminStage;
  latest: () => Promise<Pipeline>;
  onClose: () => void;
  returnFocus?: FocusTarget | null;
  onSaved: (res: Awaited<ReturnType<typeof putStageOrder>>, label: string) => void;
}) {
  // If-Match는 창을 연 때의 버전 — 그사이 다른 관리자가 고치면 412가 나고, `최신 내용 불러오기` 뒤에만 새 버전을 쓴다(입력은 그대로)
  const base = useRef(pipeline);
  const sent = useRef(stage);
  // 성공·실패처럼 보호된 단계인지는 서버가 준 사유 코드로만 안다
  const locked = !!stage?.availableActions.some((a) => a.reasonCode === 'STAGE_PROTECTED');

  const form = useAppForm<Values, Pipeline>({
    defaultValues: { label: stage?.label ?? '', allowsQuoteSend: stage?.allowsQuoteSend ?? false },
    prepare: (v) => {
      const cur = sent.current;
      if (!cur) return prepareCreateStage(api, base.current, { label: v.label.trim(), allowsQuoteSend: v.allowsQuoteSend });
      return preparePatchStage(api, base.current, cur.id, {
        ...(v.label.trim() !== cur.label ? { label: v.label.trim() } : {}),
        ...(v.allowsQuoteSend !== cur.allowsQuoteSend ? { allowsQuoteSend: v.allowsQuoteSend } : {}),
      });
    },
    onSuccess: (res, v) => onSaved(res, v.label.trim()),
    onReload: async () => {
      base.current = await latest();
      if (stage) sent.current = base.current.stages.find((s) => s.id === stage.id) ?? sent.current;
    },
  });

  // 앞뒤 공백만 더한 것은 바뀐 것이 아니다(서버가 자른다)
  const [label, quoteSend] = useWatch({ control: form.methods.control, name: ['label', 'allowsQuoteSend'] });
  const unchanged = !!stage && (!form.dirty || (label.trim() === stage.label && quoteSend === stage.allowsQuoteSend));

  return (
    <ModalForm
      form={form}
      title={stage ? '단계를 수정합니다.' : '진행 단계를 추가합니다.'}
      submitLabel="저장"
      pendingLabel="저장 중…"
      onClose={onClose}
      returnFocus={returnFocus}
      blockedReason={unchanged ? '변경한 내용이 없습니다.' : null}
      intro={stage ? undefined : <p className="p-hint">새 단계는 진행 단계의 맨 뒤에 붙습니다.</p>}
    >
      <TextField name="label" label="표시명" required validate={labelTooLong} autoFocus />
      <CheckboxField name="allowsQuoteSend" label="이 단계에서 견적 발송 가능" disabled={locked} hint={locked ? '성공·실패 단계는 표시명만 바꿀 수 있습니다.' : undefined} />
    </ModalForm>
  );
}
