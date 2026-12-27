/**
 * 실제 백엔드 — 홈 요약 영역 노출·Task 영역 (P6, api-conventions §10.1) · 마스터 ERP 매핑 (§10.2). ci.sh live 단계가 돌린다.
 * 전역 건수에 기대지 않는다(건수 대조는 `live-serial-home.test.ts`). 로그인은 `liveSignIn`의 세션 공유(이 파일이 늘리는 로그인 없음).
 *
 *   CRM_LIVE_API=… CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… CRM_LIVE_DEV_PASSWORD=… npx vitest run tests/live-home-mapping.test.ts
 *
 * 반복 실행 가능: 고객·품목·Task·ERP ID는 실행마다 새로 만든다. 값은 가상이다.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { HomeSummary, TaskDetail } from '../src/api/generated';
import { prepareMasterMapping, type MappingItem } from '../src/integration/mappingApi';
import { liveSignIn } from './helpers/liveClient';
import { failure, fieldsOf, makeAccount, tagOf } from './helpers/liveRecords';

const base = process.env.CRM_LIVE_API;
const adminEmail = process.env.CRM_LIVE_ADMIN_EMAIL;
const adminPassword = process.env.CRM_LIVE_ADMIN_PASSWORD;
const devPassword = process.env.CRM_LIVE_DEV_PASSWORD;
const repEmail = process.env.CRM_LIVE_REP_EMAIL ?? 'sales-rep@example.invalid';
const managerEmail = process.env.CRM_LIVE_MANAGER_EMAIL ?? 'sales-manager@example.invalid';
const operatorEmail = process.env.CRM_LIVE_OPERATOR_EMAIL ?? 'integration-operator@example.invalid';

type Client = Awaited<ReturnType<typeof liveSignIn>>;
type Page = { items: MappingItem[]; total: number };
const digits = () => String(Math.floor(10_000_000 + Math.random() * 89_999_999));

describe.skipIf(!base || !adminEmail || !adminPassword || !devPassword)('실제 백엔드 — 홈 요약·ERP 매핑 (P6)', () => {
  const tag = tagOf();
  let rep: Client;
  let mgr: Client;
  let op: Client;
  let admin: Client;
  const home = async (c: Client) => (await c.api.get<HomeSummary>('/home/summary', { query: { limit: 20 } })).data;
  const list = async (targetType: MappingItem['targetType'], q: string) => (await op.api.get<Page>('/integration/mappings', { query: { targetType, q } })).data;

  beforeAll(async () => {
    rep = await liveSignIn(base!, repEmail, devPassword!);
    mgr = await liveSignIn(base!, managerEmail, devPassword!);
    op = await liveSignIn(base!, operatorEmail, devPassword!);
    admin = await liveSignIn(base!, adminEmail!, adminPassword!);
  }, 30_000);

  describe('홈 요약', () => {
    let summaries: Record<'rep' | 'mgr' | 'op' | 'admin', HomeSummary>;
    let past: TaskDetail;
    let todays: TaskDetail;
    beforeAll(async () => {
      const acc = await makeAccount(mgr, `${tag} 홈 고객`);
      const mgrId = (await mgr.api.get<{ user: { id: string } }>('/auth/me')).data.user.id;
      const { asOfDate } = await home(mgr);
      // 지난 할 일은 오래된 것부터 — 나중 실행일수록 더 오래된 시각이어야 앞쪽에 온다
      const dueAt = new Date(Date.UTC(1990, 0, 1) - (Date.now() - Date.UTC(2026, 0, 1))).toISOString();
      const create = async (body: Record<string, unknown>) => (await mgr.api.prepareCreate<TaskDetail>('/tasks', { accountId: acc.id, ownerUserId: mgrId, ...body }).send()).data;
      past = await create({ title: `${tag} 지난 할 일`, dueAt });
      todays = await create({ title: `${tag} 오늘 할 일`, dueDate: asOfDate });
      summaries = { rep: await home(rep), mgr: await home(mgr), op: await home(op), admin: await home(admin) };
    }, 30_000);

    it('역할별 영역 노출: 권한 없는 영역은 available false·count·items null', () => {
      const flags = (s: HomeSummary) => [s.today.available, s.overdue.available, s.pendingApproval.available, s.actionRequired.available];
      expect(flags(summaries.rep)).toEqual([true, true, false, false]);
      expect(flags(summaries.mgr)).toEqual([true, true, true, false]);
      expect(flags(summaries.op)).toEqual([false, false, false, true]);
      expect(flags(summaries.admin)).toEqual([false, false, false, false]);
      expect(summaries.admin.today).toEqual({ available: false, count: null, items: null });
    });

    it('내가 만든 Task가 오늘 할 일·지난 할 일 영역에 나타난다(다른 담당자에게는 안 보인다)', () => {
      const ids = (s: HomeSummary, area: 'today' | 'overdue') => (s[area].items ?? []).map((t) => t.id);
      expect(ids(summaries.mgr, 'today')).toContain(todays.id);
      expect(ids(summaries.mgr, 'overdue')).toContain(past.id);
      expect(ids(summaries.rep, 'today')).not.toContain(todays.id);
      expect(ids(summaries.rep, 'overdue')).not.toContain(past.id);
    });
  });

  describe('마스터 ERP 매핑', () => {
    const erpId = `ERP-C-${digits()}`;
    let before: MappingItem;
    let second: MappingItem;
    let product: MappingItem;
    let version = 0;
    beforeAll(async () => {
      await makeAccount(rep, `${tag} 매핑 A`);
      await makeAccount(rep, `${tag} 매핑 B`);
      const uomId = (await admin.api.get<{ items: { id: string }[] }>('/lookups/units-of-measure')).data.items[0]!.id;
      await admin.api.prepareCreate('/products', { code: `${tag}-M`, name: `${tag} 매핑 품목`, type: 'GOODS', uomId, basePrice: '1000.0000', isSellable: true }).send();
      before = (await list('CUSTOMER', `${tag} 매핑 A`)).items[0]!;
      second = (await list('CUSTOMER', `${tag} 매핑 B`)).items[0]!;
      product = (await list('PRODUCT', `${tag}-M`)).items[0]!;
    }, 30_000);

    it('등록 → 목록에 반영: 미매핑(version 0)에서 정상으로, 등록한 ERP ID로도 검색된다', async () => {
      expect(before).toMatchObject({ mappingStatus: 'UNMAPPED', erpId: null, version: 0 });
      const saved = await prepareMasterMapping(op.api, before, { erpId }).send();
      version = saved.data.version;
      expect(saved.data).toMatchObject({ id: before.id, mappingStatus: 'MAPPED', erpId });
      expect(saved.etag).toBe(`"${version}"`);
      const found = await list('CUSTOMER', erpId);
      expect(found.items).toHaveLength(1);
      expect(found.items[0]).toMatchObject({ id: before.id, erpId, version });
      expect(found.items[0]!.mappingUpdatedBy?.name).toBeTruthy();
    });

    it('낡은 version은 412 VERSION_CONFLICT, 받은 version으로는 정정된다', async () => {
      const stale = await failure(prepareMasterMapping(op.api, before, { erpId: `ERP-C-${digits()}` }).send());
      expect(stale.problem).toMatchObject({ status: 412, code: 'VERSION_CONFLICT' });
      const saved = await prepareMasterMapping(op.api, { ...before, version }, { erpId }).send();
      expect(saved.data.erpId).toBe(erpId);
    });

    it('다른 고객에 연결된 ERP ID는 422 EXTERNAL_ID_ALREADY_LINKED(칸 erpId)', async () => {
      const dup = await failure(prepareMasterMapping(op.api, second, { erpId }).send());
      expect(dup.problem).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
      expect(fieldsOf(dup)).toContain('erpId:EXTERNAL_ID_ALREADY_LINKED');
    });

    it('고객에 erpUom은 422 INVALID_VALUE, 공백 ERP ID는 422 REQUIRED, 없는 대상은 404', async () => {
      const uom = await failure(prepareMasterMapping(op.api, second, { erpId: `ERP-C-${digits()}`, erpUom: 'EA' }).send());
      expect(fieldsOf(uom)).toContain('erpUom:INVALID_VALUE');
      const blank = await failure(prepareMasterMapping(op.api, second, { erpId: '   ' }).send());
      expect(fieldsOf(blank)).toContain('erpId:REQUIRED');
      const gone = await failure(prepareMasterMapping(op.api, { ...second, id: '00000000-0000-0000-0000-000000000000' }, { erpId: `ERP-C-${digits()}` }).send());
      expect(gone.problem.status).toBe(404);
    });

    it('품목: ERP ID와 단위를 함께 저장하고 목록에 반영, 영업 담당자는 403', async () => {
      const item = `ERP-I-EA-${digits()}`;
      const saved = await prepareMasterMapping(op.api, product, { erpId: item, erpUom: 'EA' }).send();
      expect(saved.data).toMatchObject({ erpId: item, erpUom: 'EA', mappingStatus: 'MAPPED' });
      expect((await list('PRODUCT', item)).items.map((m) => m.id)).toEqual([product.id]);
      const denied = await failure(rep.api.get('/integration/mappings', { query: { targetType: 'PRODUCT' } }));
      expect(denied.problem.status).toBe(403);
    });
  });
});
