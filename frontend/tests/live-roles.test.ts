/**
 * 실제 백엔드 — 역할·권한 (P6 FE-A2, 계약 4d0415b). **순차 그룹에서만 돌린다**(ci.sh의 LIVE_SERIAL_TEST_FILE):
 * 새 역할은 지울 수 없어, `tests/live-admin.test.ts`의 '역할 4종' 대조가 끝난 뒤에 만들어야 한다. 빈 볼륨에서 시작하는 것이 전제다.
 * 바꾸는 것은 **자기가 복사해 만든 역할과 자기가 만든 사용자뿐**이다. 시스템 역할은 읽기·복사 원본으로만 쓴다(권한 교체를 보내지 않는다).
 * 시스템 역할의 기본값 복원은 **거부되는 경우만** 보낸다 — 실제 복원은 다른 live 파일 사용자의 권한을 바꿀 수 있어 넣지 않았다.
 * 만든 사용자는 끝에 비활성화한다. 로그인은 관리자 세션 공유 1 + 만든 사용자 2.
 *
 *   CRM_LIVE_API=… CRM_LIVE_ADMIN_EMAIL=… CRM_LIVE_ADMIN_PASSWORD=… npx vitest run tests/live-roles.test.ts
 */
import { READ_END_WORDS, WRITE_ACTIONS, endWord } from '../src/auth/writeActions';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareCopyRole, prepareRenameRole, prepareRoleAction, putPermissions, effectiveOf, replacementOf, type RoleDetail, type RoleSummary } from '../src/admin/roles';
import type { AdminRoleList, AdminUserOut, MeOut } from '../src/api/generated';
import { permissionLabel } from '../src/admin/permissionLabels';
import { PERMISSION_CATALOG } from '../src/auth/permissionCatalog';
import { liveClient, liveSignIn } from './helpers/liveClient';
import { failure, fieldsOf, tagOf } from './helpers/liveRecords';

const base = process.env.CRM_LIVE_API;
const adminEmail = process.env.CRM_LIVE_ADMIN_EMAIL;
const adminPassword = process.env.CRM_LIVE_ADMIN_PASSWORD;

type Client = Awaited<ReturnType<typeof liveSignIn>>;

describe.skipIf(!base || !adminEmail || !adminPassword)('실제 백엔드 — 역할·권한 (P6 FE-A2)', () => {
  const t = tagOf();
  let admin: Client;
  let system: RoleSummary[];
  let mine: RoleDetail; // 이 파일이 복사해 만든 역할
  const made: string[] = []; // 만든 사용자 id
  const madeRoles: string[] = []; // 만든 역할 id — 끝나면 끈다(역할은 지울 수 없다)

  const list = async () => (await admin.api.get<AdminRoleList>('/admin/roles', { query: { includeInactive: true } })).data.items;
  const detail = async (id: string, c: Client = admin) => (await c.api.get<RoleDetail>(`/admin/roles/${id}`)).data;
  const byCode = (code: string) => system.find((r) => r.code === code)!;

  /** 사용자를 만들고 첫 비밀번호 변경까지 마친 세션 */
  async function newUser(suffix: string, roles: string[]) {
    const email = `roles-${suffix}-${t}@example.invalid`.toLowerCase();
    const first = randomBytes(12).toString('hex');
    const second = randomBytes(12).toString('hex');
    const u = (await admin.api.prepareCreate<AdminUserOut>('/admin/users', { email, displayName: `역할대조 ${suffix} ${t}`, password: first, roles }).send()).data;
    made.push(u.id);
    const c = liveClient(base!);
    c.setCsrf((await c.api.post<MeOut>('/auth/login', { email, password: first })).data.csrfToken);
    await c.api.post('/auth/password', { currentPassword: first, newPassword: second });
    c.setCsrf((await c.api.get<MeOut>('/auth/me')).data.csrfToken);
    return c;
  }

  beforeAll(async () => {
    admin = await liveSignIn(base!, adminEmail!, adminPassword!);
    system = (await list()).filter((r) => r.isSystem);
  });

  afterAll(async () => {
    for (const id of made) {
      const u = (await admin.api.get<AdminUserOut>(`/admin/users/${id}`)).data;
      if (u.status === 'ACTIVE') await admin.api.prepareAction(`/admin/users/${id}/actions/deactivate`, u).send();
    }
    // 사용자를 먼저 껐으므로 활성 구성원이 없다(ROLE_IN_USE는 활성 구성원만 센다)
    for (const id of madeRoles) {
      const r = await detail(id);
      if (r.isActive) await prepareRoleAction(admin.api, r, 'deactivate').send();
    }
  });

  it('편집표: 권한 목록 전체가 표 순서, 행의 필드, ETag = version', async () => {
    const res = await admin.api.get<RoleDetail>(`/admin/roles/${byCode('SALES_REP').id}`);
    expect(res.data.permissions.map((p) => p.permission)).toEqual([...PERMISSION_CATALOG]);
    // 권한 키의 끝 낱말은 화면의 행위 동사 목록이나 read·manage·approve 중 하나다(tests/write-actions.test.ts와 같은 기준 — ci.sh의 frontend 이미지에는 backend/src가 없어 여기서 실서버로 본다)
    expect(res.data.permissions.map((p) => p.permission).filter((k) => !WRITE_ACTIONS.has(endWord(k)) && !READ_END_WORDS.has(endWord(k)))).toEqual([]);
    for (const p of res.data.permissions) {
      expect(Object.keys(p).sort()).toEqual(['allowedScopes', 'defaultGrants', 'editable', 'grants', 'label', 'lockedMessage', 'lockedReason', 'notice', 'permission', 'scopeBoundBy', 'scopeBoundMode']);
      expect(Array.isArray(p.scopeBoundBy)).toBe(true);
      expect(Array.isArray(p.defaultGrants)).toBe(true); // 복원 대상 시스템 역할
      expect(p.editable ? p.lockedMessage : typeof p.lockedMessage).toBe(p.editable ? null : 'string');
    }
    // 감사 화면은 화면의 표(permissionLabels.ts)로 이름을 그린다 — 서버의 label과 글자 그대로 같아야 하고, 표에 없는 권한이 있으면 안 된다(PM 결정 2026-12-27)
    const rows = res.data.permissions;
    expect(rows.filter((p) => permissionLabel(p.permission) === p.permission).map((p) => p.permission)).toEqual([]);
    expect(rows.map((p) => [p.permission, permissionLabel(p.permission)])).toEqual(rows.map((p) => [p.permission, p.label]));
    // 안내가 붙는 행은 연동 요청 조회 하나
    expect(res.data.permissions.filter((p) => p.notice !== null).map((p) => [p.permission, p.notice])).toEqual([['integration.read', '기업 전체 연동 요청의 견적 내용(고객, 금액, 단가)이 보입니다.']]);
    const boundBy = (permission: string) => res.data.permissions.find((p) => p.permission === permission)!.scopeBoundBy;
    expect([boundBy('quotation.read'), boundBy('quotation.evidence.read'), boundBy('quotation.send')]).toEqual([['opportunity.read'], ['opportunity.read', 'quotation.read'], ['quotation.read']]);
    expect(res.version).toBe(res.data.version);
  });

  it('defaultGrants: 복원 대상 3종은 배열, 운영 관리자는 모든 행 null. 영업기회 조회의 영업 담당자 기본값', async () => {
    const rep = await detail(byCode('SALES_REP').id);
    expect(rep.permissions.find((p) => p.permission === 'opportunity.read')!.defaultGrants).toEqual([{ scope: 'OWN', accessLevel: 'FULL' }]);
    expect((await detail(byCode('ADMIN').id)).permissions.every((p) => p.defaultGrants === null)).toBe(true);
  });

  it('시스템 역할의 행위: 운영 관리자는 셋 다 잠김, 영업 담당자는 이름만 잠김', async () => {
    const actions = (r: RoleDetail) => Object.fromEntries(r.availableActions.map((a) => [a.action, a.reasonCode ?? null]));
    expect(actions(await detail(byCode('ADMIN').id))).toMatchObject({ update: 'SYSTEM_ROLE_PROTECTED', 'update-permissions': 'SYSTEM_ROLE_PROTECTED', copy: 'SYSTEM_ROLE_PROTECTED' });
    expect(actions(await detail(byCode('SALES_REP').id))).toMatchObject({ update: 'SYSTEM_ROLE_PROTECTED', 'update-permissions': null, copy: null });
  });

  it('복사: 201·새 코드·원본과 같은 권한·배정 0, 같은 이름(대소문자 무시) 422 name, 운영 관리자 원본 422 sourceRoleId', async () => {
    const source = await detail(byCode('SALES_REP').id);
    const res = await prepareCopyRole(admin.api, { name: `대조역할 Case ${t}`, sourceRoleId: source.id }).send();
    expect(res.status).toBe(201);
    expect(res.data.permissions.every((p) => p.defaultGrants === null)).toBe(true);
    mine = res.data;
    madeRoles.push(mine.id);
    expect(mine).toMatchObject({ name: `대조역할 Case ${t}`, isSystem: false, isActive: true, assignedCount: 0 });
    expect(mine.code).toMatch(/^CUSTOM_\d+$/);
    expect(mine.permissions.map((p) => p.grants)).toEqual(source.permissions.map((p) => p.grants));
    expect(fieldsOf(await failure(prepareCopyRole(admin.api, { name: ` 대조역할 CASE ${t} `, sourceRoleId: source.id }).send()))).toEqual(['name:INVALID_VALUE']);
    expect(fieldsOf(await failure(prepareCopyRole(admin.api, { name: `대조불가 ${t}`, sourceRoleId: byCode('ADMIN').id }).send()))).toEqual(['sourceRoleId:INVALID_CHOICE']);
  });

  it('이름 변경: 낡은 If-Match 412, 바뀌면 version +1, 같은 이름은 그대로. 시스템 역할 409', async () => {
    const old = mine;
    mine = (await prepareRenameRole(admin.api, mine, `대조역할 ${t} 고침`).send()).data;
    expect(mine.version).toBe(old.version + 1);
    expect((await failure(prepareRenameRole(admin.api, old, `대조역할 ${t} 낡음`).send())).problem).toMatchObject({ status: 412 });
    expect((await prepareRenameRole(admin.api, mine, mine.name).send()).data.version).toBe(mine.version);
    const rep = await detail(byCode('SALES_REP').id);
    expect((await failure(prepareRenameRole(admin.api, rep, `대조 ${t}`).send())).problem).toMatchObject({ status: 409, code: 'SYSTEM_ROLE_PROTECTED' });
  });

  it('고치지 않은 편집표를 그대로 보내면 받아들여지고 version이 오르지 않는다', async () => {
    const body = replacementOf(mine.permissions, {});
    const fixed = mine.permissions.filter((p) => !p.editable);
    expect(body.filter((x) => fixed.some((p) => p.permission === x.permission))).toEqual([]);
    const res = await putPermissions(admin.api, mine, body);
    expect(res.data.version).toBe(mine.version);
    // 본문에서 뺀 잠긴 행의 부여(요약 수준 포함)는 그대로다
    expect(res.data.permissions.filter((p) => !p.editable)).toEqual(fixed);
  });

  it('규칙 위반은 422 permissions[n]에 한 번에', async () => {
    const body = replacementOf(mine.permissions, { 'lead.update': 'COMPANY', 'task.create': 'COMPANY' });
    const e = await failure(putPermissions(admin.api, mine, body));
    expect(e.problem.status).toBe(422);
    const want = ['lead.update', 'task.create'].map((p) => `permissions[${body.findIndex((x) => x.permission === p)}]:PERMISSION_NOT_ASSIGNABLE`);
    expect(fieldsOf(e).sort()).toEqual(want.sort());
  });

  it('권한을 빼면 그 사용자의 다음 요청부터 403(같은 세션), /auth/me에서도 빠진다', async () => {
    const user = await newUser('member', [mine.code]);
    expect((await user.api.get('/leads')).status).toBe(200);
    const gone = Object.fromEntries(mine.permissions.filter((p) => p.editable && p.permission.startsWith('lead.')).map((p) => [p.permission, '']));
    // 조회를 빼면 그것에 묶인 권한(활동·Task 조회 등)도 화면처럼 함께 빼야 서버가 받는다
    const res = await putPermissions(admin.api, await detail(mine.id), replacementOf(mine.permissions, effectiveOf(mine.permissions, gone).changes));
    expect(res.data.version).toBeGreaterThan(mine.version);
    mine = res.data;
    expect((await failure(user.api.get('/leads'))).problem).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect((await user.api.get<MeOut>('/auth/me')).data.permissions.map((p) => p.permission)).not.toContain('lead.read');
  });

  it('사용 중인 역할 비활성화는 409 ROLE_IN_USE + assignedCount, 시스템·새 역할의 잘못된 행위는 거부', async () => {
    const used = await detail(mine.id);
    const e = await failure(prepareRoleAction(admin.api, used, 'deactivate').send());
    expect(e.problem).toMatchObject({ status: 409, code: 'ROLE_IN_USE' });
    expect((e.problem as { body?: { assignedCount?: number } }).body?.assignedCount).toBe(1);
    expect((await failure(prepareRoleAction(admin.api, used, 'restore-defaults').send())).problem).toMatchObject({ status: 409, code: 'INVALID_STATE_TRANSITION' });
    expect((await failure(prepareRoleAction(admin.api, await detail(byCode('SALES_REP').id), 'deactivate').send())).problem).toMatchObject({ status: 409, code: 'SYSTEM_ROLE_PROTECTED' });
    expect((await failure(prepareRoleAction(admin.api, await detail(byCode('ADMIN').id), 'restore-defaults').send())).problem).toMatchObject({ status: 409, code: 'SYSTEM_ROLE_PROTECTED' });
  });

  it('배정 없는 복사 역할: 비활성화 → 선택지에서 빠짐 → 재활성화, 낡은 If-Match 412', async () => {
    const spare = (await prepareCopyRole(admin.api, { name: `대조여분 ${t}`, sourceRoleId: mine.id }).send()).data;
    madeRoles.push(spare.id);
    const choices = async () => (await admin.api.get<AdminRoleList>('/admin/roles')).data.items.map((r) => r.id);
    const off = (await prepareRoleAction(admin.api, spare, 'deactivate').send()).data;
    expect(off).toMatchObject({ isActive: false, version: spare.version + 1 });
    expect(await choices()).not.toContain(spare.id);
    expect((await failure(prepareRoleAction(admin.api, spare, 'reactivate').send())).problem).toMatchObject({ status: 412 });
    expect((await prepareRoleAction(admin.api, off, 'reactivate').send()).data.isActive).toBe(true);
    expect(await choices()).toContain(spare.id);
  });

  it('요청한 관리자가 배정받은 역할: 이름·권한 409 SELF_CHANGE_FORBIDDEN + availableActions 사유', async () => {
    const other = await newUser('admin', ['ADMIN', mine.code]);
    const seen = await detail(mine.id, other);
    const actions = Object.fromEntries(seen.availableActions.map((a) => [a.action, a.reasonCode ?? null]));
    expect(actions).toMatchObject({ update: 'SELF_CHANGE_FORBIDDEN', 'update-permissions': 'SELF_CHANGE_FORBIDDEN', copy: null });
    expect((await failure(prepareRenameRole(other.api, seen, `대조 ${t} 자기`).send())).problem).toMatchObject({ status: 409, code: 'SELF_CHANGE_FORBIDDEN' });
    expect((await failure(putPermissions(other.api, seen, replacementOf(seen.permissions, {})))).problem).toMatchObject({ status: 409, code: 'SELF_CHANGE_FORBIDDEN' });
    expect((await detail(mine.id)).assignedCount).toBe(2);
  });
});
