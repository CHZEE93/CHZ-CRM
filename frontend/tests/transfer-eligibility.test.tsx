// @vitest-environment jsdom
/** 이관 후보 제한 (P7 §6-2): Lead·영업기회 이관 창은 조회의 종류별 자격 값이 참인 구성원만. 고객사·담당자는 그대로. 가짜 응답 기준 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { MANAGER, header, leadLoaded, openMore, renderLead, setupDom } from './helpers/leadEnv';
import { renderOpportunity } from './helpers/opportunityEnv';

beforeEach(setupDom);
afterEach(() => cleanup());

const member = (userId: string, displayName: string, lead: boolean, opportunity: boolean) => ({ userId, displayName, roles: [{ code: 'SALES_REP', name: '영업 담당자' }], transferEligible: lead && opportunity, leadTransferEligible: lead, opportunityTransferEligible: opportunity });
const MEMBERS = [member('u-a', '갑', true, true), member('u-lead', 'Lead만', true, false), member('u-opp', '기회만', false, true), member('u-none', '자격없음', false, false)];

function lookup<S extends { fetch: typeof fetch }>(server: S): S {
  const inner = server.fetch;
  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).includes('/lookups/assignable-members')) return inner(input, init);
    return new Response(JSON.stringify({ items: MEMBERS }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return server;
}
const names = async () => {
  const d = await screen.findByRole('dialog');
  const select = (await within(d).findByLabelText(/새 소유자/)) as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
  return [...select.options].slice(1).map((o) => o.textContent!.split(' · ')[0]);
};

describe('이관 창의 후보', () => {
  it('Lead: Lead 자격이 있는 사람만', async () => {
    const u = userEvent.setup({ delay: null });
    renderLead('/leads/l-0233', { user: MANAGER, server: lookup(createFakeLeadServer({ role: 'manager' })) });
    await leadLoaded('한울테크');
    await u.click(within(await openMore(u)).getByRole('menuitem', { name: '소유자 이관' }));
    expect(await names()).toEqual(['갑', 'Lead만']);
  });

  it('영업기회: 영업기회 자격이 있는 사람만', async () => {
    const u = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities/op-0412', { user: MANAGER, server: lookup(createFakeOpportunityServer({ role: 'manager' })) });
    await screen.findByRole('heading', { level: 2, name: '라인 증설' });
    await u.click(await within(header()).findByRole('button', { name: '더보기' }));
    await u.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '소유자 이관' }));
    expect(await names()).toEqual(['갑', '기회만']);
  });
});
