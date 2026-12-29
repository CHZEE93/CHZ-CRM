// @vitest-environment jsdom
/**
 * 입력 미저장 안내 — 입력이 열리는 창·폼마다 대상이 없어지거나(404) 권한이 없어지거나(403) 조회 범위가 줄 때
 * "입력이 남아 있거나, 저장되지 않았다는 안내가 보인다"를 확인한다(screen-spec §10, P7-QA-15). 실제 셸·인증으로 돌리고,
 * 바뀐 뒤의 응답은 늦게 온다 — 곧바로 답하면 그 사이의 '불러오는 중' 화면이 그려지지 않아 창이 내려가는 것을 놓친다.
 * 가짜 서버로만 본 것이다.
 */
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeActivityServer } from '../src/dev/activity/fakeActivityServer';
import { createFakeCustomerServer } from '../src/dev/customer/fakeCustomerServer';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { createFakeQuotationServer } from '../src/dev/quotation/fakeQuotationServer';
import { createFakeTaskServer } from '../src/dev/task/fakeTaskServer';
import { INPUT_LOST_TEXT } from '../src/forms/unsaved';
import { createIntegrationFake } from '../scripts/integration-fake.mjs';
import { acceptServer } from './helpers/acceptFromOpportunity';
import { fakeFetchOf } from './helpers/integrationEnv';
import { describeDroppedWhileSaving, describeLostSurvivesRecheck, describeSaveRefused, describeSaveRefusedReshaped, run, TRIGGERS, type Surface } from './helpers/lostInput';
import { createQuotationServer, QID } from './helpers/quotationEnv';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const customers = () => createFakeCustomerServer({ role: 'manager' }).fetch;
const leads = () => createFakeLeadServer({ role: 'manager' }).fetch;
const opps = () => createFakeOpportunityServer().fetch;
const tasks = () => createFakeTaskServer().fetch;
const quotes = (role: 'rep' | 'manager') => () => createFakeQuotationServer({ role }).fetch;
const activities = () => createFakeActivityServer(createFakeCustomerServer({ role: 'manager' })).fetch;

const acc = { server: customers, read: 'account.read', target: /\/accounts\/a-0031(\/|$)/ };
const con = { server: customers, read: 'contact.read', target: /\/contacts\/c-0001(\/|$)/ };
const lead = { server: leads, read: 'lead.read', target: /\/leads\/l-023\d(\/|$)/ };
const opp = { server: opps, read: 'opportunity.read', target: /\/opportunities\/op-0412(\/|$)/ };
const task = { server: tasks, read: 'task.read', target: /\/tasks\/t-1(\/|$)/ };
const quote = (id: string, role: 'rep' | 'manager' = 'rep') => ({ path: `/quotes/${id}`, server: quotes(role), read: 'quotation.read', target: new RegExp(`/quotations/${id}(/|$)`), role: role === 'rep' ? ('SALES_REP' as const) : ('SALES_MANAGER' as const) });

/** 가짜 고객 서버는 `log-activity`를 주지 않는다 — 고객사 상세에 더해 활동 탭의 등록 창을 연다 */
const loggable = () => {
  const inner = activities();
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    if (!/\/accounts\/a-0031$/.test(new URL(String(input), 'http://x').pathname) || !res.ok) return res;
    const body = (await res.json()) as { availableActions: unknown[] };
    return new Response(JSON.stringify({ ...body, availableActions: [...body.availableActions, { action: 'log-activity', enabled: true, reasonCode: null }, { action: 'add-task', enabled: true, reasonCode: null }] }), { status: res.status, headers: res.headers });
  }) as typeof fetch;
};

const erp = { server: () => fakeFetchOf(createIntegrationFake()), read: 'integration.read', target: /\/integration[^/]*\/(requests\/)?ir-31(\/|$)/, role: 'INTEGRATION_OPERATOR' as const };

const SURFACES: Surface[] = [
  { name: '고객사 등록', path: '/accounts', open: ['＋ 신규 고객사'], ...acc, target: /\/accounts$/ },
  { name: '고객사 수정', path: '/accounts/a-0031', open: ['수정'], ...acc },
  { name: '담당자 추가', path: '/accounts/a-0031', open: ['더보기', '＋ 담당자 추가'], ...acc },
  { name: '고객사 이관', path: '/accounts/a-0031', open: ['더보기', '소유자 이관'], ...acc },
  { name: '담당자 수정', path: '/contacts/c-0001', open: ['수정'], ...con },
  { name: '담당자 이관', path: '/contacts/c-0001', open: ['더보기', '소유자 이관'], ...con },
  { name: '담당자 비활성화', path: '/contacts/c-0001', open: ['더보기', '비활성화'], ...con },
  { name: '활동 등록(고객사 활동 탭)', path: '/accounts/a-0031', open: ['활동', '[data-action="create-activity"]'], server: loggable, read: 'account.read', target: acc.target },
  { name: '견적 조건 수정', open: ['수정'], wide: true, path: `/quotes/${QID}`, server: () => createQuotationServer().fetch, read: 'quotation.read', target: new RegExp(`/quotations/${QID}(/|$)`), role: 'SALES_REP' },
  { name: '연동 다시 시도', path: '/admin/integrations?request=ir-31', open: ['[data-action="retry"]'], ...erp },
  { name: '연동 품목 매핑', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-line"]'], ...erp },
  { name: '연동 고객 매핑', path: '/admin/integrations?request=ir-31', open: ['[data-action="map-customer"]'], ...erp },
  { name: 'Lead 등록', path: '/leads', open: ['＋ 신규 Lead'], ...lead, target: /\/leads$/ },
  { name: 'Lead 수정', path: '/leads/l-0233', open: ['수정'], ...lead },
  { name: 'Lead 전환', path: '/leads/l-0231', open: ['▶ 전환'], ...lead },
  { name: 'Lead 부적격', path: '/leads/l-0233', open: ['부적격 처리'], ...lead },
  { name: 'Lead 이관', path: '/leads/l-0233', open: ['더보기', '소유자 이관'], ...lead },
  { name: 'Lead 재개', path: '/leads/l-0234', open: ['재개'], ...lead },
  { name: '영업기회 등록', path: '/opportunities', open: ['＋ 신규 영업기회'], ...opp, target: /\/opportunities$/ },
  { name: '영업기회 수정', path: '/opportunities/op-0412', open: ['수정'], ...opp },
  { name: '영업기회 실패 처리', path: '/opportunities/op-0412', open: ['실패 처리'], ...opp },
  { name: '영업기회 단계 역행 사유', path: '/opportunities/op-0412', open: ['[data-slot="stage-bar"] [data-stage-id="s-qual"]'], ...opp },
  { name: '활동 수정', path: '/activities', open: ['사양 협의', '수정'], server: activities, read: 'activity.read', target: /\/activities\/[^/]+$/ },
  { name: 'Task 등록', path: '/tasks', open: ['＋ 신규 Task'], ...task, target: /\/tasks$/ },
  { name: 'Task 수정(서랍)', path: '/tasks?task=t-1', open: ['더보기', '수정'], ...task },
  { name: 'Task 기한 변경', path: '/tasks?task=t-1', open: ['기한 변경'], ...task },
  { name: 'Task 취소', path: '/tasks?task=t-1', open: ['Task 취소'], ...task },
  { name: 'Task 완료', path: '/tasks?task=t-1', open: ['완료 처리'], ...task },
  { name: '견적 품목(화면 안 편집)', open: [], wide: true, path: `/quotes/${QID}`, server: () => createQuotationServer().fetch, read: 'quotation.read', target: new RegExp(`/quotations/${QID}(/|$)`), role: 'SALES_REP' },
  { name: '견적 철회', open: ['철회'], ...quote('q-3') },
  { name: '견적 발송 기록', open: ['▶ 발송 기록'], ...quote('q-5') },
  { name: '견적 거절 기록', open: ['거절 기록'], ...quote('q-7') },
  { name: '견적 수락 기록', open: ['▶ 고객 수락 기록'], ...quote('q-7') },
  { name: '견적 반려', open: ['반려'], ...quote('q-1', 'manager') },
];

// 적을 칸이 없는 확인 창(고객사 보관, 영업기회 단계 이동, 견적 승인 요청·승인)은 잃을 입력이 없어 넣지 않는다
describe.each(TRIGGERS)('%s', (trigger) => {
  it.each(SURFACES)('$name — 입력이 남거나 안내가 보인다', async (s) => {
    const { kept, notice } = await run(s, trigger);
    process.stdout.write(`MATRIX\t${s.name}\t${trigger}\t${kept ? '입력 남음' : notice ? '안내' : '말없이 사라짐'}${kept && notice ? '+안내' : ''}\n`);
    expect(kept || notice, '입력이 사라졌는데 안내가 없다').toBe(true);
    expect(kept && notice, '입력이 남았는데 저장되지 않았다고 알린다').toBe(false);
  });
});

describe('셸의 안내 — 화면은 계속 보이는데 창이 내려간 경우', () => {
  const lead = SURFACES.find((s) => s.name === 'Lead 수정')!;

  it('다른 화면으로 옮기면 남지 않는다', async () => {
    await run(lead, '범위 축소(계속 보임)');
    const user = userEvent.setup();
    expect(screen.getByRole('button', { name: '안내 닫기' })).toBeTruthy();
    await user.click(screen.getByRole('link', { name: '영업기회' }));
    await waitFor(() => expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT));
  });

  it('닫기 버튼으로 닫는다', async () => {
    await run(lead, '범위 축소(계속 보임)');
    await userEvent.setup().click(screen.getByRole('button', { name: '안내 닫기' }));
    expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT);
  });

  it('사용자가 먼저 창을 닫았으면 범위가 줄어도 안내가 없다', async () => {
    await run(lead, '범위 축소(계속 보임)', { closeFirst: true });
    expect(document.body.textContent).not.toContain(INPUT_LOST_TEXT);
  });
});

describe('저장이 404·403이면 창 안에 보이고 입력이 남는다(창이 내려가지 않는 경우)', () => {
  const edit: Surface = { name: '활동 수정', path: '/activities', open: ['사양 협의', '수정'], server: activities, read: 'activity.read', target: /\/activities\/[^/]+$/ };
  it.each([404, 403] as const)('활동 수정 — %i', async (status) => {
    const { kept, alert } = await run(edit, null, { saveStatus: status });
    expect(kept).toBe(true);
    expect(alert).not.toBe('');
  });
});

// 저장이 거절된 뒤(QA2-P7-04). 등록 창(대상이 아직 없다)과 PM 예외인 활동 수정은 뺀다
const CREATE = ['고객사 등록', '담당자 추가', '활동 등록(고객사 활동 탭)', 'Lead 등록', '영업기회 등록', 'Task 등록'];
describeSaveRefused(SURFACES.filter((s) => !CREATE.includes(s.name) && s.name !== '활동 수정'));

// 활동 수정은 단건 조회가 없어 창이 남는다(PM 예외)
describeLostSurvivesRecheck(SURFACES.filter((s) => s.name !== '활동 수정'));

// 적을 칸이 없거나 앞의 표에 없던 행위 창 — 내려갈 때 잃는 입력이 없으면 줄도 없다
describeSaveRefused([
  { name: '고객사 보관', path: '/accounts/a-0031', open: ['더보기', '보관'], ...acc, noInput: true },
  { name: '견적 승인 요청', open: ['▶ 승인 요청'], ...quote('q-3'), noInput: true },
  { name: '견적 승인', open: ['승인'], ...quote('q-1', 'manager'), noInput: true },
  { name: '영업기회 이관', path: '/opportunities/op-0412', open: ['더보기', '소유자 이관'], ...opp, server: () => createFakeOpportunityServer({ role: 'manager' }).fetch },
  { name: '영업기회 재개', path: '/opportunities/op-0421', open: ['재개'], ...opp, target: /\/opportunities\/op-0421(\/|$)/, server: () => createFakeOpportunityServer({ role: 'manager' }).fetch },
]);

// 다시 읽은 200이 전과 다른 모양(QA2-P7-09): 수정 권한 빠짐·상태 바뀜은 모든 화면, 요약 보기는 고객사·담당자 화면에서 여는 창 전부
const REFUSED: (Surface & { noInput?: boolean })[] = [
  ...SURFACES.filter((s) => !CREATE.includes(s.name) && s.name !== '활동 수정'),
  { name: '고객사 보관', path: '/accounts/a-0031', open: ['더보기', '보관'], ...acc, noInput: true },
  { name: '견적 승인 요청', open: ['▶ 승인 요청'], ...quote('q-3'), noInput: true },
  { name: '견적 승인', open: ['승인'], ...quote('q-1', 'manager'), noInput: true },
  { name: '영업기회 이관', path: '/opportunities/op-0412', open: ['더보기', '소유자 이관'], ...opp, server: () => createFakeOpportunityServer({ role: 'manager' }).fetch },
  { name: '영업기회 고객 수락 기록', path: '/opportunities/op-0412', open: ['[data-action="acceptLatestQuotation"]'], ...opp, server: () => acceptServer(), role: 'SALES_REP' },
];
describeSaveRefusedReshaped(REFUSED);
describeSaveRefusedReshaped(
  [
    ...REFUSED.filter((s) => s.read === 'account.read' || s.read === 'contact.read'),
    ...SURFACES.filter((s) => s.name === '담당자 추가' || s.name === '활동 등록(고객사 활동 탭)'),
    { name: '고객사 Task 등록(상세 패널)', path: '/accounts/a-0031', open: ['[data-action="add-task"]'], ...acc, server: loggable },
  ],
  ['summary'],
);

// 저장이 진행 중일 때 창이 내려가는 순서(QA2-P7-08)
const SAVING = ['영업기회 수정', 'Lead 수정', 'Task 수정(서랍)', '견적 품목(화면 안 편집)', '고객사 수정', '담당자 수정', 'Task 취소', 'Task 완료', '견적 반려'];
describeDroppedWhileSaving(SURFACES.filter((s) => SAVING.includes(s.name)));
