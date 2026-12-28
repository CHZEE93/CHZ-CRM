/**
 * ERP 매핑 등록·정정 창 — 연동 요청 서랍(`dialogs.tsx`)과 ERP 매핑 점검 화면(`MappingPage.tsx`)이 함께 쓴다.
 * 칸·검증·안내 문구가 한 곳에 있고, 호출부는 대상 이름·현재 값·보내기(`prepare`)·서버 필드 경로 대응만 넘긴다.
 *
 * 검증은 필수 입력만 화면에서 하고 ID 형식·중복(`EXTERNAL_ID_ALREADY_LINKED`)은 서버 422가 칸 아래에 나온다.
 * 412는 입력을 유지한 채 `최신 내용 불러오기` → `current`가 새 값으로 내려오면 `현재 값` 줄이 갱신된다(screen-spec §10).
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ApiResponse } from '../api/client';
import { ModalForm, TextField, useAppForm, type Submission } from '../forms';
import type { FocusTarget } from '../ui/focus';
import { INTEGRATION_TEXT } from './api';

export interface MappingInput {
  erpId: string;
  /** 품목의 동등 단위. 비우면 빈 문자열 */
  erpUom: string;
}

interface Values {
  erpCustomerId: string;
  erpItemId: string;
  erpUom: string;
}

export interface MappingFormProps<T> {
  customer: boolean;
  /** 창 제목의 대상 — `고객` · `'P-1 펌프' 품목` */
  subject: string;
  registered: boolean;
  current: MappingInput;
  /** 동등 단위가 필수인가(요청 단위 정정). 아니면 선택 — 비우면 계약 단위를 그대로 쓴다 */
  uomRequired: boolean;
  /** 연동 요청에서 연 창 — 요청의 값(키·상업 스냅샷·금액)은 그대로라는 안내를 둔다. 마스터 매핑 화면에는 요청이 없다 */
  fromRequest?: boolean;
  intro?: ReactNode;
  /** 앞뒤 공백을 뺀 값을 받는다 */
  prepare: (v: MappingInput) => Submission<T>;
  /** 서버 필드 경로 → 폼 칸(`erpCustomerId` · `erpItemId` · `erpUom`) */
  mapField: (path: string) => string | null;
  onDone: (res: ApiResponse<T>) => void | Promise<void>;
  onReload: () => void | Promise<void>;
  onClose: () => void;
  returnFocus?: FocusTarget | null;
}

export function MappingForm<T>({ customer, subject, registered, current, uomRequired, fromRequest, intro, prepare, mapField, onDone, onReload, onClose, returnFocus }: MappingFormProps<T>) {
  const latest = useRef(current);
  useLayoutEffect(() => {
    latest.current = current;
  });
  const valuesOf = (c: { erpId: string; erpUom: string }): Values => ({ erpCustomerId: c.erpId, erpItemId: c.erpId, erpUom: c.erpUom });
  // 저장은 전체 교체라 화면의 두 칸을 그대로 보낸다 — 고치지 않은 칸은 불러온 뒤 최신 값이 보인다
  const toSend = (v: Values) => ({ erpId: (customer ? v.erpCustomerId : v.erpItemId).trim(), erpUom: v.erpUom.trim() });
  const form = useAppForm<Values, T>({
    defaultValues: valuesOf(current),
    prepare: (v) => prepare(toSend(v)),
    onSuccess: (res) => onDone(res),
    onReload: async () => {
      await onReload();
      await new Promise((r) => setTimeout(r, 0)); // 다시 읽은 값이 `current`에 닿은 다음
      return valuesOf(latest.current);
    },
    mapField,
  });
  const v = form.methods.watch();
  const next = toSend(v);
  const unchanged = next.erpId === toSend(form.baseline).erpId && (customer || next.erpUom === toSend(form.baseline).erpUom);
  const verb = registered ? '정정' : '등록';
  return (
    <ModalForm
      form={form}
      title={`${subject} 매핑을 ${verb}합니다.`}
      icon
      submitLabel={`매핑 ${verb}`}
      pendingLabel="저장 중…"
      blockedReason={unchanged ? '변경한 값이 없습니다.' : null}
      onClose={onClose}
      returnFocus={returnFocus}
      intro={
        <>
          <p className="p-hint" data-slot="mapping-note">
            {INTEGRATION_TEXT.mappingNote}
          </p>
          {fromRequest && <p className="p-hint">{INTEGRATION_TEXT.mappingKept}</p>}
          {intro}
          {registered && (
            <p className="p-hint" data-slot="mapping-current">
              현재 값 {current.erpId}
              {!customer && current.erpUom ? ` · 동등 단위 ${current.erpUom}` : ''}
            </p>
          )}
        </>
      }
    >
      {customer ? (
        <TextField name="erpCustomerId" label="대상 고객 ID" required maxLength={100} autoFocus />
      ) : (
        <>
          <TextField name="erpItemId" label="대상 Item" required maxLength={100} autoFocus />
          <TextField name="erpUom" label="동등 단위" required={uomRequired} maxLength={32} hint={INTEGRATION_TEXT.uomNote} />
        </>
      )}
    </ModalForm>
  );
}
