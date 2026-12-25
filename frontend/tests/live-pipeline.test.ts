/**
 * 실제 백엔드 — 파이프라인 단계 관리 (P6 FE-B1, 계약 2efc006). **순차 그룹에서만 돌린다**: 단계 설정은 기업 전체 값이라
 * 다른 live 파일과 동시에 바꾸면 그쪽 대조가 흔들린다(ci.sh의 LIVE_SERIAL_TEST_FILE, 순차 그룹 안에서도 다른 파일과 겹치지 않게).
 * 역할: 운영 관리자 = `CRM_LIVE_ADMIN_*`(단계 관리), 영업 담당자·영업 관리자 = `CRM_LIVE_DEV_PASSWORD`(영업기회·보고서).
 * 시드 단계는 이름을 바꾸지 않고 끄지 않는다. 바꾸는 값(발송 가능 여부·순서)은 같은 시험이나 `afterAll`에서 되돌린다.
 * 시험이 만든 단계는 지울 수 없어(삭제 없음) 끝에 비활성화한다.
 * 다루지 않는 것: 409 OPEN_STAGE_REQUIRED(시드 단계의 열린 영업기회를 모두 옮겨야 만들 수 있다 — Backend 시험이 맡는다).
 *
 *   CRM_LIVE_API=… CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… CRM_LIVE_DEV_PASSWORD=… npx vitest run tests/live-pipeline.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moved, PIPELINE_PATH, preparePatchStage, prepareCreateStage, prepareStageActive, putStageOrder, type AdminStage, type Pipeline } from '../src/admin/pipeline';
import { createApiClient } from '../src/api';
import type { PipelineStageList, PipelineSummary, StageHistoryList } from '../src/api/generated';
import { isStageRejected, type OpportunityDetail } from '../src/opportunity/api';
import { liveSignIn } from './helpers/liveClient';
import { failure, fieldsOf, loseOpportunity, makeAccount, makeOpportunity, tagOf } from './helpers/liveRecords';

const base = process.env.CRM_LIVE_API;
const adminEmail = process.env.CRM_LIVE_ADMIN_EMAIL;
const adminPassword = process.env.CRM_LIVE_ADMIN_PASSWORD;
const devPassword = process.env.CRM_LIVE_DEV_PASSWORD;
const repEmail = process.env.CRM_LIVE_REP_EMAIL ?? 'sales-rep@example.invalid';
const managerEmail = process.env.CRM_LIVE_MANAGER_EMAIL ?? 'sales-manager@example.invalid';

type Client = Awaited<ReturnType<typeof liveSignIn>>;

describe.skipIf(!base || !adminEmail || !adminPassword || !devPassword)('실제 백엔드 — 파이프라인 단계 관리 (P6 FE-B1)', () => {
  let admin: Client;
  let rep: Client;
  let manager: Client;
  const t = tagOf();
  const label = `대조단계${t}`;
  let mine: string; // 시험이 만든 단계 id
  let original: AdminStage[];
  let opp: { id: string; version: number };

  const read = async () => (await admin.api.get<Pipeline>(PIPELINE_PATH)).data;
  const stageOf = (p: Pipeline, id: string) => p.stages.find((s) => s.id === id)!;
  const open = (p: Pipeline) => p.stages.filter((s) => s.category === 'OPEN');
  const reason = (s: AdminStage, action: string) => s.availableActions.find((a) => a.action === action)?.reasonCode ?? null;
  const patch = async (id: string, body: { label?: string; allowsQuoteSend?: boolean }) => (await preparePatchStage(admin.api, await read(), id, body).send()).data;
  const setActive = async (id: string, active: boolean) => (await prepareStageActive(admin.api, await read(), id, active).send()).data;
  const detail = async () => (await manager.api.get<OpportunityDetail>(`/opportunities/${opp.id}`)).data;
  const move = async (stageId: string, note?: string) => {
    const o = await detail();
    return (await manager.api.prepareAction<OpportunityDetail>(`/opportunities/${o.id}/actions/change-stage`, o, { stageId, ...(note ? { reason: note } : {}) }).send()).data;
  };

  beforeAll(async () => {
    admin = await liveSignIn(base!, adminEmail!, adminPassword!);
    rep = await liveSignIn(base!, repEmail, devPassword!);
    manager = await liveSignIn(base!, managerEmail, devPassword!);
    original = open(await read());
    const account = await makeAccount(manager, `대조단계고객${t}`);
    opp = await makeOpportunity(manager, account.id, `대조단계기회${t}`);
  }, 30_000);

  afterAll(async () => {
    if (!admin) return;
    for (const s of original) {
      if (stageOf(await read(), s.id).allowsQuoteSend !== s.allowsQuoteSend) await patch(s.id, { allowsQuoteSend: s.allowsQuoteSend });
    }
    const o = await detail();
    if (o.status === 'OPEN' && !original.some((s) => s.id === o.stage.id)) await move(original.at(-1)!.id, '대조 정리');
    const now = await read();
    for (const s of open(now).filter((x) => x.isActive && x.label.includes(t))) await setActive(s.id, false);
    const after = await read();
    const ids = [...original.map((s) => s.id), ...open(after).filter((s) => !original.some((x) => x.id === s.id)).map((s) => s.id)];
    await putStageOrder(admin.api, after, { stageIds: ids });
  }, 30_000);

  // ------------------------------------------------------------ 권한·응답
  it('권한 없는 역할(영업 담당자)은 403, 응답 모양', async () => {
    expect((await failure(rep.api.get(PIPELINE_PATH))).problem.status).toBe(403);
    const p = await read();
    expect(Object.keys(p).sort()).toEqual(['id', 'name', 'stages', 'version']);
    expect(Object.keys(p.stages[0]!).sort()).toEqual(['allowsQuoteSend', 'availableActions', 'category', 'id', 'isActive', 'label', 'openOpportunityCount', 'sortOrder', 'stageKey']);
  });

  // ------------------------------------------------------------ 추가·표시명
  it('추가: 응답을 잃은 뒤 같은 키로 다시 보내면 하나만 생기고, 표시명은 자른 값', async () => {
    let drop = true;
    const lossy = createApiClient({
      baseUrl: `${base}/api/v1`,
      fetch: async (input, init) => {
        const res = await admin.fetch(input, init);
        if (drop) {
          drop = false;
          throw new TypeError('response lost');
        }
        return res;
      },
      getCsrfToken: admin.csrf,
      onUnauthenticated: () => {},
    });
    const sub = prepareCreateStage(lossy, await read(), { label: `  ${label}  `, allowsQuoteSend: true });
    await failure(sub.send());
    const p = (await sub.resend()).data;
    const made = p.stages.filter((s) => s.label === label);
    expect(made).toHaveLength(1);
    mine = made[0]!.id;
  });

  it('표시명 422: 공백만 REQUIRED / 101자 TOO_LONG / 중복 INVALID_VALUE, 앞뒤 공백 포함 100자는 저장', async () => {
    const p = await read();
    const send = (value: string) => failure(prepareCreateStage(admin.api, p, { label: value, allowsQuoteSend: false }).send());
    expect(fieldsOf(await send('   '))).toEqual(['label:REQUIRED']);
    expect(fieldsOf(await send('가'.repeat(101)))).toEqual(['label:TOO_LONG']);
    expect(fieldsOf(await send(` ${original[0]!.label} `))).toEqual(['label:INVALID_VALUE']);
    const long = `${t}${'가'.repeat(100 - t.length)}`;
    const saved = await patch(mine, { label: `  ${long}  ` });
    expect(stageOf(saved, mine).label).toBe(long);
    await patch(mine, { label });
  });

  // ------------------------------------------------------------ If-Match·순서
  it('412: 옛 버전 / 428: If-Match 없음', async () => {
    const p = await read();
    const stale = await failure(preparePatchStage(admin.api, { ...p, version: p.version - 1 }, mine, { label }).send());
    expect(stale.problem).toMatchObject({ status: 412, code: 'VERSION_CONFLICT', currentVersion: p.version });
    const res = await admin.fetch(`${base}/api/v1${PIPELINE_PATH}/stages/${mine}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.csrf()! },
      body: JSON.stringify({ label }),
    });
    expect(res.status).toBe(428);
  });

  it('순서: 진행 단계 전체를 저장, 빠지면 422 stageIds', async () => {
    const p = await read();
    const ids = open(p).map((s) => s.id);
    const e = await failure(putStageOrder(admin.api, p, { stageIds: ids.slice(1) }));
    expect(e.problem.status).toBe(422);
    expect(fieldsOf(e)).toEqual(['stageIds:INVALID_VALUE']);
    const next = moved(ids, ids.indexOf(mine), 0);
    const saved = (await putStageOrder(admin.api, p, { stageIds: next })).data;
    expect(open(saved).map((s) => s.id)).toEqual(next);
    expect(saved.version).toBeGreaterThan(p.version);
    await putStageOrder(admin.api, saved, { stageIds: ids });
  });

  // ------------------------------------------------------------ 보호·발송 단계
  it('성공·실패 단계: 사유 STAGE_PROTECTED, 발송 변경·비활성화는 409', async () => {
    const p = await read();
    const won = p.stages.find((s) => s.category === 'WON')!;
    expect([reason(won, 'deactivate'), reason(won, 'reactivate')]).toEqual(['STAGE_PROTECTED', 'STAGE_PROTECTED']);
    expect((await failure(preparePatchStage(admin.api, p, won.id, { allowsQuoteSend: true }).send())).problem).toMatchObject({ status: 409, code: 'STAGE_PROTECTED' });
    expect((await failure(prepareStageActive(admin.api, p, won.id, false).send())).problem).toMatchObject({ status: 409, code: 'STAGE_PROTECTED' });
  });

  it('발송 가능한 마지막 단계는 끄지도 발송을 끄지도 못한다(409 QUOTE_SEND_STAGE_REQUIRED)', async () => {
    const others = original.filter((s) => s.allowsQuoteSend);
    try {
      for (const s of others) await patch(s.id, { allowsQuoteSend: false });
      const p = await read();
      expect(reason(stageOf(p, mine), 'deactivate')).toBe('QUOTE_SEND_STAGE_REQUIRED');
      expect((await failure(prepareStageActive(admin.api, p, mine, false).send())).problem.code).toBe('QUOTE_SEND_STAGE_REQUIRED');
      expect((await failure(preparePatchStage(admin.api, p, mine, { allowsQuoteSend: false }).send())).problem.code).toBe('QUOTE_SEND_STAGE_REQUIRED');
    } finally {
      for (const s of others) await patch(s.id, { allowsQuoteSend: true });
    }
  });

  // ------------------------------------------------------------ 새 단계 키·사용 중
  it('새 단계 키는 단계 목록·대시보드에 표시명으로 나온다', async () => {
    await move(mine);
    const list = (await manager.api.get<PipelineStageList>('/pipeline-stages')).data.items;
    expect(list.find((s) => s.id === mine)).toMatchObject({ label, isActive: true, category: 'OPEN' });
    const report = (await manager.api.get<PipelineSummary>('/reports/pipeline-summary')).data;
    expect(report.stages.find((s) => s.stageId === mine)).toMatchObject({ label, count: 1 });
  });

  it('사용 중인 단계: 건수와 409 STAGE_IN_USE', async () => {
    const p = await read();
    expect(stageOf(p, mine).openOpportunityCount).toBe(1);
    expect(reason(stageOf(p, mine), 'deactivate')).toBe('STAGE_IN_USE');
    const e = await failure(prepareStageActive(admin.api, p, mine, false).send());
    expect(e.problem).toMatchObject({ status: 409, code: 'STAGE_IN_USE' });
    expect((e.problem.body as { openOpportunityCount?: unknown } | null)?.openOpportunityCount).toBe(1);
  });

  // ------------------------------------------------------------ 비활성화 뒤
  it('비활성화 뒤 이동은 422 stageId(화면은 단계를 다시 읽는다), 이력·목록에는 isActive=false', async () => {
    await move(original[0]!.id, '대조 되돌림');
    await setActive(mine, false);
    const e = await failure(move(mine));
    expect(fieldsOf(e)).toEqual(['stageId:INVALID_CHOICE']);
    expect(isStageRejected(e)).toBe(true);
    const history = (await manager.api.get<StageHistoryList>(`/opportunities/${opp.id}/stage-history`)).data.items;
    expect(history.map((h) => h.toStage).find((s) => s.id === mine)).toMatchObject({ label, isActive: false });
    const list = (await manager.api.get<PipelineStageList>('/pipeline-stages')).data.items;
    expect(list.find((s) => s.id === mine)?.isActive).toBe(false);
  });

  it('직전 단계가 비활성이면 재개는 대상 필수(REQUIRED), 비활성 대상은 INVALID_CHOICE', async () => {
    await setActive(mine, true);
    await move(mine);
    await loseOpportunity(manager, await detail());
    await setActive(mine, false);
    const o = await detail();
    const reopen = (body: object) => manager.api.prepareAction(`/opportunities/${o.id}/actions/reopen`, o, { reason: '대조 재개', ...body }).send();
    const none = await failure(reopen({}));
    expect(fieldsOf(none)).toEqual(['targetStageId:REQUIRED']);
    expect(isStageRejected(none)).toBe(true);
    const off = await failure(reopen({ targetStageId: mine }));
    expect(fieldsOf(off)).toEqual(['targetStageId:INVALID_CHOICE']);
    await reopen({ targetStageId: original[0]!.id });
  });

  it('재활성화: 같은 이름의 사용 중인 단계가 있으면 422 label', async () => {
    const made = (await prepareCreateStage(admin.api, await read(), { label, allowsQuoteSend: false }).send()).data;
    const twin = made.stages.find((s) => s.label === label && s.isActive)!;
    const e = await failure(prepareStageActive(admin.api, made, mine, true).send());
    expect(fieldsOf(e)).toEqual(['label:INVALID_VALUE']);
    await setActive(twin.id, false);
  });
});
