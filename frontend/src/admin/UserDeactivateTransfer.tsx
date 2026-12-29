/**
 * 구성원 비활성화 — 열린 소유 레코드 이관 단계 (P4-B-FE). 사용자 서랍 `비활성` → 확인 창 → 서버 409 `OPEN_RECORDS_OWNED`일 때 이어서 뜬다.
 *
 *   이관 단계   사유 문구 + 종류별 건수(0인 종류는 숨김, 견적은 `영업기회와 함께 이관됩니다`) + 이관받을 사용자*(서버 `transferEligible`만, 대상 자신 제외)
 *               + 안내 `비활성화 뒤에 재개된 레코드는 관리자가 단건 이관해야 합니다.` + 주 버튼 `이관하고 비활성화`(같은 If-Match · 새 멱등 키 · 본문 `{ transferToUserId }`).
 *   상한 초과   `transferLimit`가 있으면 선택 칸·진행 버튼 없이 건수·상한·`단건 이관으로 먼저 줄여 주세요`만 보이고 닫기만 있다.
 *   오류        409 INACTIVE_ASSIGNEE·422(`transferToUserId`)는 선택 칸 아래(입력·건수 유지). 412는 `최신 내용 불러오기` → 호출부가 사용자 정보를 다시 읽고 처음 확인 창부터.
 * 제출은 공통 폼 경로(`useAppForm`)라 이중 제출 방지(누르는 즉시 비활성 + 진행 표시)와 키 규칙(같은 제출 재전송 = 같은 키, 선택을 바꾸면 새 키)을 그대로 따른다.
 */
import { useBasis } from '../forms/basis';
import { useQuery } from '@tanstack/react-query';
import { Fragment, useCallback, useId } from 'react';
import type { ApiClient } from '../api/client';
import { ModalForm, useAppForm } from '../forms';
import { LookupSelect, assignableMembersQuery, memberLabel, type AssignableMemberOut } from '../lookups';
import type { FocusTarget } from '../ui/focus';
import { Layer } from '../ui/Layer';
import { OPEN_RECORD_KINDS, prepareDeactivateWithTransfer, type AdminUser, type AdminUserDetail, type OwnedRecords } from './users';

export const DEACTIVATE_TRANSFER_TEXT = {
  title: (name: string) => `'${name}' 사용자의 담당 레코드를 이관하고 비활성화합니다.`,
  reason: '열린 소유 레코드가 있습니다. 이관받을 사용자를 선택해 주세요.',
  quotationNote: '영업기회와 함께 이관됩니다.',
  label: '이관받을 사용자',
  submit: '이관하고 비활성화',
  pending: '이관 중…',
  notice: '비활성화 뒤에 재개된 레코드는 관리자가 단건 이관해야 합니다.',
  none: '이관받을 수 있는 사용자가 없습니다.',
  loading: '이관받을 사용자 목록을 불러온 뒤 진행할 수 있습니다.',
  limitTitle: (name: string) => `'${name}' 사용자의 담당 레코드가 너무 많아 이 화면에서는 이관할 수 없습니다.`,
  limitBody: (total: number, limit: number) => `이관할 레코드가 ${total}건이고, 한 번에 이관할 수 있는 상한은 ${limit}건입니다. 단건 이관으로 먼저 줄여 주세요.`,
  done: (name: string, to: string) => `${name}을(를) 비활성화하고 담당 레코드를 ${to}에게 넘겼습니다.`,
} as const;

/** 건수 표(0인 종류는 숨김). 견적은 표시용 — 영업기회 이관을 따라간다 */
function OpenRecordCounts({ owned }: { owned: OwnedRecords }) {
  const rows = OPEN_RECORD_KINDS.filter((k) => owned.counts[k.key] > 0);
  return (
    <dl className="c-kv c-narrow" data-slot="open-records">
      {rows.map((k) => (
        <Fragment key={k.key}>
          <dt>{k.label}</dt>
          <dd data-slot={`open-${k.key}`}>
            {owned.counts[k.key]}건{k.key === 'quotations' && <span className="p-hint"> {DEACTIVATE_TRANSFER_TEXT.quotationNote}</span>}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

interface Props {
  api: ApiClient;
  user: AdminUser;
  owned: OwnedRecords;
  returnFocus?: FocusTarget | null;
  onClose: () => void;
  /** 성공 — 응답(비활성이 된 사용자)과 이관받은 사용자 이름 */
  onDone: (saved: AdminUserDetail, transferTo: string) => void | Promise<void>;
  /** 412 `최신 내용 불러오기` — 호출부가 사용자 정보를 다시 읽고 처음 단계로 돌린다 */
  onStale: () => Promise<void>;
}

export function UserDeactivateTransferModal(props: Props) {
  return props.owned.transferLimit !== null ? <LimitDialog {...props} limit={props.owned.transferLimit} /> : <TransferForm {...props} />;
}

function TransferForm({ api, user, owned, returnFocus, onClose, onDone, onStale }: Props) {
  // 받을 수 있는지는 서버가 정한다(`transferEligible` — 일괄 이관 검증과 같은 판정). 비활성화 대상 자신은 제외. 같은 조회 캐시를 쓰고 거름만 다르다
  const select = useCallback((items: AssignableMemberOut[]) => items.filter((m) => m.userId !== user.id && m.transferEligible), [user.id]);
  // 역할·권한이 바뀌었을 수 있어 열 때마다 다시 읽는다
  const members = useQuery({ ...assignableMembersQuery(api), select, refetchOnMount: 'always' });
  const { basis: target } = useBasis(user);
  const form = useAppForm<{ transferToUserId: string }, AdminUserDetail>({
    defaultValues: { transferToUserId: '' },
    prepare: (v) => prepareDeactivateWithTransfer(api, target, v.transferToUserId),
    onSuccess: async (res, v) => {
      const to = members.data?.find((m) => m.userId === v.transferToUserId)?.displayName ?? '';
      await onDone(res.data, to);
    },
    onReload: onStale,
    fieldForCode: { INACTIVE_ASSIGNEE: 'transferToUserId' },
  });
  const blockedReason = members.isPending || members.isError ? DEACTIVATE_TRANSFER_TEXT.loading : members.data.length === 0 ? DEACTIVATE_TRANSFER_TEXT.none : null;
  return (
    <ModalForm
      form={form}
      title={DEACTIVATE_TRANSFER_TEXT.title(user.displayName)}
      icon
      submitLabel={DEACTIVATE_TRANSFER_TEXT.submit}
      pendingLabel={DEACTIVATE_TRANSFER_TEXT.pending}
      blockedReason={blockedReason}
      onClose={onClose}
      returnFocus={returnFocus}
      intro={
        <>
          <p className="c-confirm-body" data-slot="open-records-reason">
            {DEACTIVATE_TRANSFER_TEXT.reason}
          </p>
          <OpenRecordCounts owned={owned} />
        </>
      }
    >
      <LookupSelect
        name="transferToUserId"
        label={DEACTIVATE_TRANSFER_TEXT.label}
        region="transfer-target-select"
        noun="이관받을 사용자 목록"
        required
        query={members}
        toOption={(m) => ({ value: m.userId, label: memberLabel(m) })}
        placeholder="구성원 선택"
        emptyText={DEACTIVATE_TRANSFER_TEXT.none}
        hint={DEACTIVATE_TRANSFER_TEXT.notice}
        autoFocus
      />
    </ModalForm>
  );
}

/** 상한 초과 — 이 화면에서는 진행할 수 없다. 선택 칸·진행 버튼 없이 닫기만 */
function LimitDialog({ user, owned, limit, returnFocus, onClose }: Props & { limit: number }) {
  const titleId = useId();
  const total = OPEN_RECORD_KINDS.filter((k) => k.key !== 'quotations').reduce((n, k) => n + owned.counts[k.key], 0);
  return (
    <Layer kind="modal" labelledBy={titleId} onClose={onClose} returnFocus={returnFocus}>
      <div className="p-modal-h">
        <h2 id={titleId}>
          <span className="c-confirm-ic" aria-hidden="true">
            ⚠{' '}
          </span>
          {DEACTIVATE_TRANSFER_TEXT.limitTitle(user.displayName)}
        </h2>
        <button className="p-btn ghost icon" type="button" aria-label="닫기" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="p-modal-b">
        <p className="c-confirm-body" data-slot="transfer-limit">
          {DEACTIVATE_TRANSFER_TEXT.limitBody(total, limit)}
        </p>
        <OpenRecordCounts owned={owned} />
      </div>
      <div className="p-modal-f">
        <span className="p-spacer" />
        <button className="p-btn strong" type="button" onClick={onClose} data-action="close" data-autofocus="">
          닫기
        </button>
      </div>
    </Layer>
  );
}
