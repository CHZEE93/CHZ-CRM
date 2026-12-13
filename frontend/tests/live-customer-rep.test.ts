/**
 * 실제 백엔드 — 고객사·담당자, **영업 담당자 두 명**(요약 보기·접근 제한·소유 범위) (V1-FE). ci.sh live 단계에서 돈다.
 * 두 영업 담당자 = 기본 시드 `sales-rep@example.invalid` + ci.sh가 `provisioning dev-users`를 이메일만 바꿔 한 번 더 돌려 만든
 * `sales-rep2@example.invalid`(같은 기업·SALES_REP, 비밀번호 = `CRM_LIVE_DEV_PASSWORD`). 관리자 시험은 tests/live-backend.test.ts.
 *
 *   CRM_LIVE_API=… CRM_LIVE_DEV_PASSWORD=… [CRM_LIVE_REP_EMAIL=… CRM_LIVE_REP2_EMAIL=…] npx vitest run tests/live-customer-rep.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type ApiClient } from '../src/api';
import { liveSignIn } from './helpers/liveClient';
import {
  fetchAccountDuplicates,
  prepareAccountAction,
  prepareCreateAccount,
  prepareCreateContact,
  prepareUpdateAccount,
  type AccountDetail,
} from '../src/customer/api';
import { assessDuplicates, dupFromError } from '../src/customer/duplicates';

const base = process.env.CRM_LIVE_API;
const devPassword = process.env.CRM_LIVE_DEV_PASSWORD;
const repEmail = process.env.CRM_LIVE_REP_EMAIL ?? 'sales-rep@example.invalid';
const rep2Email = process.env.CRM_LIVE_REP2_EMAIL ?? 'sales-rep2@example.invalid';

async function failure(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error('실패해야 하는데 성공했습니다');
}

function randomRegistration() {
  const n = String(Math.floor(Math.random() * 9e8) + 1e8);
  const formatted = `${n.slice(0, 3)}-${n.slice(3, 5)}-${n.slice(5, 9)}0`;
  return { formatted, digits: formatted.replaceAll('-', ''), tag: n.slice(0, 6) };
}

describe.skipIf(!base || !devPassword)('실제 백엔드 — 고객사·담당자 (V1-FE, 영업 담당자 두 명: 요약 보기·접근 제한)', () => {
  let rep: ApiClient;
  let rep2: ApiClient;
  const run = randomRegistration();
  const NAME = `대조소유${run.tag}`;
  let mine: AccountDetail;

  beforeAll(async () => {
    // liveSignIn: 같은 실행의 다른 파일과 세션을 나눠 쓴다(영업 담당자 1은 이미 로그인돼 있고 2만 새 로그인 1회)
    rep = (await liveSignIn(base!, repEmail, devPassword!)).api;
    rep2 = (await liveSignIn(base!, rep2Email, devPassword!)).api;
  });

  it('내 고객은 FULL, 다른 영업 담당자에게는 SUMMARY(코드·표시명·활성만, ETag 없음) — 목록·단건·담당자', async () => {
    mine = (await prepareCreateAccount(rep, { name: NAME, registrationNo: run.formatted, registrationType: 'BRN', jurisdiction: 'KR', phone: '02-0' }).send()).data;
    expect(mine.accessLevel).toBe('FULL');
    // 근거: api-conventions §3.1(log-activity·add-task는 activity.create·task.create가 있을 때, V4-BE-b) · §3.2 권한표(영업 담당자: account.update·archive 소유, reactivate·transfer 없음)
    const ownerActions = mine.availableActions.map((a) => a.action);
    expect(ownerActions).toEqual(expect.arrayContaining(['update', 'archive', 'add-contact', 'log-activity', 'add-task']));
    for (const forbidden of ['reactivate', 'transfer']) expect(ownerActions).not.toContain(forbidden);
    const c = (await prepareCreateContact(rep, { accountId: mine.id, name: '소유담당', businessEmail: 'o@example.com', businessPhone: '010-1' }).send()).data;
    const view = await rep2.get<Record<string, unknown>>(`/accounts/${mine.id}`);
    expect(view.etag).toBeNull();
    expect(view.data).toEqual({ accessLevel: 'SUMMARY', id: mine.id, accountNumber: mine.accountNumber, name: NAME, status: 'ACTIVE' });
    const list = (await rep2.get<{ items: Array<Record<string, unknown>> }>('/accounts', { query: { q: NAME } })).data;
    expect(list.items).toEqual([{ accessLevel: 'SUMMARY', id: mine.id, accountNumber: mine.accountNumber, name: NAME, status: 'ACTIVE' }]);
    const contacts = (await rep2.get<{ items: Array<Record<string, unknown>> }>('/contacts', { query: { accountId: mine.id } })).data;
    expect(contacts.items).toEqual([{ accessLevel: 'SUMMARY', id: c.id, name: '소유담당', businessEmail: 'o@example.com', businessPhone: '010-1' }]);
    const cv = await rep2.get<Record<string, unknown>>(`/contacts/${c.id}`);
    expect(cv.data.accessLevel).toBe('SUMMARY');
  });

  it('남의 고객 수정은 404(존재 노출 없음), 재활성화는 403(권한 없음)', async () => {
    const e1 = await failure(prepareUpdateAccount(rep2, { id: mine.id, version: mine.version }, { phone: '1' }).send());
    expect(e1.problem).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    const archived = (await prepareAccountAction(rep, mine, 'archive').send()).data;
    const e2 = await failure(prepareAccountAction(rep, archived, 'reactivate').send());
    expect(e2.problem).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('남의 보관 고객과 확정 키 충돌: 확인 응답은 restrictedMatch(행·건수 없음), 저장은 409 DUPLICATE_REQUIRES_ADMIN — 내 보관 고객과는 DUPLICATE_ACCOUNT(active=false)', async () => {
    const check = (await fetchAccountDuplicates(rep2, { name: `${NAME}x`, registrationNo: run.digits, registrationType: 'BRN', jurisdiction: 'KR' })).data;
    expect(check).toMatchObject({ candidates: [], firmKeyConflict: false, restrictedMatch: true });
    expect(check.restrictedMessage).toBeTruthy();
    const m = assessDuplicates(check);
    expect(m.restricted).toBe(true);
    expect(m.blockedReason).toBe('운영 관리자 확인 전에는 저장할 수 없습니다.');
    const err = await failure(prepareCreateAccount(rep2, { name: `${NAME}x`, registrationNo: run.digits, registrationType: 'BRN', jurisdiction: 'KR' }).send());
    expect(err.problem).toMatchObject({ status: 409, code: 'DUPLICATE_REQUIRES_ADMIN', nextAction: 'CONTACT_ADMIN' });
    expect(err.problem.related).toEqual([]);
    expect(dupFromError(err)?.restricted).toBe(true);
    const own = await failure(prepareCreateAccount(rep, { name: `${NAME}y`, registrationNo: run.digits, registrationType: 'BRN', jurisdiction: 'KR' }).send());
    expect(own.problem).toMatchObject({ status: 409, code: 'DUPLICATE_ACCOUNT' });
    expect(dupFromError(own)?.firmArchived).toBe(true);
    // 남의 보관 고객은 목록·단건에서 안 보인다
    expect((await failure(rep2.get(`/accounts/${mine.id}`))).problem).toMatchObject({ status: 404 });
    expect((await rep2.get<{ items: unknown[] }>('/accounts', { query: { q: NAME, status: 'ARCHIVED' } })).data.items).toEqual([]);
  });
});
