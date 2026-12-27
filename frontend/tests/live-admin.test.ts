/**
 * 실제 백엔드 — 시스템 관리·감사 조회 (V9-FE, 계약 c486113 + 89cafd1, 구현 f0a2568). ci.sh live 단계가 돌린다.
 * 역할: 운영 관리자 = `CRM_LIVE_ADMIN_*`, 영업 담당자(sales-rep)·영업 관리자(sales-manager) = `CRM_LIVE_DEV_PASSWORD`. 로그인은 `liveSignIn` 세션 공유(역할별 1회).
 * 이 파일만의 추가 로그인은 1회: 테스트가 만든 사용자의 로그인(역할 변경 때 세션이 끊기는지). 비활성 사용자의 로그인 거부는 같은 IP 분당 20회 한도 때문에 여기서 시도하지 않고 scripts/live-admin-flow.mjs(개발 스택)에서 확인한다.
 * 역할 변경·비활성화는 **이 테스트가 만든 사용자에게만** 한다(시드 계정을 바꾸면 다른 live 테스트의 세션이 끊긴다). 비밀번호는 실행마다 새로 만든 무작위 값(저장·출력하지 않음).
 * 시간 원칙(live 5초 제한): 준비 호출은 `beforeAll`(30초)에, 시험 본문은 조회·단언 위주로 호출 5개 안팎 — 여러 시나리오는 테스트를 나눈다.
 *
 *   CRM_LIVE_API=… CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… CRM_LIVE_DEV_PASSWORD=… npx vitest run tests/live-admin.test.ts
 */
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MeOut, AdminRoleList, AssignableMemberList, AdminCodeSetList, AdminCodeSetOut, AdminCodeValueList, AdminCodeValueOut, AdminCompanyOut, AdminUserOut, AdminUserPage, AuditLogItem, CursorPageAuditLogItem } from '../src/api/generated';
import { summarizeChanges } from '../src/admin/audit';
import { liveClient, liveSignIn } from './helpers/liveClient';
import { failure, fieldsOf, makeAccount } from './helpers/liveRecords';

const base = process.env.CRM_LIVE_API;
const adminEmail = process.env.CRM_LIVE_ADMIN_EMAIL;
const adminPassword = process.env.CRM_LIVE_ADMIN_PASSWORD;
const devPassword = process.env.CRM_LIVE_DEV_PASSWORD;
const repEmail = process.env.CRM_LIVE_REP_EMAIL ?? 'sales-rep@example.invalid';
const managerEmail = process.env.CRM_LIVE_MANAGER_EMAIL ?? 'sales-manager@example.invalid';

type Client = Awaited<ReturnType<typeof liveSignIn>>;
const tag = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const actionsOf = (u: { availableActions: { action: string; enabled: boolean; reasonCode: string | null }[] }) => Object.fromEntries(u.availableActions.map((a) => [a.action, `${a.enabled}:${a.reasonCode}`]));
const vpath = (setId: string, id?: string) => `/admin/code-sets/${setId}/values${id ? `/${id}` : ''}`;

describe.skipIf(!base || !adminEmail || !adminPassword || !devPassword)('실제 백엔드 — 시스템 관리·감사 (V9-FE)', () => {
  let admin: Client;
  let rep: Client;
  let manager: Client;
  let selfId: string;
  const t = tag();
  const password = randomBytes(12).toString('hex'); // 테스트가 만드는 사용자의 초기 비밀번호(24자, 실행마다 새 값)
  const email = `live-${t}@example.invalid`;
  let created: AdminUserOut;
  let target: Client; // 테스트가 만든 사용자의 세션(첫 로그인 → 비밀번호 변경 → 역할 변경 때 끊김). 이 파일의 추가 로그인 1회
  const newPassword = randomBytes(12).toString('hex'); // 첫 로그인 뒤 바꿀 새 비밀번호(실행마다 새 값, 저장·출력하지 않음)
  let originalCompanyName = '';
  let cls: AdminCodeSetOut;
  let sys: AdminCodeSetOut;
  let codeValue: AdminCodeValueOut; // 공통 코드 시험용(ACCOUNT_CLASS, 이 값으로 분류된 고객이 있다)
  let lockedAccountId: string;

  beforeAll(async () => {
    admin = await liveSignIn(base!, adminEmail!, adminPassword!);
    rep = await liveSignIn(base!, repEmail, devPassword!);
    manager = await liveSignIn(base!, managerEmail, devPassword!);
    selfId = (await admin.api.get<{ user: { id: string } }>('/auth/me')).data.user.id;
    // 준비: 시험용 사용자(등록), 시험용 코드 값 + 그 값으로 분류된 고객(사용 중 삭제 시험), 금액이 있는 영업기회(기준 통화 잠금 시험)
    created = (await admin.api.prepareCreate<AdminUserOut>('/admin/users', { email, displayName: `대조 사용자 ${t}`, password, roles: ['SALES_REP'] }).send()).data;
    const sets = (await admin.api.get<AdminCodeSetList>('/admin/code-sets')).data.items;
    cls = sets.find((s) => s.code === 'ACCOUNT_CLASS')!;
    sys = sets.find((s) => s.code === 'LOSS_REASON')!;
    codeValue = (await admin.api.prepareCreate<AdminCodeValueOut>(vpath(cls.id), { code: `T${t}`.toUpperCase().slice(0, 12), label: `대조분류${t}`, requiresNote: false, sortOrder: 90 }).send()).data;
    const acc = await makeAccount(admin, `대조분류고객${t}`);
    await admin.api.patch(`/accounts/${acc.id}`, acc, { classificationCode: codeValue.id });
    const lockAcc = await makeAccount(manager, `대조통화${t}`);
    lockedAccountId = lockAcc.id;
    await manager.api.prepareCreate('/opportunities', { name: `대조통화기회${t}`, accountId: lockAcc.id, expectedAmount: { currency: 'KRW', amount: '1000' } }).send();
    originalCompanyName = (await admin.api.get<AdminCompanyOut>('/admin/company')).data.name;
  }, 30_000);

  // ------------------------------------------------------------ 권한
  it('권한 없는 역할(영업 담당자)은 관리·감사 조회가 모두 403', async () => {
    for (const p of ['/admin/users', '/admin/roles', '/admin/company', '/admin/code-sets', '/audit-logs']) {
      const e = await failure(rep.api.get(p));
      expect(e.problem.status, p).toBe(403);
    }
  });

  // ------------------------------------------------------------ 사용자 목록·availableActions
  it('목록: 응답 모양·정렬·role·q 필터', async () => {
    const all = (await admin.api.get<AdminUserPage>('/admin/users', { query: { pageSize: 50, sort: 'email' } })).data;
    expect(all.page).toBe(1);
    expect(all.pageSize).toBe(50);
    expect(all.total).toBeGreaterThanOrEqual(5);
    for (const u of all.items) expect(Object.keys(u).sort()).toEqual(['createdAt', 'deactivatedAt', 'displayName', 'email', 'id', 'lastLoginAt', 'mustChangePassword', 'roles', 'status', 'version']);
    const emails = all.items.map((u) => u.email);
    expect(emails).toEqual([...emails].sort());
    const byRole = (await admin.api.get<AdminUserPage>('/admin/users', { query: { role: 'SALES_REP' } })).data;
    expect(byRole.items.every((u) => u.roles.includes('SALES_REP'))).toBe(true);
    const q = (await admin.api.get<AdminUserPage>('/admin/users', { query: { q: repEmail.split('@')[0]! } })).data;
    expect(q.items.map((u) => u.email)).toContain(repEmail);
  });

  it('목록: status·page, pageSize 200 초과는 400, 허용 밖 정렬은 422', async () => {
    const active = (await admin.api.get<AdminUserPage>('/admin/users', { query: { status: 'ACTIVE' } })).data;
    expect(active.items.every((u) => u.status === 'ACTIVE')).toBe(true);
    const p1 = (await admin.api.get<AdminUserPage>('/admin/users', { query: { pageSize: 1, page: 1, sort: 'email' } })).data;
    const p2 = (await admin.api.get<AdminUserPage>('/admin/users', { query: { pageSize: 1, page: 2, sort: 'email' } })).data;
    expect(p1.items[0]!.email < p2.items[0]!.email).toBe(true);
    expect((await failure(admin.api.get('/admin/users', { query: { pageSize: 201 } }))).problem).toMatchObject({ status: 400, code: 'PAGE_SIZE_EXCEEDED' });
    expect((await failure(admin.api.get('/admin/users', { query: { sort: 'passwordHash' } }))).problem).toMatchObject({ status: 400, code: 'INVALID_SORT' });
  });

  it('역할 선택지 4종과 availableActions: 자기 자신은 SELF_CHANGE_FORBIDDEN, 다른 활성 사용자는 가능', async () => {
    const roles = (await admin.api.get<AdminRoleList>('/admin/roles')).data.items;
    expect(roles.map((r) => r.code).sort()).toEqual(['ADMIN', 'INTEGRATION_OPERATOR', 'SALES_MANAGER', 'SALES_REP']);
    const self = (await admin.api.get<AdminUserOut>(`/admin/users/${selfId}`)).data;
    expect(actionsOf(self)).toMatchObject({ update: 'true:null', 'assign-roles': 'false:SELF_CHANGE_FORBIDDEN', deactivate: 'false:SELF_CHANGE_FORBIDDEN' });
    expect(actionsOf(created)).toMatchObject({ update: 'true:null', 'assign-roles': 'true:null', deactivate: 'true:null', reactivate: 'false:INVALID_STATE_TRANSITION' });
    expect((await failure(admin.api.prepareAction(`/admin/users/${selfId}/actions/deactivate`, self).send())).problem).toMatchObject({ status: 409, code: 'SELF_CHANGE_FORBIDDEN' });
  });

  // ------------------------------------------------------------ 서버 역할 목록·문자열 역할 코드 (P6 FE-A1)
  it('역할 목록: 항목 모양, 시스템 4종은 활성, includeInactive=true도 같은 모양', async () => {
    for (const query of [{}, { includeInactive: true }]) {
      const items = (await admin.api.get<AdminRoleList>('/admin/roles', { query })).data.items;
      for (const r of items) expect(Object.keys(r).sort()).toEqual(['assignedCount', 'code', 'id', 'isActive', 'isSystem', 'name', 'version']);
      expect(items.filter((r) => r.isSystem).map((r) => r.isActive)).toEqual([true, true, true, true]);
    }
  });

  it('없는 역할 코드: 등록·역할 배정 모두 422 roles INVALID_CHOICE, 잘못된 코드 전부가 한 메시지에', async () => {
    const roles = ['SALES_REP', 'CUSTOM_998', 'CUSTOM_999'];
    for (const send of [
      admin.api.prepareCreate<AdminUserOut>('/admin/users', { email: `bad-${email}`, displayName: '대조', password, roles }).send(),
      admin.api.put<AdminUserOut>(`/admin/users/${created.id}/roles`, created, { roles }),
    ]) {
      const errors = (await failure(send)).problem.body?.errors as { field: string; code: string; message: string }[];
      expect(errors.map((e) => `${e.field}:${e.code}`)).toEqual(['roles:INVALID_CHOICE']);
      expect(errors[0]!.message).toContain('CUSTOM_998, CUSTOM_999');
    }
  });

  // ------------------------------------------------------------ 등록
  it('등록 422: 비밀번호 12자·역할 없음·이메일 형식이 필드 경로로', async () => {
    const bad = async (body: object) => (await failure(admin.api.prepareCreate<AdminUserOut>('/admin/users', body).send())).problem.body?.errors?.map((e: { field: string; code: string }) => `${e.field}:${e.code}`);
    expect(await bad({ email: `x-${email}`, displayName: '대조', password: 'x'.repeat(11), roles: ['SALES_REP'] })).toEqual(['password:TOO_SHORT']);
    expect(await bad({ email: `x-${email}`, displayName: '대조', password, roles: [] })).toEqual(['roles:TOO_SHORT']);
    expect(await bad({ email: 'nope', displayName: '대조', password, roles: ['SALES_REP'] })).toEqual(['email:INVALID_FORMAT']);
  });

  it('등록 성공 응답에 비밀번호가 없고, 중복 이메일은 409 EMAIL_ALREADY_REGISTERED', async () => {
    expect(created).toMatchObject({ email, status: 'ACTIVE', roles: ['SALES_REP'], version: 1 });
    expect(JSON.stringify(created)).not.toContain(password);
    expect(Object.keys(created)).not.toContain('password');
    const dup = await failure(admin.api.prepareCreate<AdminUserOut>('/admin/users', { email, displayName: '중복', password, roles: ['SALES_REP'] }).send());
    expect(dup.problem).toMatchObject({ status: 409, code: 'EMAIL_ALREADY_REGISTERED' });
  });

  // ------------------------------------------------------------ 이름 수정·역할 변경(세션 폐기)·비활성
  it('이름 수정: If-Match 412(최신 버전 안내), 성공 시 버전 증가', async () => {
    const stale = await failure(admin.api.patch(`/admin/users/${created.id}`, { version: created.version + 5 }, { displayName: '낡은 버전' }));
    expect(stale.problem).toMatchObject({ status: 412, code: 'VERSION_CONFLICT', currentVersion: created.version });
    created = (await admin.api.patch<AdminUserOut>(`/admin/users/${created.id}`, created, { displayName: `대조 수정 ${t}` })).data;
    expect(created.displayName).toBe(`대조 수정 ${t}`);
    expect(created.version).toBe(2);
  });

  // ------------------------------------------------------------ 첫 로그인 비밀번호 변경 강제 (P4-C, 계약 7cad0f6)
  it('첫 로그인: 새 사용자는 mustChangePassword true(로그인·me·관리자 단건), 업무 API는 403 PASSWORD_CHANGE_REQUIRED, me는 허용', async () => {
    expect(created.mustChangePassword).toBe(true);
    target = liveClient(base!);
    const login = (await target.api.post<MeOut>('/auth/login', { email, password })).data; // 이 파일의 추가 로그인 1
    target.setCsrf(login.csrfToken);
    expect(login.mustChangePassword).toBe(true);
    expect((await target.api.get<MeOut>('/auth/me')).data.mustChangePassword).toBe(true);
    const blocked = await failure(target.api.get('/accounts'));
    expect(blocked.problem).toMatchObject({ status: 403, code: 'PASSWORD_CHANGE_REQUIRED', nextAction: null });
    expect((await admin.api.get<AdminUserOut>(`/admin/users/${created.id}`)).data.mustChangePassword).toBe(true);
  });

  it('비밀번호 변경 422: 스키마 오류(짧음·빈 값)는 따로, 불일치·같음은 한 응답에 함께', async () => {
    const errs = async (body: object) => (await failure(target.api.post('/auth/password', body))).problem.body?.errors?.map((e: { field: string; code: string }) => `${e.field}:${e.code}`).sort();
    expect(await errs({ currentPassword: password, newPassword: 'x'.repeat(11) })).toEqual(['newPassword:TOO_SHORT']);
    expect(await errs({ currentPassword: '', newPassword })).toEqual(['currentPassword:TOO_SHORT']);
    expect(await errs({ currentPassword: password, newPassword: 'x'.repeat(1025) })).toEqual(['newPassword:TOO_LONG']);
    expect(await errs({ currentPassword: password })).toEqual(['newPassword:REQUIRED']);
    // 현재 비밀번호가 틀리고 새 비밀번호가 보낸 현재 비밀번호와 같은 경우: 두 오류가 한 번에(실서버: 같음은 보낸 값과 비교 — 틀린 현재 + 실제 비밀번호는 불일치 하나만)
    expect(await errs({ currentPassword: `${newPassword}x`, newPassword: `${newPassword}x` })).toEqual(['currentPassword:INVALID_VALUE', 'newPassword:INVALID_VALUE']);
    expect((await target.api.get<MeOut>('/auth/me')).data.mustChangePassword).toBe(true); // 실패는 플래그를 풀지 않는다
  });

  it('비밀번호 변경 204: me는 false, 업무 API 통과, 관리자 단건도 false, 응답·기록에 비밀번호 없음', async () => {
    const res = await target.api.post('/auth/password', { currentPassword: password, newPassword });
    expect(res.status).toBe(204);
    expect((await target.api.get<MeOut>('/auth/me')).data.mustChangePassword).toBe(false);
    expect((await target.api.get<{ items: unknown[] }>('/accounts', { query: { pageSize: 1 } })).status).toBe(200);
    const after = (await admin.api.get<AdminUserOut>(`/admin/users/${created.id}`)).data;
    expect(after.mustChangePassword).toBe(false);
    expect(JSON.stringify(after)).not.toContain(newPassword);
  });

  it('역할 변경: 대상 사용자의 세션이 실제로 끊긴다(다음 요청 401)', async () => {
    const other = target;
    expect((await other.api.get<{ user: { id: string } }>('/auth/me')).data.user.id).toBe(created.id);
    created = (await admin.api.put<AdminUserOut>(`/admin/users/${created.id}/roles`, created, { roles: ['SALES_MANAGER', 'SALES_REP'] })).data;
    expect([...created.roles].sort()).toEqual(['SALES_MANAGER', 'SALES_REP']);
    expect((await failure(other.api.get('/auth/me'))).problem.status).toBe(401);
  });

  it('역할 없음으로 바꾸면 422', async () => {
    const empty = await failure(admin.api.put(`/admin/users/${created.id}/roles`, created, { roles: [] }));
    expect(empty.problem.status).toBe(422);
  });

  it('비활성: availableActions 전환(비활성 사용자의 로그인 거부는 live-admin-flow 브라우저 흐름에서 — 로그인 한도)', async () => {
    created = (await admin.api.prepareAction<AdminUserOut>(`/admin/users/${created.id}/actions/deactivate`, created).send()).data;
    expect(created.status).toBe('INACTIVE');
    expect(created.deactivatedAt).not.toBeNull();
    expect(actionsOf(created)).toMatchObject({ deactivate: 'false:INVALID_STATE_TRANSITION', reactivate: 'true:null', 'assign-roles': 'false:INVALID_STATE_TRANSITION' });
  });

  it('재활성: 다시 활성', async () => {
    created = (await admin.api.prepareAction<AdminUserOut>(`/admin/users/${created.id}/actions/reactivate`, created).send()).data;
    expect(created.status).toBe('ACTIVE');
    expect(created.deactivatedAt).toBeNull();
  });

  // ------------------------------------------------------------ 기업 설정
  it('기업 설정: 조회 모양, 422 INVALID_CHOICE(시간대·통화), 낡은 버전 412', async () => {
    const co = (await admin.api.get<AdminCompanyOut>('/admin/company')).data;
    expect(Object.keys(co).sort()).toEqual(['availableActions', 'baseCurrency', 'baseCurrencyMinorUnit', 'id', 'locale', 'name', 'settings', 'timezone', 'version']);
    expect(actionsOf(co)).toMatchObject({ update: 'true:null' });
    const tz = await failure(admin.api.patch('/admin/company', co, { timezone: 'Nowhere/Land' }));
    expect(tz.problem.body?.errors).toMatchObject([{ field: 'timezone', code: 'INVALID_CHOICE' }]);
    const cur = await failure(admin.api.patch('/admin/company', co, { baseCurrency: 'ZZZ' }));
    expect(cur.problem.body?.errors).toMatchObject([{ field: 'baseCurrency', code: 'INVALID_CHOICE' }]);
    expect((await failure(admin.api.patch('/admin/company', { version: co.version + 3 }, { name: '낡은 버전' }))).problem.status).toBe(412);
  });

  it('기업 설정: 이름 수정(If-Match) 뒤 원래대로', async () => {
    const co = (await admin.api.get<AdminCompanyOut>('/admin/company')).data;
    try {
      const renamed = (await admin.api.patch<AdminCompanyOut>('/admin/company', co, { name: `${originalCompanyName} ${t}` })).data;
      expect(renamed.name).toBe(`${originalCompanyName} ${t}`);
      expect(renamed.version).toBe(co.version + 1);
    } finally {
      const now = (await admin.api.get<AdminCompanyOut>('/admin/company')).data;
      if (now.name !== originalCompanyName) await admin.api.patch('/admin/company', now, { name: originalCompanyName });
    }
  });

  it('기준 통화: 금액이 있는 영업기회가 있으면 409 BASE_CURRENCY_LOCKED', async () => {
    expect(lockedAccountId).toBeTruthy();
    const co = (await admin.api.get<AdminCompanyOut>('/admin/company')).data;
    const other = co.baseCurrency === 'USD' ? 'KRW' : 'USD';
    const e = await failure(admin.api.patch('/admin/company', co, { baseCurrency: other }));
    expect(e.problem).toMatchObject({ status: 409, code: 'BASE_CURRENCY_LOCKED' });
  });

  // ------------------------------------------------------------ 공통 코드
  it('공통 코드: 코드셋 목록과 값 목록(valueCount 일치), 시스템 그룹 표시', async () => {
    const sets = (await admin.api.get<AdminCodeSetList>('/admin/code-sets')).data.items;
    expect(sets.map((s) => s.code)).toEqual(expect.arrayContaining(['ACCOUNT_CLASS', 'LOSS_REASON', 'LEAD_SOURCE', 'DISQUALIFY_REASON']));
    expect(sys.isSystem).toBe(true);
    const vals = (await admin.api.get<AdminCodeValueList>(`/admin/code-sets/${cls.id}/values`)).data.items;
    expect(vals.map((v) => v.id)).toContain(codeValue.id);
    expect(sets.find((s) => s.id === cls.id)!.valueCount).toBe(vals.length);
  });

  it('공통 코드: 중복 코드 422, 수정하면 업무 화면 선택지(lookups)에 바뀐 표시명으로', async () => {
    expect((await failure(admin.api.prepareCreate(vpath(cls.id), { code: codeValue.code, label: '중복', sortOrder: 91 }).send())).problem.body?.errors).toMatchObject([{ field: 'code', code: 'INVALID_VALUE' }]);
    codeValue = (await admin.api.patch<AdminCodeValueOut>(vpath(cls.id, codeValue.id), codeValue, { label: `대조분류수정${t}` })).data;
    const labels = (await rep.api.get<{ items: { id: string; label: string }[] }>('/lookups/code-sets/ACCOUNT_CLASS/values')).data.items;
    expect(labels.find((x) => x.id === codeValue.id)?.label).toBe(`대조분류수정${t}`);
  });

  it('공통 코드: 비활성이면 선택지에서 빠지고 활성으로 돌리면 다시 보인다', async () => {
    const labels = async () => (await rep.api.get<{ items: { id: string }[] }>('/lookups/code-sets/ACCOUNT_CLASS/values')).data.items.map((x) => x.id);
    codeValue = (await admin.api.prepareAction<AdminCodeValueOut>(`${vpath(cls.id, codeValue.id)}/actions/deactivate`, codeValue).send()).data;
    expect(codeValue.isActive).toBe(false);
    expect(await labels()).not.toContain(codeValue.id);
    codeValue = (await admin.api.prepareAction<AdminCodeValueOut>(`${vpath(cls.id, codeValue.id)}/actions/activate`, codeValue).send()).data;
    expect(await labels()).toContain(codeValue.id);
  });

  it('공통 코드: 사용 중인 값 삭제는 409 CODE_IN_USE', async () => {
    const used = await failure(admin.api.delete(vpath(cls.id, codeValue.id), codeValue));
    expect(used.problem).toMatchObject({ status: 409, code: 'CODE_IN_USE' });
  });

  it('공통 코드: 시스템 값은 코드 변경·삭제 409 SYSTEM_CODE_PROTECTED, availableActions의 delete 사유', async () => {
    const sysVal = (await admin.api.get<AdminCodeValueList>(`/admin/code-sets/${sys.id}/values`)).data.items[0]!;
    expect((await failure(admin.api.patch(vpath(sys.id, sysVal.id), sysVal, { code: 'ZZZ_CHANGED' }))).problem).toMatchObject({ status: 409, code: 'SYSTEM_CODE_PROTECTED' });
    expect((await failure(admin.api.delete(vpath(sys.id, sysVal.id), sysVal))).problem).toMatchObject({ status: 409, code: 'SYSTEM_CODE_PROTECTED' });
    expect(actionsOf((await admin.api.get<AdminCodeValueOut>(vpath(sys.id, sysVal.id))).data).delete).toBe('false:SYSTEM_CODE_PROTECTED');
  });

  it('공통 코드: 쓰이지 않는 값은 삭제 204(낡은 버전 412)', async () => {
    const free = (await admin.api.prepareCreate<AdminCodeValueOut>(vpath(cls.id), { code: `F${t}`.toUpperCase().slice(0, 12), label: `대조삭제${t}`, sortOrder: 95 }).send()).data;
    expect((await failure(admin.api.delete(vpath(cls.id, free.id), { version: free.version + 4 }))).problem.status).toBe(412);
    expect((await admin.api.delete(vpath(cls.id, free.id), free)).status).toBe(204);
    expect((await failure(admin.api.get(vpath(cls.id, free.id)))).problem.status).toBe(404);
  });

  // ------------------------------------------------------------ 감사 기록
  const page = async (query: Record<string, string | number>) => (await admin.api.get<CursorPageAuditLogItem>('/audit-logs', { query })).data;

  it('감사 기록: 사용자 조작이 기록으로 보이고 changes는 {필드: [이전, 이후]}(역할은 코드 배열)', async () => {
    // 감사 기록의 entityId는 사용자 id가 아니라 구성원(membership) id다 — 등록 기록(이름으로 식별)에서 찾아 그 구성원의 기록을 모은다
    const recent = (await page({ entityType: 'company_membership', limit: 200 })).items;
    const createEntry = recent.find((a) => a.action === 'membership.create' && JSON.stringify(a.changes).includes(`대조 사용자 ${t}`));
    expect(createEntry, '등록 기록').toBeTruthy();
    const mine = (await page({ entityType: 'company_membership', entityId: createEntry!.entityId, limit: 50 })).items;
    const byAction = Object.fromEntries(mine.map((a) => [a.action, a]));
    expect(Object.keys(byAction).sort()).toEqual(['membership.assign_roles', 'membership.create', 'membership.deactivate', 'membership.reactivate', 'membership.update']);
    expect(byAction['membership.assign_roles']!.changes).toEqual({ roles: [['SALES_REP'], expect.arrayContaining(['SALES_MANAGER', 'SALES_REP'])] });
    expect(byAction['membership.deactivate']!.changes).toEqual({ status: ['ACTIVE', 'INACTIVE'] });
    expect(byAction['membership.update']!.changes).toEqual({ displayName: [`대조 사용자 ${t}`, `대조 수정 ${t}`] });
    expect(byAction['membership.create']!.changes).toMatchObject({ roles: [null, ['SALES_REP']], status: [null, 'ACTIVE'] });
    for (const a of mine) {
      expect(a.actor.id).toBe(selfId);
      expect(a.actorType).toBe('USER');
      expect(Object.keys(a).sort()).toEqual(['action', 'actor', 'actorType', 'changes', 'entityId', 'entityType', 'id', 'occurredAt', 'reason', 'requestRef', 'traceId']);
    }
    // 비밀번호·해시는 기록에 없다
    const flat = JSON.stringify(mine);
    expect(flat).not.toContain(password);
    expect(flat).not.toMatch(/password|passwordhash|\$argon|\$2b\$/i);
    // 화면 요약: 사람이 읽을 수 있다(복합 값 표기가 남지 않는다)
    const summary = summarizeChanges(byAction['membership.assign_roles']!.changes, { roleNames: { SALES_REP: '영업 담당자', SALES_MANAGER: '영업 관리자' } }).text;
    expect(summary).toContain('영업 담당자');
    expect(summary).not.toContain('복합');
  });

  it('감사 기록: 기업 설정·공통 코드 기록과 대상 종류·행위자 필터', async () => {
    const co = (await page({ entityType: 'company', limit: 50 })).items;
    expect(co.map((a) => a.action)).toContain('company.update');
    const cv = (await page({ entityType: 'code_value', actorUserId: selfId, limit: 100 })).items.map((a) => a.action);
    expect(cv).toEqual(expect.arrayContaining(['code_value.create', 'code_value.update', 'code_value.deactivate', 'code_value.activate', 'code_value.delete']));
    expect((await page({ entityType: 'code_value', actorUserId: created.id, limit: 5 })).items).toEqual([]);
  });

  it('감사 기록: 기간 [gte, lt) 필터', async () => {
    const one = (await page({ entityType: 'company', limit: 1 })).items[0]!;
    const next = new Date(new Date(one.occurredAt).getTime() + 1).toISOString();
    const ranged = (await page({ 'occurredAt[gte]': one.occurredAt, 'occurredAt[lt]': next, limit: 50 })).items;
    expect(ranged.map((a) => a.id)).toContain(one.id);
    const old = new Date(new Date(one.occurredAt).getTime() - 3_600_000 * 24 * 365 * 5).toISOString();
    expect((await page({ 'occurredAt[lt]': old, limit: 5 })).items).toEqual([]);
  });

  it('감사 기록: 정렬 -occurredAt, cursor 이어 붙이기(겹침 없음), limit 상한 400', async () => {
    const p1 = await page({ limit: 3 });
    expect(p1.items).toHaveLength(3);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await page({ limit: 3, cursor: p1.nextCursor! });
    expect(p2.items.some((x) => p1.items.some((y) => y.id === x.id))).toBe(false);
    const times = [...p1.items, ...p2.items].map((x) => x.occurredAt);
    expect(times).toEqual([...times].sort().reverse());
    expect((await failure(admin.api.get('/audit-logs', { query: { limit: 201 } }))).problem).toMatchObject({ status: 400, code: 'PAGE_SIZE_EXCEEDED' });
  });

  it('감사 기록의 민감 항목: 연락처(email·phone·mobile) 키는 값이 ***로 가려지고, 이메일 모양 값이 풀려 있지 않다', async () => {
    // 연락처가 들어가는 기록을 만든다(담당자 등록: business_email·business_phone) — 값은 가상. 이 본문은 호출 5개 안팎(고객·담당자 등록 + 기록 1~2쪽)
    const acc = await makeAccount(manager, `대조민감${t}`);
    await manager.api.prepareCreate('/contacts', { accountId: acc.id, name: `대조담당${t}`, businessEmail: `contact-${t}@example.invalid`, businessPhone: '+82-2-000-0000' }).send();
    const items: AuditLogItem[] = (await page({ limit: 200 })).items;
    const contactCreate = items.find((a) => a.action === 'contact.create' && JSON.stringify(a.changes).includes('***'));
    expect(contactCreate, '연락처 필드가 가려진 contact.create 기록').toBeTruthy();
    for (const a of items) {
      for (const [field, value] of Object.entries(a.changes)) {
        const flatValue = JSON.stringify(value);
        if (/email|phone|mobile/i.test(field)) expect(flatValue.replace(/null|\*\*\*|[[\],"]/g, ''), `${a.entityType}.${field}`).toBe('');
        expect(flatValue, `${a.entityType}.${field}`).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
      }
    }
  });
});

// ---------------------------------------------------------------- 비활성화 때 열린 소유 레코드 이관 (P4-B-FE)
// 대상·이관받을 사용자·역할 없는 사용자는 모두 이 파일이 만든 사용자(시드 계정은 건드리지 않는다). 로그인은 하지 않는다 — 레코드는 영업 관리자가 만들어 대상에게 이관(transfer)해 둔다.
describe.skipIf(!base || !adminEmail || !adminPassword || !devPassword)('실제 백엔드 — 비활성화 때 소유 레코드 이관 (P4-B-FE)', () => {
  let admin: Client;
  let manager: Client;
  let owner: AdminUserOut; // 열린 레코드를 가진 영업 담당자(비활성화 대상)
  let heir: AdminUserOut; // 이관받을 영업 담당자
  let ops: AdminUserOut; // 영업 역할이 없는 사용자
  let accountId: string;
  const t = tag();
  const mkUser = async (name: string, roles: string[]) => (await admin.api.prepareCreate<AdminUserOut>('/admin/users', { email: `tr-${name}-${t}@example.invalid`, displayName: `이관 ${name} ${t}`, password: randomBytes(12).toString('hex'), roles }).send()).data;
  const deactivate = (body?: unknown) => admin.api.prepareAction<AdminUserOut>(`/admin/users/${owner.id}/actions/deactivate`, owner, body).send();

  beforeAll(async () => {
    admin = await liveSignIn(base!, adminEmail!, adminPassword!);
    manager = await liveSignIn(base!, managerEmail, devPassword!);
    owner = await mkUser('대상', ['SALES_REP']);
    heir = await mkUser('수령', ['SALES_REP']);
    ops = await mkUser('연동', ['INTEGRATION_OPERATOR']);
    const acc = await makeAccount(manager, `이관대상고객${t}`);
    accountId = acc.id;
    await manager.api.prepareAction(`/accounts/${acc.id}/actions/transfer`, acc, { ownerUserId: owner.id }).send();
  }, 30_000);

  it('본문 없이 비활성화 → 409 OPEN_RECORDS_OWNED + openRecords 6개 키(상한 이하라 transferLimit 없음)', async () => {
    const e = await failure(deactivate());
    expect(e.problem.status).toBe(409);
    expect(e.problem.code).toBe('OPEN_RECORDS_OWNED');
    expect(e.problem.nextAction).toBe('CHOOSE_ASSIGNEE');
    const body = e.problem.body as unknown as { openRecords: Record<string, number>; transferLimit?: number };
    expect(Object.keys(body.openRecords).sort()).toEqual(['accounts', 'contacts', 'leads', 'opportunities', 'quotations', 'tasks']);
    expect(body.openRecords.accounts).toBe(1);
    expect(body.transferLimit).toBeUndefined();
  });

  it('구성원 조회의 transferEligible: 영업 담당자는 true, 연동 운영자는 false(일괄 이관 검증과 같은 판정)', async () => {
    const items = (await manager.api.get<AssignableMemberList>('/lookups/assignable-members')).data.items;
    const flag = (id: string) => items.find((m) => m.userId === id)?.transferEligible;
    expect([flag(owner.id), flag(heir.id), flag(ops.id)]).toEqual([true, true, false]);
  });

  it('이관 대상 오류: 영업 역할 없음·비활성화 대상 자신 = 422 transferToUserId INVALID_VALUE (거부는 version을 올리지 않는다)', async () => {
    for (const target of [ops.id, owner.id]) {
      const e = await failure(deactivate({ transferToUserId: target }));
      expect(e.problem.status).toBe(422);
      expect(fieldsOf(e)).toContain('transferToUserId:INVALID_VALUE');
    }
    expect((await admin.api.get<AdminUserOut>(`/admin/users/${owner.id}`)).data.version).toBe(owner.version);
  });

  it('같은 If-Match + transferToUserId로 재요청 → 200·비활성, 레코드 소유자가 바뀐다', async () => {
    const res = await deactivate({ transferToUserId: heir.id });
    expect(res.data.status).toBe('INACTIVE');
    const acc = (await manager.api.get<{ owner: { id: string } }>(`/accounts/${accountId}`)).data;
    expect(acc.owner.id).toBe(heir.id);
  });
});
