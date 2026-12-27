/**
 * 고객사·담당자 상세가 함께 쓰는 조각 (V1-FE).
 *  - `DetailLoadFrame`  불러오는 중·오류·없는 대상 — 브레드크럼 틀은 유지하고 본문 자리에 상태 영역(`<대상>-detail`)
 *  - `SummaryNotice`    요약 보기(`accessLevel: SUMMARY`) 안내: 회색 칩 `요약 보기` + `편집은 소유자만 할 수 있습니다.`
 *  - `Defs`             정의 목록(라벨 · 값)
 */
import type { UseQueryResult } from '@tanstack/react-query';
import { Fragment, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { ApiResponse } from '../api/client';
import { describeError } from '../api/errorCatalog';
import { isApiErrorOf } from '../api/problem';
import { isGone } from '../api/query';
import { Drawer } from '../detail/Drawer';
import { INPUT_LOST_TEXT, useInputLost } from '../forms/unsaved';
import { ForbiddenState } from '../pages/states';
import { RecordHeader } from '../shell/RecordHeader';
import { ErrorContent, LoadingBox, stateAttrs } from '../ui/states';
import { DASH } from './lists';
import { eulReul } from './text';

export const SUMMARY_NOTE = '편집은 소유자만 할 수 있습니다.';

/** 소유자를 이관해 이 화면이 요약 보기로 바뀐 직후 안내 — 상세 머리 아래 한 줄 */
export function TransferredNotice() {
  return (
    <p className="p-hint c-latest-note" role="status" data-slot="transferred-notice">
      소유자를 이관해 이제 요약 보기로 열립니다. 편집은 새 소유자가 할 수 있습니다.
    </p>
  );
}

/** 이관 직후 요약 보기로 바뀌면 제목으로 초점(연 `⋯` 버튼이 사라졌으므로) */
export function useTransferredFocus(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const h = document.getElementById('rec-name');
    if (!h) return;
    h.setAttribute('tabindex', '-1');
    h.focus();
  }, [on]);
}

export function SummaryNotice() {
  return (
    <span className="p-hint c-summary-note" data-slot="summary-note">
      {SUMMARY_NOTE}
    </span>
  );
}

type Crumbs = ComponentProps<typeof RecordHeader>['crumbs'];
type RecordNav = ComponentProps<typeof RecordHeader>['recordNav'];

export function DetailLoadFrame({
  q,
  region,
  noun,
  crumbs,
  recordNav,
  listTo,
}: {
  q: Pick<UseQueryResult<ApiResponse<unknown>>, 'isError' | 'error' | 'refetch'>;
  region: string;
  noun: string;
  crumbs: Crumbs;
  recordNav: RecordNav;
  listTo: string;
}) {
  const inputLost = useInputLost();
  if (isApiErrorOf(q.error, 'forbidden')) return <ForbiddenState traceId={describeError(q.error).traceId ?? undefined} inputLost={inputLost} />;
  const notFound = isApiErrorOf(q.error, 'notFound');
  const kind = q.isError ? 'error' : 'loading';
  const trace = q.isError ? describeError(q.error).traceId : null;
  return (
    <div className="c-page" {...stateAttrs(kind, region)}>
      <RecordHeader crumbs={crumbs} recordNav={recordNav} />
      <section className="p-card">
        {kind === 'loading' ? (
          <LoadingBox text={`${noun}${eulReul(noun)} 불러오고 있습니다…`} />
        ) : notFound ? (
          <div className="p-empty">
            <b>{noun}{eulReul(noun)} 찾을 수 없습니다.</b>
            <span>삭제되었거나 접근할 수 없습니다.{trace ? ` (요청 참조 ${trace})` : ''}</span>
            {inputLost && <span data-slot="input-lost">{INPUT_LOST_TEXT}</span>}
            <Link className="p-link" to={listTo}>
              목록으로
            </Link>
          </div>
        ) : (
          <ErrorContent error={q.error} title={`${noun}${eulReul(noun)} 불러오지 못했습니다.`} onRetry={() => void q.refetch()} />
        )}
      </section>
    </div>
  );
}

/**
 * 서랍의 대상이 없어졌거나(404) 볼 수 없게(403) 됐으면 그 오류. 목록에서 받은 값을 대신 보여 주는 서랍이 쓴다 —
 * 다시 조회하는 동안(오류가 잠깐 비는 동안)에도 유지하고, 내용을 다시 받으면 푼다.
 */
export function useGoneError(q: { data: unknown; error: unknown }): unknown {
  const [gone, setGone] = useState<unknown>(null);
  if (q.data !== undefined) {
    if (gone !== null) setGone(null);
    return null;
  }
  if (isGone(q.error) && gone !== q.error) setGone(q.error);
  return isGone(q.error) ? q.error : gone;
}

/** 없음·권한 없음만 남긴 서랍 — 상세 화면의 안내와 같은 문구(screen-spec §10) */
export function GoneDrawer({ title, noun, region, error, onClose }: { title: string; noun: string; region: string; error: unknown; onClose: () => void }) {
  const trace = describeError(error).traceId;
  const inputLost = useInputLost();
  return (
    <Drawer title={title} onClose={onClose} region={region}>
      {isApiErrorOf(error, 'forbidden') ? (
        <ForbiddenState traceId={trace ?? undefined} inputLost={inputLost} />
      ) : (
        <div className="p-empty" data-state="error" role="alert">
          <b>{noun} 찾을 수 없습니다.</b>
          <span>삭제되었거나 접근할 수 없습니다.{trace ? ` (요청 참조 ${trace})` : ''}</span>
          {inputLost && <span data-slot="input-lost">{INPUT_LOST_TEXT}</span>}
        </div>
      )}
    </Drawer>
  );
}

export function Defs({ items }: { items: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="c-kv">
      {items.map((it) => (
        <Fragment key={it.label}>
          <dt>{it.label}</dt>
          <dd>{it.value === null || it.value === undefined || it.value === '' ? DASH : it.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
