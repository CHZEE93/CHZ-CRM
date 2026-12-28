// @vitest-environment jsdom
/** 412 뒤 불러오고 저장: 사용자가 고치지 않은 칸은 최신 값이거나 보내지 않는다. 관리·상품 화면은 각 화면 시험에 있다 */
import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createMappingFake, defaultMappings } from '../scripts/mapping-fake.mjs';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { createFakeActivityServer } from '../src/dev/activity/fakeActivityServer';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { fetchOf } from './helpers/appEnv';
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
const notSent = (...keys: string[]) => (body: Body) => {
  for (const k of keys) expect(body, `고치지 않은 ${k}`).not.toHaveProperty(k);
};
const customers = () => createFakeCustomerServer({ role: 'manager' }).fetch;
const tasks = () => createFakeTaskServer().fetch;

describeReloadUntouched([
  { name: '고객사 수정', path: '/accounts/a-0031', open: ['수정'], server: customers, read: 'account.read', target: /accounts/, mine: [['[name="name"]', '내 표시명']], others: change({ phone: '02-999-0000', websiteDomain: 'others.example.invalid' }), check: notSent('phone', 'websiteDomain', 'registrationNo', 'addresses', 'classificationCode') },
  { name: '담당자 수정', path: '/contacts/c-0001', open: ['수정'], server: customers, read: 'contact.read', target: /contacts/, mine: [['[name="name"]', '내 이름']], others: change({ jobTitle: '남의 직책', businessPhone: '02-999-0000' }), check: notSent('jobTitle', 'businessPhone', 'businessEmail') },
  { name: 'Lead 수정', path: '/leads/l-0233', open: ['수정'], server: () => createFakeLeadServer({ role: 'manager' }).fetch, read: 'lead.read', target: /leads/, mine: [['[name="companyName"]', '내 회사']], others: change({ contactName: '남의 담당', phone: '02-999-0000', email: 'others@example.invalid' }), check: notSent('contactName', 'phone', 'email', 'sourceCode') },
  { name: '영업기회 수정', path: '/opportunities/op-0412', open: ['수정'], server: () => createFakeOpportunityServer().fetch, read: 'opportunity.read', target: /opportunities/, mine: [['[name="name"]', '내 기회명']], others: change({ expectedCloseDate: '2027-03-03', expectedAmount: { currency: 'KRW', amount: '999' } }), check: notSent('expectedCloseDate', 'expectedAmount', 'primaryContactId') },
  { name: 'Task 수정', path: '/tasks?task=t-1', open: ['더보기', '수정'], server: tasks, read: 'task.read', target: /tasks/, mine: [['[name="title"]', '내 제목']], others: change({ description: '남의 메모' }), check: notSent('description') },
  {
    name: 'Task 기한 변경(고치지 않고 누름)', path: '/tasks?task=t-1', open: ['기한 변경'], server: tasks, read: 'task.read', target: /tasks/, mine: [],
    others: change({ dueDate: '2027-03-03', dueAt: null, dueDateOnly: true }),
    check: (b) => expect(b).toEqual({ dueDate: '2027-03-03' }),
  },
  { name: '활동 수정', path: '/activities', open: ['사양 협의', '수정'], server: () => createFakeActivityServer(createFakeCustomerServer({ role: 'manager' })).fetch, read: 'activity.read', target: /activities/, mine: [['[name="subject"]', '내 제목']], others: change({ body: '남의 내용', occurredAt: '2026-11-01T00:00:00Z' }), check: notSent('body', 'occurredAt') },
  { name: '견적 조건 수정', path: `/quotes/${QID}`, open: ['수정'], wide: true, server: () => createQuotationServer().fetch, read: 'quotation.read', target: /quotations/, role: 'SALES_REP', mine: [['[name="terms"]', '내 조건']], others: change({ validUntil: '2027-03-03' }), check: notSent('validUntil', 'contactId') },
  {
    name: '연동 품목 매핑', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-line"]'], server: () => fakeFetchOf(createIntegrationFake()), read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpItemId"]', 'ITM-MINE'], ['[name="erpUom"]', 'SET']],
    others: change({ erpUom: 'BOX' }),
    // 연 때의 단위와 다른 값을 적었으므로 내 값을 보낸다
    check: (b) => expect((b.lines as Body[])[0]).toMatchObject({ erpItemId: 'ITM-MINE', erpUom: 'SET' }),
  },
  {
    name: 'ERP 매핑 점검(품목, Item만 고침)', path: '/admin/erp-mapping', open: ['tr[data-row-id="p-1"] button'], server: () => fetchOf(createMappingFake({ items: defaultMappings().map((m) => ({ ...m, version: 1 })) }).handle), read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpItemId"]', 'ITM-MINE']],
    others: change({ erpUom: 'BOX' }),
    check: (b) => expect(b).toMatchObject({ erpId: 'ITM-MINE', erpUom: 'BOX' }),
  },
]);

/** 이미 매핑된 품목의 정정: 처음 읽기부터 ERP 값이 있다 */
const mappedLines = () => {
  const inner = fakeFetchOf(createIntegrationFake());
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    if (!res.ok || (init?.method ?? 'GET') !== 'GET') return res;
    const body = await res.json();
    for (const l of (body as { lines?: { mapping: Body }[] }).lines ?? []) Object.assign(l.mapping, { erpItemId: 'ITM-OLD', erpUom: 'EA' });
    return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
  }) as typeof fetch;
};
describeReloadUntouched([
  {
    name: '연동 품목 매핑 정정(Item만 고침)', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-line"]'], server: mappedLines, read: 'integration.read', target: /integration/, role: 'INTEGRATION_OPERATOR',
    mine: [['[name="erpItemId"]', 'ITM-MINE']],
    others: change({ erpUom: 'BOX' }),
    check: (b) => expect((b.lines as Body[])[0]).toMatchObject({ erpItemId: 'ITM-MINE', erpUom: 'BOX' }),
  },
]);
