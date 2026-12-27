/**
 * 실제 백엔드 — 대시보드 단계 건수 = 영업기회 목록 total (V8-FE). **순차 그룹**: ci.sh live 단계가 다른 live 파일이 모두 끝난 뒤 이 파일만 혼자 돌린다(LIVE_SERIAL_TEST_FILE).
 *
 * 왜 따로 도는가: 이 대조는 전역(기업 범위) 건수 두 개 — 집계와 목록 total — 가 같은 시점의 값이어야 한다. 다른 live 파일이 동시에 영업기회를 만들면
 * 두 읽기 사이에 건수가 달라져 단언이 어긋난다(재시도로 덮지 않고 원인인 동시 쓰기를 없앤다 — frontend/docs/test-load-stability.md).
 * 전역 건수·total에 기대는 대조를 더할 때는 이 파일에 둔다(다른 파일에는 두지 않는다: 자기 태그·자기 고객으로 좁힐 수 있으면 좁힌다).
 *
 * 홈 요약 건수(P6)도 여기서 대조한다: 조건은 화면의 `전체 보기` 주소를 각 목록 정의에 그대로 넣어 만들고, 승인 대기 견적과 조치 필요 연동 요청을
 * 1건씩 만들어 건수가 1 늘어나는지 본다(전달 Worker 필요). 순차 파일끼리도 병렬로 돌기 때문에 파일을 나누지 않는다 — 대시보드 대조(읽기 전용)가 끝난 뒤 만든다.
 *
 * 로그인은 `liveSignIn`의 세션 공유(추가 로그인 없음).
 *
 *   CRM_LIVE_API=… CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… CRM_LIVE_DEV_PASSWORD=… npx vitest run tests/live-serial-dashboard.test.ts   (다른 live 파일과 동시에 돌리지 않는다)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PageOpportunityItem, PipelineSummary, HomeSummary, IntegrationRequestSummaryOut, OpportunityDetail, PipelineStageList, QuotationDetail } from '../src/api/generated';
import { buildListParams } from '../src/api/list';
import { HOME_LINKS } from '../src/home/api';
import { parseListState } from '../src/list/listState';
import { prepareOpportunityAction } from '../src/opportunity/api';
import { prepareAcceptQuotation } from '../src/quotation-accept/api';
import { prepareQuotationAction } from '../src/quotation-flow/api';
import { approvalList, approvalState } from '../src/quotation-flow/ApprovalInboxPage';
import { prepareCreateQuotation, preparePutLines, revisionRef } from '../src/quotation/api';
import { makeTaskList } from '../src/task/tasks';
import { liveSignIn } from './helpers/liveClient';
import { makeAccount, makeContact, tagOf } from './helpers/liveRecords';

const base = process.env.CRM_LIVE_API;
const adminEmail = process.env.CRM_LIVE_ADMIN_EMAIL;
const adminPassword = process.env.CRM_LIVE_ADMIN_PASSWORD;
const devPassword = process.env.CRM_LIVE_DEV_PASSWORD;
const repEmail = process.env.CRM_LIVE_REP_EMAIL ?? 'sales-rep@example.invalid';
const managerEmail = process.env.CRM_LIVE_MANAGER_EMAIL ?? 'sales-manager@example.invalid';
const operatorEmail = process.env.CRM_LIVE_OPERATOR_EMAIL ?? 'integration-operator@example.invalid';

type Client = Awaited<ReturnType<typeof liveSignIn>>;

describe.skipIf(!base || !devPassword)('실제 백엔드 — 대시보드 건수 대조 (V8-FE, 순차 그룹)', () => {
  let rep: Client;
  let mgr: Client;

  beforeAll(async () => {
    rep = await liveSignIn(base!, repEmail, devPassword!);
    mgr = await liveSignIn(base!, managerEmail, devPassword!);
  }, 30_000);

  it('단계별 건수는 영업기회 목록(진행 중, 같은 단계)의 total과 같은 정의 — 기간 없음, 영업 담당자는 자기 범위(OWN)', async () => {
    for (const c of [mgr, rep]) {
      const p = (await c.api.get<PipelineSummary>('/reports/pipeline-summary')).data;
      for (const s of p.stages.filter((x) => x.count > 0).slice(0, 4)) {
        const page = (await c.api.get<PageOpportunityItem>('/opportunities', { query: { status: 'OPEN', stageId: s.stageId, pageSize: 1 } })).data;
        expect(page.total, `${s.label}`).toBe(s.count);
      }
    }
  });
});

const paramsOf = (href: string) => new URL(href, 'http://x').searchParams;

describe.skipIf(!base || !adminEmail || !adminPassword || !devPassword)('실제 백엔드 — 홈 건수 대조 (P6, 순차 그룹)', () => {
  const tag = tagOf();
  let rep: Client;
  let mgr: Client;
  let op: Client;
  let admin: Client;
  let mgrId: string;
  let productId: string;
  let stageId: string;
  const home = async (c: Client) => (await c.api.get<HomeSummary>('/home/summary', { query: { limit: 20 } })).data;

  /** 고객 → 기회 → 견적 → 제출 */
  async function submittedQuote(label: string) {
    const acc = await makeAccount(rep, `${tag} ${label} 고객`);
    const contact = await makeContact(rep, acc.id, `${tag} ${label} 담당자`);
    const opp = (await rep.api.prepareCreate<OpportunityDetail>('/opportunities', { name: `${tag} ${label}`, accountId: acc.id, primaryContactId: contact.id }).send()).data;
    await prepareOpportunityAction(rep.api, opp, 'change-stage', { stageId }).send();
    let q = (await prepareCreateQuotation(rep.api, { opportunityId: opp.id, validUntil: '2099-12-31' }).send()).data;
    await preparePutLines(rep.api, revisionRef(q.id, q.latestRevision), { lines: [{ productId, quantity: '1', unitPrice: '1000', discountRate: '0' }] as never }).send();
    q = (await rep.api.get<QuotationDetail>(`/quotations/${q.id}`)).data;
    await prepareQuotationAction(rep.api, q.latestRevision, 'submit').send();
    return { quoteId: q.id, contactId: contact.id };
  }
  const revision = async (c: Client, quoteId: string) => (await c.api.get<never>(`/quotations/${quoteId}/revisions/1`)).data;

  beforeAll(async () => {
    rep = await liveSignIn(base!, repEmail, devPassword!);
    mgr = await liveSignIn(base!, managerEmail, devPassword!);
    op = await liveSignIn(base!, operatorEmail, devPassword!);
    admin = await liveSignIn(base!, adminEmail!, adminPassword!);
    mgrId = (await mgr.api.get<{ user: { id: string } }>('/auth/me')).data.user.id;
    const uomId = (await admin.api.get<{ items: { id: string }[] }>('/lookups/units-of-measure')).data.items[0]!.id;
    productId = (await admin.api.prepareCreate<{ id: string }>('/products', { code: `${tag}-H`, name: `${tag} 품목`, type: 'GOODS', uomId, basePrice: '1000.0000', isSellable: true }).send()).data.id;
    stageId = (await rep.api.get<PipelineStageList>('/pipeline-stages')).data.items.find((s) => s.stageKey === 'PROPOSAL')!.id;
  }, 30_000);

  describe('승인 대기', () => {
    let before: HomeSummary;
    let after: HomeSummary;
    let quoteId: string;
    beforeAll(async () => {
      before = await home(mgr);
      quoteId = (await submittedQuote('H-A')).quoteId;
      after = await home(mgr);
    }, 30_000);

    it('건수가 1 늘고 승인함(전체 보기)의 total과 같다. 상위 N건 안이면 그 견적이 항목에 있다', async () => {
      expect(after.pendingApproval.count).toBe(before.pendingApproval.count! + 1);
      const state = parseListState(approvalState, paramsOf(HOME_LINKS.pendingApproval));
      const page = (await mgr.api.get<{ total: number }>('/quotations', { query: buildListParams({ ...approvalList.toParams(state), pageSize: 1 }) })).data;
      expect(page.total).toBe(after.pendingApproval.count);
      const items = after.pendingApproval.items!;
      // 오래 기다린 순이라 방금 만든 견적은 맨 뒤 — 전체가 상한 안일 때만 항목에 있다
      expect(items.some((i) => i.id === quoteId)).toBe(after.pendingApproval.count! <= after.limit);
    });
  });

  describe('조치 필요', () => {
    let before: HomeSummary;
    let after: HomeSummary;
    let requestId: string;
    beforeAll(async () => {
      const made = await submittedQuote('H-B');
      before = await home(op);
      await prepareQuotationAction(mgr.api, await revision(mgr, made.quoteId), 'approve').send();
      const sent = await prepareQuotationAction(rep.api, await revision(rep, made.quoteId), 'send', {}).send();
      await prepareAcceptQuotation(rep.api, sent.data, { contactId: made.contactId, channel: 'EMAIL', customerAcceptedAt: sent.data.sentAt!, evidenceRef: `DOC-${tag}` }).send();
      requestId = (await rep.api.get<QuotationDetail>(`/quotations/${made.quoteId}`)).data.integration!.requestId;
      // 전달 Worker가 매핑 없는 고객을 조치 필요로 바꿀 때까지
      const deadline = Date.now() + 20_000;
      let status = '';
      while (status !== 'ACTION_REQUIRED' && Date.now() < deadline) {
        status = (await op.api.get<{ status: string }>(`/integration/requests/${requestId}`)).data.status;
        if (status !== 'ACTION_REQUIRED') await new Promise((r) => setTimeout(r, 300));
      }
      after = await home(op);
    }, 30_000);

    it('건수가 1 늘고 연동 요청 조치 필요 건수와 같다. 상위 N건 안이면 그 요청이 항목에 있다', async () => {
      expect(after.actionRequired.count).toBe(before.actionRequired.count! + 1);
      expect(paramsOf(HOME_LINKS.actionRequired).get('status')).toBe('ACTION_REQUIRED');
      const s = (await op.api.get<IntegrationRequestSummaryOut>('/integration/requests/summary')).data;
      expect(s.byStatus.find((x) => x.status === 'ACTION_REQUIRED')!.count).toBe(after.actionRequired.count);
      expect(after.actionRequired.items!.some((i) => i.id === requestId)).toBe(after.actionRequired.count! <= after.limit);
    });
  });

  describe('오늘·지난 할 일', () => {
    let s: HomeSummary;
    beforeAll(async () => {
      s = await home(mgr);
    }, 30_000);

    it('건수는 Task 목록(내 할 일 + 같은 기한 필터)의 total과 같다', async () => {
      const list = makeTaskList(mgrId, true);
      for (const area of ['today', 'overdue'] as const) {
        const params = list.toParams(parseListState(list.state, paramsOf(HOME_LINKS[area])));
        const page = (await mgr.api.get<{ total: number }>('/tasks', { query: buildListParams({ ...params, pageSize: 1 }) })).data;
        expect(page.total, area).toBe(s[area].count);
      }
    });
  });
});
