// @vitest-environment jsdom
/** 412 뒤 불러오고 저장: 보이는 값과 저장하는 값이 같고, 고치지 않은 칸은 최신 값이다. 관리·상품 화면은 각 화면 시험에 있다 */
import { act, cleanup, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createMappingFake, defaultMappings } from '../scripts/mapping-fake.mjs';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { createFakeActivityServer } from '../src/dev/activity/fakeActivityServer';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { fetchOf } from './helpers/appEnv';
import { openSurface } from './helpers/lostInput';
import { fakeFetchOf } from './helpers/integrationEnv';
import { createQuotationServer, QID } from './helpers/quotationEnv';
import { describeReloadUntouched, type Body } from './helpers/reloadUntouched';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** `keys`의 칸을 가진 객체에서 남이 바꾼 값으로 */
const change = (values: Body) => (o: Body) => {
  for (const [k, v] of Object.entries(values)) if (k in o) o[k] = v;
};
/** 보낸 본문이 내가 고친 칸만 담는다 */
const only = (mine: Body) => (body: Body) => expect(body).toEqual(mine);
const line = (b: Body) => (b.lines as Body[])[0]!;
const customers = () => createFakeCustomerServer({ role: 'manager' }).fetch;
const tasks = () => createFakeTaskServer().fetch;
const integration = () => fakeFetchOf(createIntegrationFake());
/** 매핑 점검: 모든 행의 version을 1로 — 남의 저장 뒤의 version(1000 이상)과 갈린다 */
const mappings = () => fetchOf(createMappingFake({ items: defaultMappings().map((m) => ({ ...m, version: 1 })) }).handle);
/** 이미 매핑된 품목·고객의 정정: 처음 읽기부터 ERP 값이 있다 */
const mapped = () => {
  const inner = integration();
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    if ((init?.method ?? 'GET') !== 'GET' || !res.ok) return res;
    const body = await res.clone().json();
    if (body.lines) body.lines = body.lines.map((l: Body) => ({ ...l, mapping: { ...(l.mapping as Body), erpItemId: 'ITM-OLD', erpUom: 'EA' } }));
    if (body.customerMapping) body.customerMapping = { ...body.customerMapping, erpCustomerId: 'CUS-OLD' };
    return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
  }) as typeof fetch;
};

describeReloadUntouched([
  { name: '고객사 수정', path: '/accounts/a-0031', open: ['수정'], server: customers, read: 'account.read', target: /accounts/, mine: [['[name="name"]', '내 표시명']], others: change({ phone: '02-999-0000' }), check: only({ name: '내 표시명' }), field: { at: '[name="phone"]', latest: '02-999-0000', sent: (b) => b.phone } },
  {
    name: '고객사 수정(주소 목록)', path: '/accounts/a-0031', open: ['수정'], server: customers, read: 'account.read', target: /accounts/, mine: [['[name="name"]', '내 표시명']],
    others: (o) => void (o.id === 'a-0031' && (o.addresses = [{ type: 'HEADQUARTERS', postalCode: '', line1: '남의 주소', line2: '', city: '', country: 'KR' }])),
    check: only({ name: '내 표시명' }),
    field: { at: '[name="addresses.0.line1"]', latest: '남의 주소', sent: (b) => (b.addresses as Body[] | undefined)?.[0]?.line1 },
  },
  { name: '담당자 수정', path: '/contacts/c-0001', open: ['수정'], server: customers, read: 'contact.read', target: /contacts/, mine: [['[name="name"]', '내 이름']], others: change({ jobTitle: '남의 직책' }), check: only({ name: '내 이름' }), field: { at: '[name="jobTitle"]', latest: '남의 직책', sent: (b) => b.jobTitle } },
  { name: 'Lead 수정', path: '/leads/l-0233', open: ['수정'], server: () => createFakeLeadServer({ role: 'manager' }).fetch, read: 'lead.read', target: /leads/, mine: [['[name="companyName"]', '내 회사']], others: change({ contactName: '남의 담당' }), check: only({ companyName: '내 회사' }), field: { at: '[name="contactName"]', latest: '남의 담당', sent: (b) => b.contactName } },
  {
    name: 'Lead 전환', path: '/leads/l-0231', open: ['▶ 전환'], server: () => createFakeLeadServer({ role: 'manager' }).fetch, read: 'lead.read', target: /leads/,
    mine: [['[name="accountName"]', '내 고객사'], ['[name="contactJobTitle"]', '내 직책']], others: (o) => void (o.id === 'l-0231' && (o.contactName = '남의 담당')),
    check: (b) => expect(b.contact).toMatchObject({ name: '남의 담당', jobTitle: '내 직책' }),
    field: { at: '[name="contactName"]', latest: '남의 담당', sent: (b) => (b.contact as Body).name },
  },
  { name: '영업기회 수정', path: '/opportunities/op-0412', open: ['수정'], server: () => createFakeOpportunityServer().fetch, read: 'opportunity.read', target: /opportunities/, mine: [['[name="name"]', '내 기회명']], others: change({ expectedCloseDate: '2027-03-03' }), check: only({ name: '내 기회명' }), field: { at: '[name="closeDate"]', latest: '2027-03-03', sent: (b) => b.expectedCloseDate } },
  { name: 'Task 수정', path: '/tasks?task=t-1', open: ['더보기', '수정'], server: tasks, read: 'task.read', target: /tasks/, mine: [['[name="title"]', '내 제목']], others: change({ description: '남의 메모' }), check: only({ title: '내 제목' }), field: { at: '[name="description"]', latest: '남의 메모', sent: (b) => b.description } },
  {
    name: 'Task 기한 변경', path: '/tasks?task=t-1', open: ['기한 변경'], server: tasks, read: 'task.read', target: /tasks/, mine: [],
    others: change({ dueDate: '2027-03-03', dueAt: null, dueDateOnly: true }),
    check: only({ dueDate: '2027-03-03' }),
    field: { at: '[name="dueDate"]', latest: '2027-03-03', sent: (b) => b.dueDate },
  },
  { name: '활동 수정', path: '/activities', open: ['사양 협의', '수정'], server: () => createFakeActivityServer(createFakeCustomerServer({ role: 'manager' })).fetch, read: 'activity.read', target: /activities/, mine: [['[name="subject"]', '내 제목']], others: change({ body: '남의 내용' }), check: only({ subject: '내 제목' }), field: { at: '[name="body"]', latest: '남의 내용', sent: (b) => b.body } },
  { name: '견적 조건 수정', path: `/quotes/${QID}`, open: ['수정'], wide: true, server: () => createQuotationServer().fetch, read: 'quotation.read', target: /quotations/, role: 'SALES_REP', mine: [['[name="terms"]', '내 조건']], others: change({ validUntil: '2027-03-03' }), check: only({ terms: '내 조건' }), field: { at: '[name="validUntil"]', latest: '2027-03-03', sent: (b) => b.validUntil } },
  {
    name: '연동 품목 매핑', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-line"]'], server: integration, read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpItemId"]', 'ITM-MINE']], others: change({ erpUom: 'BOX' }),
    check: (b) => expect(line(b)).toMatchObject({ erpItemId: 'ITM-MINE', erpUom: 'BOX' }),
    field: { at: '[name="erpUom"]', latest: 'BOX', sent: (b) => line(b).erpUom },
  },
  {
    name: '연동 품목 매핑 정정', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-line"]'], server: mapped, read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpItemId"]', 'ITM-MINE']], others: change({ erpUom: 'BOX' }),
    check: (b) => expect(line(b)).toMatchObject({ erpItemId: 'ITM-MINE', erpUom: 'BOX' }),
    field: { at: '[name="erpUom"]', latest: 'BOX', sent: (b) => line(b).erpUom },
  },
  {
    name: '연동 고객 매핑 정정', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-customer"]'], server: mapped, read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpCustomerId"]', 'CUS-MINE']], others: change({ erpCustomerId: 'CUS-OTHER' }),
    check: (b) => expect(b.customer).toEqual({ erpCustomerId: 'CUS-MINE' }),
    field: { at: '[name="erpCustomerId"]', latest: 'CUS-OTHER', sent: (b) => (b.customer as Body).erpCustomerId },
  },
  {
    name: 'ERP 매핑 점검(품목)', path: '/admin/erp-mapping', open: ['tr[data-row-id="p-1"] button'], server: mappings, read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpItemId"]', 'ITM-MINE']], others: change({ erpUom: 'BOX' }),
    check: (b) => expect(b).toMatchObject({ erpId: 'ITM-MINE', erpUom: 'BOX' }),
    field: { at: '[name="erpUom"]', latest: 'BOX', sent: (b) => b.erpUom },
  },
  {
    name: 'ERP 매핑 점검(고객)', path: '/admin/erp-mapping?target=CUSTOMER', open: ['tr[data-row-id="c-1"] button'], server: mappings, read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpCustomerId"]', 'CUS-MINE']], others: change({ erpId: 'CUS-OTHER' }),
    check: (b) => expect(b).toMatchObject({ erpId: 'CUS-MINE' }),
    field: { at: '[name="erpCustomerId"]', latest: 'CUS-OTHER', sent: (b) => b.erpId },
  },
]);

// 목록 칸(고객사 주소)도 아무것도 안 고쳤으면 저장이 켜지지 않는다 — 열었을 때도, 배경에서 남의 변경이 다시 읽혀도
it('고객사 주소: 안 고친 목록은 저장이 잠겨 있고 배경 재조회로 켜지지 않는다', async () => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  let changed = false;
  const server = () => {
    const inner = customers();
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await inner(input, init);
      if (!changed || !res.ok) return res;
      const body = await res.clone().json();
      if (body.id === 'a-0031') body.addresses = [{ type: 'HEADQUARTERS', postalCode: '', line1: '남의 주소', line2: '', city: '', country: 'KR' }];
      return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
    }) as typeof fetch;
  };
  const { qc } = await openSurface({ name: '고객사 수정', path: '/accounts/a-0031', open: ['수정'], server, read: 'account.read', target: /accounts/ });
  const save = () => document.querySelector<HTMLButtonElement>('.c-layer [data-action="submit"]')!;
  await waitFor(() => expect(save()).toBeTruthy());
  expect(save().disabled, '열었을 때').toBe(true);
  changed = true;
  await act(() => qc.invalidateQueries());
  await waitFor(() => expect(document.querySelector('main')!.textContent).toContain('남의 주소'));
  expect(save().disabled, '다시 읽은 뒤').toBe(true);
});
