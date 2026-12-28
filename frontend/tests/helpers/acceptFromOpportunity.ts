// 영업기회 `고객 수락 기록` 창을 여는 가짜 서버(QA2-P7-09) — narrowed-view, lost-input-matrix
import { createFakeOpportunityServer } from '../../src/dev/opportunity/fakeOpportunityServer';
import { createFakeQuotationServer } from '../../src/dev/quotation/fakeQuotationServer';
import { json, problem } from './fakeFetch';

/** 가짜 견적 서버의 q-7(발송)을 가짜 영업기회 op-0412의 견적으로 보인다 */
export function acceptServer(state: { list: 'ok' | 'gone' | 'empty' | 'down' } = { list: 'ok' }): typeof fetch {
  const quotes = createFakeQuotationServer({ role: 'rep' }).fetch;
  const opps = createFakeOpportunityServer().fetch;
  const quote = async () => (await (await quotes('/api/v1/quotations/q-7')).json()) as { account: unknown; latestRevisionNo: number; quoteNumber: string };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    if (url.pathname.endsWith('/quotations') && url.searchParams.get('opportunityId')) {
      if (state.list === 'gone') return problem(404, 'NOT_FOUND');
      if (state.list === 'down') return problem(500, 'INTERNAL_ERROR');
      const q = await quote();
      const items = state.list === 'empty' ? [] : [{ id: 'q-7', latestRevisionNo: q.latestRevisionNo, quoteNumber: q.quoteNumber, effectiveStatus: 'SENT' }];
      return json({ items, total: items.length, page: 1, pageSize: 2 });
    }
    if (/\/(quotations|contacts)(\/|$)/.test(url.pathname)) return quotes(input, init);
    const res = await opps(input, init);
    if (!url.pathname.endsWith('/opportunities/op-0412') || !res.ok) return res;
    const body = (await res.json()) as { availableActions: unknown[] };
    return json({ ...body, account: (await quote()).account, availableActions: [...body.availableActions, { action: 'acceptLatestQuotation', enabled: true, reasonCode: null }] });
  }) as typeof fetch;
}
