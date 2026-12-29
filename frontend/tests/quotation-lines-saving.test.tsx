// @vitest-environment jsdom
/**
 * 견적 품목 표 — 저장하는 동안(PM 결정 D): 저장 요청이 끝날 때까지 표의 입력·행 추가·삭제·저장을 잠근다(초점은 남는다). 실패면 입력이 남는다.
 * 설명 창(독립 리뷰 A6·B1): 적던 설명도 저장하지 않은 입력이고, 적는 동안 표는 다른 행으로 바뀌지 않는다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { INPUT_LOST_TEXT } from '../src/forms/unsaved';
import { problem } from './helpers/fakeFetch';
import { QID, callsOf, cleanupAll, createQuotationServer, makeLine, renderQuotation } from './helpers/quotationEnv';

afterEach(cleanupAll);

const qty = (n: number) => screen.getByLabelText(`${n}행 수량`) as HTMLInputElement;
const save = () => document.querySelector<HTMLButtonElement>('[data-action="save-lines"]')!;

async function open() {
  const s = createQuotationServer([{ revisionNo: 1, status: 'DRAFT', lines: [makeLine(1), makeLine(2)] }]);
  const state: { hold?: Promise<void>; putFail?: number; gone?: boolean } = {};
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PUT' && state.hold) {
      await state.hold;
      if (state.putFail) return problem(state.putFail, 'INTERNAL_ERROR');
    }
    if (state.gone && (init?.method ?? 'GET') === 'GET' && url.endsWith(`/quotations/${QID}`)) return problem(404, 'NOT_FOUND');
    return s.fetch(input, init);
  }) as typeof globalThis.fetch;
  const user = userEvent.setup();
  const utils = renderQuotation({ fetch }, `/quotes/${QID}`);
  await waitFor(() => expect(document.querySelector('[data-slot="lines-edit"]')).toBeTruthy());
  const holdPut = () => {
    let release!: () => void;
    state.hold = new Promise<void>((r) => (release = r));
    return () => act(async () => release());
  };
  return { s, state, user, holdPut, ...utils };
}

async function saveHeld(x: Awaited<ReturnType<typeof open>>) {
  await x.user.clear(qty(1));
  await x.user.type(qty(1), '15');
  const release = x.holdPut();
  await x.user.click(save());
  return release;
}

describe('저장하는 동안 표를 잠근다', () => {
  it('다른 행에 적으려 해도 들어가지 않고, 삭제·품목 추가·저장이 막히며, 초점은 남는다. 끝나면 풀린다', async () => {
    const x = await open();
    const release = await saveHeld(x);
    await x.user.click(qty(2));
    await x.user.keyboard('{Control>}a{/Control}77');
    expect(qty(2).value).toBe('10');
    expect(qty(2).readOnly).toBe(true);
    expect(document.activeElement).toBe(qty(2)); // 읽기 전용이라 초점을 잃지 않는다
    expect(save().disabled).toBe(true);
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-slot="lines-edit"] tbody button')) expect(b.disabled).toBe(true);
    expect((screen.getByRole('combobox', { name: '품목 검색' }) as HTMLInputElement).disabled).toBe(true);
    await release();
    await waitFor(() => expect(qty(2).readOnly).toBe(false));
    await x.user.clear(qty(2));
    await x.user.type(qty(2), '77');
    expect(qty(2).value).toBe('77');
  });

  it('저장이 실패해도 풀리고 적은 것은 남는다', async () => {
    const x = await open();
    x.state.putFail = 500;
    const release = await saveHeld(x);
    await release();
    await waitFor(() => expect(qty(1).readOnly).toBe(false));
    expect(qty(1).value).toBe('15');
    expect(save().disabled).toBe(false);
  });
});

describe('설명 창', () => {
  async function describeLine(x: Awaited<ReturnType<typeof open>>, row: number, text: string) {
    const tr = document.querySelectorAll<HTMLElement>('[data-slot="lines-edit"] tbody tr[data-line-key]')[row - 1]!;
    await x.user.click(within(tr).getByRole('button', { name: `${row}행 메뉴` }));
    await x.user.click(await screen.findByRole('menuitem', { name: /설명/ }));
    await x.user.type(within(await screen.findByRole('dialog')).getByLabelText('설명'), text);
  }

  it('A6 — 설명만 적던 중에 대상이 없어지면 미저장 줄이 보인다', async () => {
    const x = await open();
    await describeLine(x, 1, '긴급 납품');
    x.state.gone = true;
    await act(() => x.qc.refetchQueries({ type: 'active' }));
    await waitFor(() => expect(document.body.textContent).toContain(INPUT_LOST_TEXT));
  });

  it('B1 — 적는 동안 남이 행 순서를 바꿔 저장해도 설명은 적던 행에 적히고, 저장은 처음 version(412)', async () => {
    const x = await open();
    await describeLine(x, 1, '긴급 납품');
    const r = x.s.revisions[0]!;
    r.lines = [...r.lines].reverse();
    r.version += 1;
    await act(() => x.qc.refetchQueries({ type: 'active' }));
    await x.user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '적용' }));
    await x.user.click(save());
    await waitFor(() => expect(callsOf(x.s, 'PUT', /lines$/)).toHaveLength(1));
    const put = callsOf(x.s, 'PUT', /lines$/)[0]!;
    expect(put.headers.get('If-Match')).toBe('"2"');
    const lines = (put.body as { lines: { id: string; description?: string }[] }).lines;
    expect(lines.find((l) => l.description === '긴급 납품')!.id).toBe(makeLine(1).id);
  });
});
