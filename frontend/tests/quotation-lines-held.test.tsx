// @vitest-environment jsdom
/**
 * 견적 품목 표는 입력을 시작할 때 읽은 개정의 번호와 version(If-Match)으로만 저장한다(Architect 기준).
 * 입력 중에 화면이 견적을 다시 읽어도 저장 대상이 최신 값으로 옮겨 가지 않는다 — 옮겨 가면 서버의 412를 지나쳐 남의 저장을 덮어쓴다.
 * 가짜 서버는 실서버처럼 If-Match를 URL의 개정 version과 비교한다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { QID, callsOf, cleanupAll, createQuotationServer, makeLine, renderQuotation, type QuotationServer } from './helpers/quotationEnv';

afterEach(cleanupAll);

const PUT = /\/revisions\/\d+\/lines$/;
const CONFLICT = '다른 사용자가 먼저 수정했습니다.';
const qty = () => screen.getByLabelText('1행 수량') as HTMLInputElement;
const save = () => screen.getByRole('button', { name: '임시 저장' }) as HTMLButtonElement;
const puts = (s: QuotationServer) => callsOf(s, 'PUT', PUT).filter((c) => !c.headers.has('x-other'));
const sent = (s: QuotationServer) => puts(s).map((c) => [/revisions\/(\d+)/.exec(c.path)![1], c.headers.get('If-Match')]);
const quantities = (s: QuotationServer, revisionNo: number) => s.revisions.find((r) => r.revisionNo === revisionNo)!.lines.map((l) => Number(l.quantity));

/** 첫 호출들을 붙잡아 두었다가 원할 때 돌려주는 서버 */
function server() {
  const s = createQuotationServer([{ revisionNo: 1, status: 'DRAFT', lines: [makeLine(1)] }]);
  const held: { match: (method: string, path: string) => boolean; wait: Promise<void> }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await s.fetch(input, init); // 서버는 받은 때의 상태로 답하고, 응답만 늦게 온다
    const i = held.findIndex((h) => h.match(init?.method ?? 'GET', String(input)));
    if (i >= 0) await held.splice(i, 1)[0]!.wait;
    return res;
  }) as typeof globalThis.fetch;
  const hold = (match: (method: string, path: string) => boolean) => {
    let release!: () => void;
    held.push({ match, wait: new Promise<void>((r) => (release = r)) });
    return () => act(async () => release());
  };
  return { s, fetch, hold };
}

/** 다른 사람의 행 저장(같은 개정, version +1) */
async function otherSaves(s: QuotationServer, quantity: string) {
  const r = s.revisions[0]!;
  const lines = r.lines.map((l) => ({ id: l.id, productId: l.productId, quantity, unitPrice: l.unitPrice }));
  const res = await s.fetch(`/api/v1/quotations/${QID}/revisions/1/lines`, { method: 'PUT', headers: { 'If-Match': `"${r.version}"`, 'x-other': '1' }, body: JSON.stringify({ lines }) });
  expect(res.status).toBe(200);
}

/** 다른 사람이 승인 요청 → 반려 → 새 작성 중 개정 2. 실서버처럼 새 개정의 행 id는 새것이다 */
function otherRevises(s: QuotationServer, status: 'DRAFT' | 'PENDING_APPROVAL' = 'DRAFT') {
  const first = s.revisions[0]!;
  first.status = first.effectiveStatus = 'REJECTED';
  first.version += 2;
  s.revisions.push({
    ...first,
    id: '00000000-0000-4000-8000-000000000032',
    revisionNo: 2,
    status,
    effectiveStatus: status,
    version: 2, // 처음 읽은 개정과 같은 숫자여도 다른 개정이다
    lines: first.lines.map((l) => ({ ...l, id: '00000000-0000-4000-8000-000000000099', quantity: '3.0000' })),
  });
  s.bumpLineage();
}

async function open() {
  const env = server();
  const user = userEvent.setup();
  const utils = renderQuotation(env, `/quotes/${QID}`);
  await waitFor(() => expect(document.querySelector('[data-slot="lines-edit"]')).toBeTruthy());
  const type = async (value: string) => {
    await user.clear(qty());
    await user.type(qty(), value);
  };
  const reread = () => act(() => utils.qc.refetchQueries({ type: 'active' }));
  return { ...env, ...utils, user, type, reread };
}

describe('입력 중에 다시 읽혀도 처음 읽은 개정과 version으로만 저장한다', () => {
  it('같은 개정을 남이 먼저 저장 → 다시 읽힘 → 내 저장은 옛 If-Match라 412, 남의 값이 남고 내 입력도 남는다', async () => {
    const x = await open();
    await x.type('77');
    await otherSaves(x.s, '5');
    await x.reread();
    await x.user.click(save());
    expect(await screen.findByText(CONFLICT)).toBeTruthy();
    expect(sent(x.s)).toEqual([['1', '"2"']]);
    expect(quantities(x.s, 1)).toEqual([5]);
    expect(qty().value).toBe('77');
  });

  it('남이 새 작성 중 개정을 만듦 → 다시 읽힘 → 새 개정에는 저장하지 않는다', async () => {
    const x = await open();
    await x.type('77');
    otherRevises(x.s);
    await x.reread();
    expect(qty().value).toBe('77');
    await x.user.click(save());
    expect(await screen.findByText(CONFLICT)).toBeTruthy();
    expect(sent(x.s)).toEqual([['1', '"2"']]);
    expect(quantities(x.s, 2)).toEqual([3]);
  });

  it('새 개정이 작성 중이 아니어도 입력이 안내 없이 사라지지 않고, 저장은 처음 읽은 개정으로 간다', async () => {
    const x = await open();
    await x.type('77');
    otherRevises(x.s, 'PENDING_APPROVAL');
    await x.reread();
    expect(qty().value).toBe('77');
    await x.user.click(save());
    expect(await screen.findByText(CONFLICT)).toBeTruthy();
    expect(sent(x.s)).toEqual([['1', '"2"']]);
  });

  it('다시 읽기 응답이 입력을 시작한 뒤에 늦게 와도 처음 version으로 저장한다', async () => {
    const x = await open();
    await otherSaves(x.s, '5');
    const release = x.hold((m, p) => m === 'GET' && p.endsWith(`/quotations/${QID}`));
    const reading = x.qc.refetchQueries({ type: 'active' });
    await x.type('77');
    await release();
    await act(() => reading);
    await x.user.click(save());
    expect(await screen.findByText(CONFLICT)).toBeTruthy();
    expect(sent(x.s)).toEqual([['1', '"2"']]);
    expect(quantities(x.s, 1)).toEqual([5]);
  });

  it('입력이 없으면 다시 읽은 개정을 따라간다 — version 숫자가 같은 새 개정도 새 행을 보이고 그 개정에 저장한다', async () => {
    const x = await open();
    otherRevises(x.s);
    await x.reread();
    await waitFor(() => expect(qty().value).toBe('3'));
    await x.type('8');
    await x.user.click(save());
    await waitFor(() => expect(sent(x.s)).toEqual([['2', '"2"']]));
    expect(quantities(x.s, 2)).toEqual([8]);
  });

  it('412 뒤 `최신 내용 불러오기`를 확인하면 입력을 버리고 새 개정으로 옮겨 가며, 다음 저장은 새 개정의 version', async () => {
    const x = await open();
    await x.type('77');
    otherRevises(x.s);
    await x.reread();
    await x.user.click(save());
    await x.user.click(await screen.findByRole('button', { name: '최신 내용 불러오기' }));
    await x.user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '변경을 버리고 불러오기' }));
    await waitFor(() => expect(qty().value).toBe('3'));
    await x.type('9');
    await x.user.click(save());
    await waitFor(() => expect(quantities(x.s, 2)).toEqual([9]));
    expect(sent(x.s)).toEqual([['1', '"2"'], ['2', '"2"']]);
  });
});

describe('내 저장은 412가 되지 않는다', () => {
  it('저장 응답이 늦고 그 사이 다시 읽혀도, 이어서 고쳐 저장하면 새 version으로 성공한다', async () => {
    const x = await open();
    await x.type('77');
    const release = x.hold((m) => m === 'PUT');
    await x.user.click(save());
    await x.reread();
    await release();
    await waitFor(() => expect(document.querySelector('[data-slot="unsaved-note"]')).toBeNull());
    await x.type('78');
    await x.user.click(save());
    await waitFor(() => expect(quantities(x.s, 1)).toEqual([78]));
    expect(sent(x.s)).toEqual([['1', '"2"'], ['1', '"3"']]);
    expect(screen.queryByText(CONFLICT)).toBeNull();
  });

  async function editTerms(x: Awaited<ReturnType<typeof open>>) {
    await x.user.click(document.querySelector<HTMLElement>('[data-action="update"]')!);
    const dlg = await screen.findByRole('dialog');
    const terms = within(dlg).getByLabelText(/조건 문구/);
    await x.user.clear(terms);
    await x.user.type(terms, '현금');
    await x.user.click(within(dlg).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('품목을 고치던 중 내가 견적 조건을 저장하면 표의 저장은 그 version을 이어 받는다', async () => {
    const x = await open();
    await x.type('77');
    await editTerms(x);
    await x.user.click(save());
    await waitFor(() => expect(quantities(x.s, 1)).toEqual([77]));
    expect(sent(x.s)).toEqual([['1', '"3"']]);
  });

  it('남이 먼저 저장한 뒤 내가 견적 조건을 저장했다면 표는 이어 받지 않고 412', async () => {
    const x = await open();
    await x.type('77');
    await otherSaves(x.s, '5');
    await x.reread();
    await editTerms(x);
    await x.user.click(save());
    expect(await screen.findByText(CONFLICT)).toBeTruthy();
    expect(sent(x.s)).toEqual([['1', '"2"']]);
    expect(quantities(x.s, 1)).toEqual([5]);
  });
});
