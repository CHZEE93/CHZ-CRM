// @vitest-environment jsdom
/** 창·화면 안 편집마다: 남이 먼저 저장 → 화면이 다시 읽음 → 내가 저장 = 412 (forms/basis.ts). 관리·상품 화면은 각 화면 시험에 있다 */
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { createFakeQuotationServer } from '../src/dev/quotation/fakeQuotationServer';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { acceptServer } from './helpers/acceptFromOpportunity';
import { fakeFetchOf } from './helpers/integrationEnv';
import { describeHeldTarget, type HeldSurface } from './helpers/heldTarget';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const customers = () => createFakeCustomerServer({ role: 'manager' }).fetch;
const opps = () => createFakeOpportunityServer().fetch;
const quotes = (role: 'rep' | 'manager') => () => createFakeQuotationServer({ role }).fetch;

const acc = { server: customers, read: 'account.read', target: /\/accounts\/a-0031(\/|$)/ };
const con = { server: customers, read: 'contact.read', target: /\/contacts\/c-0001(\/|$)/ };
const opp = { server: opps, read: 'opportunity.read', target: /\/opportunities\/op-0412(\/|$)/ };
const quote = (id: string, role: 'rep' | 'manager' = 'rep') => ({ path: `/quotes/${id}`, server: quotes(role), read: 'quotation.read', target: new RegExp(`/quotations/${id}(/|$)`), role: role === 'rep' ? ('SALES_REP' as const) : ('SALES_MANAGER' as const) });

const erp = { server: () => fakeFetchOf(createIntegrationFake()), read: 'integration.read', target: /\/integration/, role: 'INTEGRATION_OPERATOR' as const };
/** 새 개정(번호 +100)의 단건은 옛 개정의 내용으로 답한다 */
const newRevisionAccept = () => {
  const inner = acceptServer();
  return ((input: RequestInfo | URL, init?: RequestInit) => inner(String(input).replace(/revisions\/10(\d)/, 'revisions/$1'), init)) as typeof fetch;
};
const quoteSurfaces: HeldSurface[] = [
  { name: '견적 반려', open: ['반려'], ...quote('q-1', 'manager') },
  { name: '견적 철회', open: ['철회'], ...quote('q-3') },
  { name: '견적 발송 기록', open: ['▶ 발송 기록'], ...quote('q-5') },
  { name: '견적 거절 기록', open: ['거절 기록'], ...quote('q-7') },
  { name: '견적 수락 기록', open: ['▶ 고객 수락 기록'], ...quote('q-7') },
  { name: '견적 개정 작성', open: ['개정 작성'], ...quote('q-9') },
  { name: '견적 승인 요청', open: ['▶ 승인 요청'], ...quote('q-3'), noInput: true },
  { name: '견적 승인', open: ['승인'], ...quote('q-1', 'manager'), noInput: true },
];

describeHeldTarget([
  { name: '고객사 수정', path: '/accounts/a-0031', open: ['수정'], ...acc },
  { name: '담당자 비활성화', path: '/contacts/c-0001', open: ['더보기', '비활성화'], ...con },
  { name: '연동 다시 시도', path: '/admin/integrations?request=ir-31', open: ['[data-action="retry"]'], ...erp },
  { name: '연동 품목 매핑', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-line"]'], ...erp },
  { name: '연동 고객 매핑', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-customer"]'], ...erp },
  { name: '영업기회 단계 변경', path: '/opportunities/op-0412', open: ['[data-slot="stage-bar"] [data-stage-id="s-qual"]'], ...opp },
  { name: 'Lead 단계 이동', path: '/leads/l-0233', open: ['[data-slot="stage-bar"] [data-stage-id="QUALIFIED"]'], server: () => createFakeLeadServer({ role: 'manager' }).fetch, read: 'lead.read', target: /\/leads\/l-0233(\/|$)/, noInput: true, closes: true },
  { name: '영업기회 고객 수락 기록', path: '/opportunities/op-0412', open: ['[data-action="acceptLatestQuotation"]'], ...opp, server: () => acceptServer(), role: 'SALES_REP' },
  // 입력 없는 상태 변경 확인 창(독립 리뷰 B2)
  { name: '고객사 보관', path: '/accounts/a-0031', open: ['더보기', '보관'], ...acc, noInput: true },
  ...quoteSurfaces,
]);
describeHeldTarget([{ name: '영업기회 고객 수락 기록(새 개정)', path: '/opportunities/op-0412', open: ['[data-action="acceptLatestQuotation"]'], ...opp, server: () => newRevisionAccept(), role: 'SALES_REP', newRevision: true }]);
// 남이 새 개정을 만든 경우: 새 개정의 version 숫자가 옛 것과 같아도 옛 개정 번호로 간다
describeHeldTarget(quoteSurfaces.map((s) => ({ ...s, name: `${s.name}(새 개정)`, newRevision: true })));
