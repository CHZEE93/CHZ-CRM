/* global document */
// V9-FE 시스템 관리 브라우저 확인 — 운영 빌드를 따로 빌드해 실제 브라우저(Playwright Chromium)로 연다.
// 백엔드는 없다: `/auth/me`는 mock-auth(운영 관리자), 관리 API는 이 스크립트의 가짜 응답(Playwright route). 값은 모두 가상.
//
// 사용: npm run admin-check            결과: docs/admin-check/summary.md, 스크린샷 docs/screenshots/admin-*.png
//
// 확인: 라이트·다크 × 1440·1100·1024·719·390 — 사용자 목록·서랍·등록 모달·역할 변경 모달·기업 설정·공통 코드(+편집 모달)·파이프라인 단계(+수정·비활성화 창)·역할·권한(+잠김·변경·확인 창·복사 창·비활성화·기본값 복원 창)·Audit Log 각각
//       가로 스크롤 없음, 콘솔 오류·경고 0, 그려진 값 대비 전수(예외 제외 4.5:1).
//       키보드만으로: 사용자 등록 → 역할 변경 → 비활성, 비활성 → 건수 안내 → 이관 대상 선택 → 이관하고 비활성화, 각 창을 닫은 뒤 초점 복귀.
//       파이프라인 단계: 키보드로 순서 바꾸기 → 비활성화, 초점 확인.
// 비밀번호 칸이 채워진 장면은 `type=password`로 가려진 상태로만 찍는다(가상 값 — 실제 비밀번호처럼 보이지 않는 자리 표시 문자열).
// 실패가 하나라도 있으면 종료 코드 1.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { contrastInPage } from './contrast-in-page.mjs';
import { checkDisabled } from './disabled-in-page.mjs';
import { mockAuth } from './mock-auth.mjs';
import { hasOverflow } from './overflow-in-page.mjs';
import { checkToastOnTop } from './toast-on-top.mjs';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(FRONTEND_DIR, 'docs/screenshots');
const OUT = path.join(FRONTEND_DIR, 'docs/admin-check');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(OUT, { recursive: true });

const WIDTHS = [1440, 1100, 1024, 719, 390];
const THEMES = ['light', 'dark'];
const failures = [];
const fail = (m) => failures.push(m);
const rows = [];
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const ID = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const PW = 'x'.repeat(12); // 가상 자리 표시 값
const mkRole = (n, code, name, over = {}) => ({ id: ID(50 + n), code, name, isSystem: !code.startsWith('CUSTOM_'), isActive: true, assignedCount: 1, version: 1, ...over });
const ROLES = [
  mkRole(1, 'ADMIN', '운영 관리자'),
  mkRole(2, 'SALES_MANAGER', '영업 관리자'),
  mkRole(3, 'SALES_REP', '영업 담당자'),
  mkRole(4, 'INTEGRATION_OPERATOR', '연동 운영자'),
  // 새 역할(긴 이름 — 넘침 확인)과 꺼진 역할
  mkRole(5, 'CUSTOM_1', '수도권 동남부 산업용 장비 특수 거래처 전담 영업 지원 담당(가상의 긴 역할 이름)'),
  mkRole(6, 'CUSTOM_2', '단기 지원', { isActive: false }),
];

const mkUser = (id, n, over = {}) => ({ id, email: `user${n}@example.invalid`, displayName: ['', '서하린', '다른 관리자', '지은솔', '한도윤'][n] ?? `사용자 ${n}`, status: 'ACTIVE', roles: ['SALES_REP'], lastLoginAt: '2026-12-01T01:30:00Z', createdAt: '2026-11-01T00:00:00Z', deactivatedAt: null, version: 1, ...over });
const mkVal = (n, over = {}) => ({ id: ID(30 + n), codeSetId: ID(20), code: `C${n}`, label: ['', '가격 이견', '경쟁사 선택', '예산 부족', '기타'][n] ?? `코드 ${n}`, isActive: n !== 3, isSystem: n === 1, requiresNote: n === 4, sortOrder: n * 10, version: 1, ...over });

// 역할 권한 편집표(계약 v1.0.31 + scopeBoundBy·scopeBoundMode·lockedMessage). 문구·규칙은 가짜 값 — 화면은 받은 대로 그린다
const PERMISSIONS = (
  'account.read account.create account.update account.archive account.reactivate account.transfer contact.read contact.create contact.update contact.transfer contact.deactivate contact.reactivate ' +
  'lead.read lead.create lead.update lead.transition lead.reopen lead.convert lead.transfer opportunity.read opportunity.create opportunity.update opportunity.change_stage opportunity.lose opportunity.reopen opportunity.transfer ' +
  'activity.read activity.create activity.update task.read task.create task.update task.complete task.cancel task.change_due task.reassign quotation.read quotation.create quotation.submit quotation.withdraw quotation.approve quotation.send quotation.accept quotation.evidence.read ' +
  'catalog.read catalog.manage report.read integration.read integration.retry integration.mapping.manage audit.read admin.user.manage admin.role.manage admin.company.manage admin.code.manage admin.pipeline.manage'
).split(' ');
// 서버가 행마다 주는 `label`의 가짜 값
const LABELS = Object.fromEntries([...readFileSync(new URL('../src/admin/permissionLabels.ts', import.meta.url), 'utf8').matchAll(/'([a-z_.]+\.[a-z_]+)': '([^']+)'/g)].map((m) => [m[1], m[2]]));
const permissionRows = () =>
  PERMISSIONS.map((permission) => {
    const [resource] = permission.split('.');
    const locked = resource === 'admin' || resource === 'audit' || permission === 'account.read' || permission === 'contact.read';
    const allowedScopes = locked ? [] : resource === 'catalog' || resource === 'integration' ? ['COMPANY'] : ['OWN', 'COMPANY'];
    const grants = permission === 'account.read' || permission === 'contact.read' ? [{ scope: 'OWN', accessLevel: 'FULL' }, { scope: 'COMPANY', accessLevel: 'SUMMARY' }] : /^(lead|opportunity|task)\.(read|create|update)$/.test(permission) ? [{ scope: 'OWN', accessLevel: 'FULL' }] : [];
    // 견적 조회는 영업기회 조회에, 증빙 조회는 영업기회·견적 조회에 묶인다. 나머지는 같은 리소스의 조회
    const pair = ['report.read', 'quotation.read', 'quotation.evidence.read'].includes(permission) ? 'opportunity.read' : `${resource}.read`;
    const bound = !locked && pair !== permission && resource !== 'catalog' && resource !== 'integration';
    return {
      permission,
      label: LABELS[permission] ?? permission,
      grants,
      allowedScopes,
      editable: !locked,
      lockedReason: locked ? 'PERMISSION_NOT_ASSIGNABLE' : null,
      lockedMessage: locked ? '이 권한은 다른 역할에 주거나 바꿀 수 없습니다(가상 안내).' : null,
      // 지금 계약은 문자열, A3부터 배열 — 화면이 둘 다 받는다. 여기는 배열 모양
      scopeBoundBy: !bound ? [] : permission === 'quotation.evidence.read' ? [pair, 'quotation.read'] : [pair],
      scopeBoundMode: bound ? (permission === 'report.read' ? 'SAME' : 'AT_MOST') : null,
      notice: permission === 'integration.read' ? '기업 전체 연동 요청의 견적 내용(고객, 금액, 단가)이 보입니다.' : null,
      // 복원 확인 창: 시스템 역할의 기본값(가상). 넓어짐·추가·제거가 하나씩 있게
      defaultGrants: permission === 'lead.read' ? [{ scope: 'COMPANY', accessLevel: 'FULL' }] : permission === 'activity.read' ? [{ scope: 'OWN', accessLevel: 'FULL' }] : permission === 'task.create' ? [] : grants,
    };
  });
const roleActions = (r) => {
  const admin = r.code === 'ADMIN';
  const a = (action, reasonCode) => ({ action, enabled: !reasonCode, reasonCode });
  const toggle = (on) => (r.isSystem ? 'SYSTEM_ROLE_PROTECTED' : r.isActive === on ? 'INVALID_STATE_TRANSITION' : null);
  return [
    a('update', r.isSystem ? 'SYSTEM_ROLE_PROTECTED' : null),
    a('update-permissions', admin ? 'SYSTEM_ROLE_PROTECTED' : null),
    a('copy', admin ? 'SYSTEM_ROLE_PROTECTED' : r.isActive ? null : 'INVALID_STATE_TRANSITION'),
    a('deactivate', toggle(false)),
    a('reactivate', toggle(true)),
    ...(r.isSystem ? [a('restore-defaults', admin ? 'SYSTEM_ROLE_PROTECTED' : null)] : []),
  ];
};

const OWNED = {
  [ID(4)]: { counts: { leads: 3, accounts: 2, contacts: 0, opportunities: 4, quotations: 5, tasks: 7 } },
  [ID(3)]: { counts: { leads: 900, accounts: 400, contacts: 300, opportunities: 250, quotations: 80, tasks: 300 }, limit: 500 },
};

function fakeApi() {
  // 로그인한 관리자 본인의 id는 mock-auth의 `u-admin`
  const users = [mkUser('u-admin', 1, { roles: ['ADMIN'] }), mkUser(ID(2), 2, { roles: ['ADMIN'] }), mkUser(ID(3), 3, { roles: ['SALES_REP', 'CUSTOM_1', 'CUSTOM_2'] }), mkUser(ID(4), 4, { roles: ['SALES_MANAGER'] }), mkUser(ID(5), 5, { status: 'INACTIVE', deactivatedAt: '2026-12-02T00:00:00Z' })];
  const values = [1, 2, 3, 4].map((n) => mkVal(n));
  const roles = structuredClone(ROLES);
  const tables = {};
  const company = { id: ID(1), name: '데모 기업(가상)', baseCurrency: 'KRW', baseCurrencyMinorUnit: 0, timezone: 'Asia/Seoul', locale: 'ko-KR', settings: {}, version: 1 };
  const audit = [
    { id: ID(60), occurredAt: '2026-12-05T01:00:00Z', actor: { id: ID(2), name: '다른 관리자' }, actorType: 'USER', action: 'account.update', entityType: 'account', entityId: ID(70), changes: { name: ['가 회사', '나 회사'], businessEmail: ['***', '***'] }, reason: '등록번호 정정', requestRef: 'req-demo-0001', traceId: TRACE },
    { id: ID(61), occurredAt: '2026-12-04T05:20:00Z', actor: { id: 'u-admin', name: '서하린' }, actorType: 'USER', action: 'company_membership.update', entityType: 'company_membership', entityId: ID(71), changes: { roles: [['SALES_REP'], ['SALES_MANAGER']] }, reason: null, requestRef: null, traceId: TRACE },
    { id: ID(62), occurredAt: '2026-12-03T02:10:00Z', actor: { id: 'u-admin', name: '서하린' }, actorType: 'USER', action: 'role.update_permissions', entityType: 'role', entityId: ID(72), changes: { permissions: [['lead.read:OWN:FULL'], ['lead.read:COMPANY:FULL', 'quotation.send:OWN:FULL', 'quotation.evidence.read:COMPANY:FULL']] }, reason: null, requestRef: null, traceId: TRACE },
  ];
  const problemBody = (status, code, extra = {}) => ({ type: 'x', title: 'T', status, code, detail: null, traceId: TRACE, errors: [], related: [], nextAction: null, ...extra });
  const actionsOf = (u) => {
    const self = u.id === 'u-admin';
    const adminCount = users.filter((x) => x.status === 'ACTIVE' && x.roles.includes('ADMIN')).length;
    const last = u.roles.includes('ADMIN') && adminCount <= 1;
    const guard = self ? 'SELF_CHANGE_FORBIDDEN' : last ? 'LAST_ADMIN_REQUIRED' : null;
    const a = (action, reason, ok) => ({ action, enabled: !reason && ok, reasonCode: reason ?? (ok ? null : 'INVALID_STATE_TRANSITION') });
    return [a('update', null, true), a('assign-roles', guard, true), a('deactivate', guard, u.status === 'ACTIVE'), a('reactivate', null, u.status === 'INACTIVE')];
  };
  const userOut = (u) => ({ ...u, availableActions: actionsOf(u) });
  // 파이프라인 단계(계약 v1.0.27). 비활성·사용 중·긴 이름·서버가 만든 키를 함께 둔다
  const mkStage = (n, stageKey, label, over = {}) => ({ id: ID(80 + n), stageKey, label, category: 'OPEN', sortOrder: n * 10, allowsQuoteSend: false, isActive: true, openOpportunityCount: 0, ...over });
  const pipeline = {
    version: 3,
    stages: [
      mkStage(1, 'QUALIFICATION', '자격 확인', { openOpportunityCount: 12 }),
      mkStage(2, 'PROPOSAL', '제안', { allowsQuoteSend: true }),
      mkStage(3, 'NEGOTIATION', '협상', { allowsQuoteSend: true }),
      mkStage(4, 'CUSTOM_1', '현장 실사와 설치 환경 확인을 마친 뒤 기술 검토까지 끝낸 단계'),
      mkStage(5, 'CUSTOM_2', '예전 검토', { isActive: false }),
      mkStage(6, 'WON', '성공', { category: 'WON' }),
      mkStage(7, 'LOST', '실패', { category: 'LOST' }),
    ],
  };
  const stageActions = (s) => {
    const off = s.category !== 'OPEN' ? 'STAGE_PROTECTED' : !s.isActive ? 'INVALID_STATE_TRANSITION' : s.openOpportunityCount ? 'STAGE_IN_USE' : null;
    const on = s.category !== 'OPEN' ? 'STAGE_PROTECTED' : s.isActive ? 'INVALID_STATE_TRANSITION' : null;
    return [
      { action: 'update', enabled: true, reasonCode: null },
      { action: 'deactivate', enabled: !off, reasonCode: off },
      { action: 'reactivate', enabled: !on, reasonCode: on },
    ];
  };
  const pipelineOut = () => ({ id: ID(79), name: '기본 파이프라인', version: pipeline.version, stages: [...pipeline.stages].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => ({ ...s, availableActions: stageActions(s) })) });

  return async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace('/api/v1', '');
    const method = req.method();
    const reply = (status, body, headers = {}) => route.fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', headers: { 'X-Trace-Id': TRACE, ...headers }, body: body === null ? '' : JSON.stringify(body) });
    const body = () => JSON.parse(req.postData() ?? '{}');
    const ifMatch = req.headers()['if-match'];

    if (p === '/admin/roles' && method === 'GET') return reply(200, { items: url.searchParams.get('includeInactive') === 'true' ? roles : roles.filter((r) => r.isActive) });
    if (p.startsWith('/admin/roles')) {
      const rowsFor = (r) => (tables[r.id] ??= permissionRows()).map((row) => ({ ...row, defaultGrants: r.isSystem && r.code !== 'ADMIN' ? row.defaultGrants : null }));
      const detail = (r, status = 200) => reply(status, { ...r, permissions: rowsFor(r), availableActions: roleActions(r) }, { ETag: `"${r.version}"` });
      if (p === '/admin/roles') {
        const created = mkRole(9, 'CUSTOM_3', body().name, { assignedCount: 0 });
        roles.push(created);
        return detail(created, 201);
      }
      const [, rid, sub, action] = /^\/admin\/roles\/([^/]+)(\/permissions|\/actions\/(deactivate|reactivate|restore-defaults))?$/.exec(p) ?? [];
      const r = roles.find((x) => x.id === rid);
      if (!r) return reply(404, problemBody(404, 'NOT_FOUND'));
      if (method === 'GET') return detail(r);
      if (ifMatch !== `"${r.version}"`) return reply(412, problemBody(412, 'VERSION_CONFLICT', { currentVersion: r.version }));
      r.version += 1;
      if (action === 'restore-defaults') tables[rid] = (tables[rid] ??= permissionRows()).map((row) => ({ ...row, grants: row.defaultGrants }));
      else if (action) r.isActive = action === 'reactivate';
      else if (sub) {
        const sent = body().permissions;
        tables[rid] = (tables[rid] ??= permissionRows()).map((row) => (row.editable ? { ...row, grants: sent.filter((x) => x.permission === row.permission).map((x) => ({ scope: x.scope, accessLevel: 'FULL' })) } : row));
      } else r.name = body().name;
      return detail(r);
    }
    if (p === '/lookups/assignable-members') {
      const role = (code) => ({ code, name: ROLES.find((r) => r.code === code).name });
      const member = (userId, displayName, code, transferEligible) => ({ userId, displayName, roles: [role(code)], transferEligible });
      return reply(200, {
        items: [
          member('u-admin', '서하린', 'ADMIN', false),
          member(ID(2), '다른 관리자', 'ADMIN', false),
          member(ID(3), '지은솔', 'SALES_REP', true),
          member(ID(4), '한도윤', 'SALES_MANAGER', true),
          member(ID(6), '박서연', 'CUSTOM_1', true),
        ],
      });
    }
    if (p === '/admin/users' && method === 'GET') {
      const st = url.searchParams.get('status');
      const role = url.searchParams.get('role');
      const q = url.searchParams.get('q');
      const items = users.filter((u) => (!st || u.status === st) && (!role || u.roles.includes(role)) && (!q || u.displayName.includes(q) || u.email.includes(q)));
      return reply(200, { items, page: 1, pageSize: Number(url.searchParams.get('pageSize') ?? 50), total: items.length });
    }
    if (p === '/admin/users' && method === 'POST') {
      const b = body();
      if (users.some((u) => u.email === b.email)) return reply(409, problemBody(409, 'EMAIL_ALREADY_REGISTERED'));
      const created = mkUser(ID(9), 9, { email: b.email, displayName: b.displayName, roles: b.roles, lastLoginAt: null });
      users.push(created);
      return reply(201, userOut(created), { ETag: '"1"' });
    }
    const um = /^\/admin\/users\/([^/]+)(\/roles|\/actions\/(deactivate|reactivate))?$/.exec(p);
    if (um) {
      const u = users.find((x) => x.id === um[1]);
      if (!u) return reply(404, problemBody(404, 'NOT_FOUND'));
      if (method === 'GET') return reply(200, userOut(u), { ETag: `"${u.version}"` });
      if (ifMatch !== `"${u.version}"`) return reply(412, problemBody(412, 'VERSION_CONFLICT', { currentVersion: u.version }));
      if (um[3] === 'deactivate' && OWNED[u.id] && !body().transferToUserId) {
        // 열린 소유 레코드가 있는 사용자(한도윤 = 이관 가능, 지은솔 = 상한 초과)
        return reply(409, problemBody(409, 'OPEN_RECORDS_OWNED', { nextAction: 'CHOOSE_ASSIGNEE', openRecords: OWNED[u.id].counts, ...(OWNED[u.id].limit ? { transferLimit: OWNED[u.id].limit } : {}) }));
      }
      if (um[3]) u.status = um[3] === 'deactivate' ? 'INACTIVE' : 'ACTIVE';
      else if (um[2] === '/roles') u.roles = body().roles;
      else Object.assign(u, body());
      u.version += 1;
      return reply(200, userOut(u), { ETag: `"${u.version}"` });
    }
    if (p === '/admin/company') {
      const acts = [{ action: 'update', enabled: true, reasonCode: null }];
      if (method === 'GET') return reply(200, { ...company, availableActions: acts }, { ETag: `"${company.version}"` });
      Object.assign(company, body(), { version: company.version + 1 });
      return reply(200, { ...company, availableActions: acts }, { ETag: `"${company.version}"` });
    }
    if (p === '/admin/code-sets') return reply(200, { items: [{ id: ID(20), code: 'LOSS_REASON', name: '실패 사유', isSystem: true, valueCount: values.length }, { id: ID(21), code: 'INDUSTRY', name: '업종', isSystem: false, valueCount: 0 }] });
    const vm = /^\/admin\/code-sets\/([^/]+)\/values(?:\/([^/]+)(?:\/actions\/(activate|deactivate))?)?$/.exec(p);
    if (vm) {
      if (!vm[2]) {
        if (method === 'GET') return reply(200, { items: vm[1] === ID(20) ? values : [] });
        const created = mkVal(9, { ...body(), id: ID(39), codeSetId: vm[1], isSystem: false });
        values.push(created);
        return reply(201, { ...created, availableActions: [] }, { ETag: '"1"' });
      }
      const v = values.find((x) => x.id === vm[2]);
      if (!v) return reply(404, problemBody(404, 'NOT_FOUND'));
      const acts = [
        { action: 'update', enabled: true, reasonCode: null },
        { action: 'activate', enabled: !v.isActive, reasonCode: v.isActive ? 'INVALID_STATE_TRANSITION' : null }, { action: 'deactivate', enabled: v.isActive, reasonCode: v.isActive ? null : 'INVALID_STATE_TRANSITION' },
        { action: 'delete', enabled: !v.isSystem, reasonCode: v.isSystem ? 'SYSTEM_CODE_PROTECTED' : null },
      ];
      if (method === 'GET') return reply(200, { ...v, availableActions: acts }, { ETag: `"${v.version}"` });
      if (ifMatch !== `"${v.version}"`) return reply(412, problemBody(412, 'VERSION_CONFLICT', { currentVersion: v.version }));
      if (method === 'DELETE') {
        values.splice(values.indexOf(v), 1);
        return route.fulfill({ status: 204 });
      }
      if (vm[3]) v.isActive = vm[3] === 'activate';
      else Object.assign(v, body());
      v.version += 1;
      return reply(200, { ...v, availableActions: acts }, { ETag: `"${v.version}"` });
    }
    if (p.startsWith('/admin/pipeline')) {
      const ok = () => reply(200, pipelineOut(), { ETag: `"${pipeline.version}"` });
      if (method === 'GET') return ok();
      if (ifMatch !== `"${pipeline.version}"`) return reply(412, problemBody(412, 'VERSION_CONFLICT', { currentVersion: pipeline.version }));
      pipeline.version += 1;
      if (p === '/admin/pipeline/stages/order') {
        const ids = body().stageIds;
        for (const s of pipeline.stages) s.sortOrder = ids.includes(s.id) ? (ids.indexOf(s.id) + 1) * 10 : s.category === 'WON' ? 900 : 910;
        return ok();
      }
      const sm = /^\/admin\/pipeline\/stages\/([^/]+)\/actions\/(deactivate|reactivate)$/.exec(p);
      if (sm) pipeline.stages.find((s) => s.id === sm[1]).isActive = sm[2] === 'reactivate';
      return ok();
    }
    if (p === '/audit-logs') {
      const cursor = url.searchParams.get('cursor');
      return reply(200, cursor ? { items: [], nextCursor: null } : { items: audit, nextCursor: 'cur-2' });
    }
    return reply(404, problemBody(404, 'NOT_FOUND'));
  };
}

async function newPage(browser, theme, width, msgs, label) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
  await mockAuth(ctx, { role: 'ADMIN' });
  const fake = fakeApi();
  // mock-auth의 기본 빈 응답보다 뒤에 등록해 이 화면 경로를 이 대역이 답한다
  await ctx.route(/\/api\/v1\/(admin\/(users|roles|company|code-sets|pipeline)|audit-logs|lookups\/assignable-members)/, fake);
  await ctx.addInitScript(() => {
    try {
      sessionStorage.clear();
    } catch {
      /* 무시 */
    }
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    // 이관 단계를 열려고 일부러 받는 409 OPEN_RECORDS_OWNED는 브라우저가 자원 오류로 콘솔에 남긴다 — 기대한 응답이다
    // 다른 곳의 409 콘솔 오류는 계속 실패다 — 요청 주소가 사용자 비활성화 행위일 때만 무시한다
    if (/status of 409 \(Conflict\)/.test(m.text()) && /\/admin\/users\/[^/]+\/actions\/deactivate$/.test(m.location().url)) return;
    if (m.type() === 'error' || m.type() === 'warning') msgs.push(`${label} [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => msgs.push(`${label} [pageerror] ${e.message}`));
  return { ctx, page };
}

async function scan(page, label) {
  const rs = await page.evaluate(contrastInPage);
  const bad = rs.filter((r) => r.ratio !== null && r.ratio < r.need && !r.exception);
  for (const b of bad) fail(`대비 미달 ${label}: "${b.text}" ${b.fg} on ${b.bg} = ${b.ratio} (< ${b.need})`);
  return rs.length;
}

async function hscroll(page, label) {
  const h = await hasOverflow(page);
  if (h) fail(`가로 스크롤 ${label}`);
  return h;
}

async function active(page) {
  return page.evaluate(() => {
    const a = document.activeElement;
    return a ? `${a.tagName.toLowerCase()}:${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 24)}` : 'none';
  });
}

async function tabTo(page, predicate) {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(predicate)) return true;
  }
  return false;
}

const dialogOpen = '[role="dialog"]:not([hidden])';

async function main() {
  const outDir = path.join(FRONTEND_DIR, '.compare-tmp/dist-admin');
  await build({ root: FRONTEND_DIR, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const server = await preview({ root: FRONTEND_DIR, build: { outDir }, preview: { port: 4797, strictPort: false, open: false }, logLevel: 'silent' });
  const base = `http://localhost:${server.config.preview.port}`;
  const browser = await chromium.launch();
  const msgs = [];
  try {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const label = `${theme}/${width}`;
        const shot = (page, name) => (width === 1440 || width === 390 ? page.screenshot({ path: path.join(SHOTS, `admin-${name}-${theme}-${width}.png`) }) : null);
        const { ctx, page } = await newPage(browser, theme, width, msgs, label);
        const counts = [];
        let h = false;
        const step = async (name, ready) => {
          if (ready) await ready();
          await page.mouse.move(2, 2);
          h = (await hscroll(page, `${label} ${name}`)) || h;
          counts.push(await scan(page, `${label} ${name}`));
          await checkDisabled(page, `${label} ${name}`, fail, name === 'pipeline' ? ['btn.danger'] : []);
          await shot(page, name);
        };
        // 사용자 목록
        await page.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
        await step('users', () => page.waitForSelector('tr[data-row-id]'));
        if (width === 390) await checkToastOnTop(page, `${theme} 사용자 목록`, fail, { sticky: true, height: 460 });
        // 역할 필터(새 역할·꺼진 역할 이름)
        await page.getByRole('button', { name: /^역할/ }).click();
        await step('users-role-filter', () => page.waitForSelector('[role="menuitemradio"]:has-text("(비활성)")'));
        await page.keyboard.press('Escape');
        // 서랍(다른 사용자) · 자기 자신(막힌 버튼 + 사유)
        await page.goto(`${base}/admin/users?user=${ID(3)}`, { waitUntil: 'networkidle' });
        await step('user-drawer', () => page.waitForSelector('.c-drawer [data-slot="email"]'));
        await page.goto(`${base}/admin/users?user=u-admin`, { waitUntil: 'networkidle' });
        await step('user-drawer-self', () => page.waitForSelector('.c-drawer [data-slot="email"]'));
        // 역할 변경 모달
        await page.goto(`${base}/admin/users?user=${ID(3)}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('.c-drawer [data-slot="email"]');
        await page.getByRole('button', { name: '역할 변경' }).click();
        await step('user-roles', async () => {
          await page.waitForSelector(`${dialogOpen} [data-role]`);
          await page.waitForSelector(`${dialogOpen} [data-slot="inactive-roles-notice"]`);
          await page.waitForTimeout(250);
        });
        // 비활성화 → 열린 레코드 이관 단계(한도윤) · 상한 초과(지은솔)
        for (const [name, id, ready] of [
          ['user-transfer', ID(4), `${dialogOpen} [data-slot="open-records"]`],
          ['user-transfer-limit', ID(3), `${dialogOpen} [data-slot="transfer-limit"]`],
        ]) {
          await page.goto(`${base}/admin/users?user=${id}`, { waitUntil: 'networkidle' });
          await page.waitForSelector('.c-drawer [data-slot="email"]');
          await page.getByRole('button', { name: '비활성', exact: true }).click();
          await page.getByRole('button', { name: '비활성으로 바꾸기' }).click();
          await step(name, async () => {
            await page.waitForSelector(ready);
            if (name === 'user-transfer') {
              await page.waitForSelector('[data-state-region="transfer-target-select"] select option[value]:not([value=""])', { state: 'attached' });
              await page.getByLabel(/이관받을 사용자/).selectOption({ index: 1 });
            }
            await page.waitForTimeout(250);
          });
        }
        // 등록 모달(비밀번호 칸은 가려진 채로 채운다)
        await page.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: /사용자 등록/ }).click();
        await step('user-create', async () => {
          await page.waitForSelector(`${dialogOpen} [data-role]`);
          await page.getByLabel(/이메일/).fill('new.person@example.invalid');
          await page.getByLabel(/표시명/).fill('새 사용자');
          await page.getByLabel(/초기 비밀번호/).fill(PW);
          await page.waitForTimeout(250);
        });
        // 기업 설정
        await page.goto(`${base}/admin/company`, { waitUntil: 'networkidle' });
        await step('company', () => page.waitForSelector('[data-state-region="company-settings"] input'));
        // 공통 코드 + 편집 모달
        await page.goto(`${base}/admin/codes`, { waitUntil: 'networkidle' });
        await step('codes', () => page.waitForSelector('[data-state-region="code-values"] tr[data-row-id]'));
        await page.getByRole('button', { name: '코드 편집: 가격 이견' }).click();
        await step('code-edit', async () => {
          await page.waitForSelector(`${dialogOpen} [data-slot="code-actions"] button`);
          await page.waitForTimeout(250);
        });
        // 파이프라인 단계 + 수정 모달 + 비활성화 확인 창
        await page.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
        await step('pipeline', () => page.waitForSelector('[data-state-region="pipeline-stages"] tr[data-row-id]'));
        await page.locator(`tr[data-row-id="${ID(82)}"] [data-action="update"]`).click();
        await step('pipeline-edit', async () => {
          await page.waitForSelector(`${dialogOpen} input[name="label"]`);
          await page.waitForTimeout(250);
        });
        await page.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
        await page.locator(`tr[data-row-id="${ID(82)}"] [data-action="deactivate"]`).click();
        await step('pipeline-deactivate', async () => {
          await page.waitForSelector(`${dialogOpen} [data-action="toggle-confirm"]`);
          await page.waitForTimeout(250);
        });
        // 역할·권한: 편집표(긴 이름 역할) · 잠긴 역할 · 고친 상태(맞지 않는 범위 + 변경 요약) · 넓힘 확인 창 · 복사 창
        await page.goto(`${base}/admin/roles?role=${ID(55)}`, { waitUntil: 'networkidle' });
        await step('roles', () => page.waitForSelector('tr[data-permission]'));
        await page.goto(`${base}/admin/roles?role=${ID(51)}`, { waitUntil: 'networkidle' });
        await step('roles-locked', () => page.waitForSelector('[data-slot="blocked-reason"]'));
        await page.goto(`${base}/admin/roles?role=${ID(55)}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('tr[data-permission]');
        await page.locator('tr[data-permission="lead.read"] select').selectOption('');
        await step('roles-changed', async () => {
          await page.waitForSelector('[data-slot="cascade-notice"] li');
          await page.locator('[data-slot="change-summary"]').scrollIntoViewIfNeeded();
        });
        await page.locator('tr[data-permission="lead.read"] select').selectOption('COMPANY');
        await page.getByRole('button', { name: '권한 저장' }).click();
        await step('roles-widen', async () => {
          await page.waitForSelector(`${dialogOpen} [data-slot="widened"]`);
          await page.waitForTimeout(250);
        });
        await page.locator(`${dialogOpen} [data-action="widen-cancel"]`).click();
        await page.locator('[data-action="discard"]').click();
        await page.getByRole('button', { name: '이 역할 복사' }).click();
        await step('roles-copy', async () => {
          await page.waitForSelector(`${dialogOpen} input[name="name"]`);
          await page.waitForTimeout(250);
        });
        await page.goto(`${base}/admin/roles?role=${ID(55)}`, { waitUntil: 'networkidle' });
        await page.locator('[data-action="deactivate"]').click();
        await step('roles-deactivate', async () => {
          await page.waitForSelector(`${dialogOpen} [data-slot="assigned-count"]`);
          await page.waitForTimeout(250);
        });
        await page.goto(`${base}/admin/roles?role=${ID(53)}`, { waitUntil: 'networkidle' });
        await page.locator('[data-action="restore-defaults"]').click();
        await step('roles-restore', async () => {
          await page.waitForSelector(`${dialogOpen} [data-slot="restore-summary"]`);
          await page.waitForTimeout(250);
        });
        // Audit Log
        await page.goto(`${base}/admin/audit-log`, { waitUntil: 'networkidle' });
        await step('audit', () => page.waitForSelector('tr[data-row-id]'));
        rows.push(`| ${theme} | ${width} | ${h ? '있음' : '없음'} | ${counts.join('/')} |`);
        await ctx.close();
      }
    }

    // ---------------------------------------------------------------- 키보드 흐름 (라이트 1440): 등록 → 역할 변경 → 비활성
    const steps = [];
    const { ctx, page } = await newPage(browser, 'light', 1440, msgs, 'keyboard');
    await page.goto(`${base}/admin/users`, { waitUntil: 'networkidle' });
    await page.waitForSelector('tr[data-row-id]');
    const reached = await tabTo(page, () => (document.activeElement?.textContent ?? '').includes('사용자 등록'));
    steps.push(`Tab으로 사용자 등록 도달: ${reached}`);
    if (!reached) fail('키보드: 사용자 등록 버튼에 닿지 못함');
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${dialogOpen} [data-role]`);
    steps.push(`등록 모달 첫 초점: ${await active(page)}`);
    await page.keyboard.type('keyboard.person@example.invalid');
    await page.keyboard.press('Tab');
    await page.keyboard.type('키보드 사용자');
    await page.keyboard.press('Tab');
    await page.keyboard.type(PW);
    const masked = await page.evaluate(() => document.activeElement?.getAttribute('type'));
    steps.push(`비밀번호 칸 type=${masked}`);
    if (masked !== 'password') fail('비밀번호 칸이 가려져 있지 않음');
    await page.screenshot({ path: path.join(SHOTS, 'admin-user-create-keyboard-light-1440.png') });
    await page.getByRole('checkbox', { name: '영업 담당자' }).focus();
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: '등록', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector(dialogOpen + ' [data-role]', { state: 'detached' });
    await page.waitForSelector('.c-drawer [data-slot="email"]');
    const empty = await page.evaluate(() => [...document.querySelectorAll('input[type="password"]')].every((i) => i.value === ''));
    steps.push(`등록 성공 → 서랍 열림, 남은 비밀번호 입력 칸 비어 있음: ${empty}`);
    // 역할 변경
    const r1 = await tabTo(page, () => (document.activeElement?.textContent ?? '').trim() === '역할 변경');
    steps.push(`Tab으로 역할 변경 도달: ${r1}`);
    if (!r1) fail('키보드: 역할 변경 버튼에 닿지 못함');
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${dialogOpen} [data-role]`);
    await page.waitForTimeout(250);
    const notice = await page.locator('[data-slot="roles-session-notice"]').textContent();
    steps.push(`역할 변경 안내: "${notice}"`);
    await page.getByRole('checkbox', { name: '영업 관리자' }).focus();
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: '역할 변경' }).last().focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${dialogOpen} [data-role]`, { state: 'detached' });
    const afterRoles = await active(page);
    steps.push(`역할 변경 뒤 초점: ${afterRoles}`);
    if (!afterRoles.includes('역할 변경')) fail(`키보드: 역할 변경 창을 닫은 뒤 초점 복귀 실패(${afterRoles})`);
    // 비활성
    const r2 = await tabTo(page, () => (document.activeElement?.textContent ?? '').trim() === '비활성');
    if (!r2) fail('키보드: 비활성 버튼에 닿지 못함');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"][aria-labelledby]:has-text("비활성으로 바꿉니다")');
    steps.push(`비활성 확인 창 첫 초점: ${await active(page)}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"]:has-text("비활성으로 바꿉니다")', { state: 'detached' });
    const back = await active(page);
    steps.push(`취소 뒤 초점: ${back}`);
    if (!back.includes('비활성')) fail(`키보드: 확인 창을 닫은 뒤 초점 복귀 실패(${back})`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"]:has-text("비활성으로 바꿉니다")');
    await page.getByRole('button', { name: '비활성으로 바꾸기' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.c-drawer .p-chip.gray:has-text("비활성")');
    await page.waitForTimeout(150);
    const settled = await active(page);
    const inFooter = await page.evaluate(() => !!document.activeElement?.closest('.c-drawer-f'));
    steps.push(`비활성 전환 뒤 초점: ${settled}`);
    if (!inFooter || settled.includes('비활성')) fail(`키보드: 비활성 전환 뒤 초점이 서랍의 다음 행위가 아님(${settled})`);
    // 비활성화 → 건수 안내 → 이관 대상 선택 → 이관하고 비활성화 → 초점 복귀(한도윤)
    await page.goto(`${base}/admin/users?user=${ID(4)}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.c-drawer [data-slot="email"]');
    const r3 = await tabTo(page, () => (document.activeElement?.textContent ?? '').trim() === '비활성');
    if (!r3) fail('키보드(이관): 비활성 버튼에 닿지 못함');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"]:has-text("비활성으로 바꿉니다")');
    await page.getByRole('button', { name: '비활성으로 바꾸기' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${dialogOpen} [data-slot="open-records"]`);
    await page.waitForSelector('[data-state-region="transfer-target-select"] select option[value]:not([value=""])', { state: 'attached' });
    await page.waitForTimeout(150);
    const countText = await page.locator('[data-slot="open-records"]').textContent();
    steps.push(`이관 단계 건수 안내: "${countText}"`);
    if (!countText.includes('영업기회') || countText.includes('담당자')) fail(`키보드(이관): 건수 안내가 기대와 다름(${countText})`);
    const first = await active(page);
    steps.push(`이관 단계 첫 초점: ${first}`);
    if (!first.startsWith('select')) fail(`키보드(이관): 이관 단계 첫 초점이 선택 칸이 아님(${first})`);
    const submitDisabled = await page.getByRole('button', { name: '이관하고 비활성화' }).isDisabled();
    if (!submitDisabled) fail('키보드(이관): 대상을 고르기 전에 진행 버튼이 켜져 있음');
    await page.keyboard.press('ArrowDown');
    await page.getByRole('button', { name: '이관하고 비활성화' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.c-drawer .p-chip.gray:has-text("비활성")');
    await page.waitForTimeout(150);
    const settled2 = await active(page);
    const inFooter2 = await page.evaluate(() => !!document.activeElement?.closest('.c-drawer-f'));
    steps.push(`이관하고 비활성화 뒤 초점: ${settled2}`);
    if (!inFooter2 || settled2.includes('비활성')) fail(`키보드(이관): 성공 뒤 초점이 서랍의 다음 행위가 아님(${settled2})`);
    // 파이프라인 단계: 키보드만으로 순서 바꾸기(⋯ → 위로 이동) → 비활성화 → 초점
    await page.goto(`${base}/admin/pipeline`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-state-region="pipeline-stages"] tr[data-row-id]');
    const r4 = await tabTo(page, () => (document.activeElement?.getAttribute('aria-label') ?? '') === '제안 순서 바꾸기');
    steps.push(`Tab으로 '제안 순서 바꾸기' 도달: ${r4}`);
    if (!r4) fail('키보드(단계): 순서 바꾸기 버튼에 닿지 못함');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="menu"] [role="menuitem"]:focus');
    await page.keyboard.press('Enter'); // 첫 항목 = 위로 이동
    await page.waitForFunction(() => document.querySelector('[data-state-region="pipeline-stages"] tbody tr')?.getAttribute('data-stage') === 'PROPOSAL');
    await page.waitForSelector('.p-toast:has-text("순서를 바꿨습니다")');
    const moved = await active(page);
    steps.push(`순서 바꾼 뒤 초점: ${moved}`);
    if (!moved.includes('제안 순서 바꾸기')) fail(`키보드(단계): 순서 바꾼 뒤 초점이 같은 단계의 메뉴가 아님(${moved})`);
    await page.locator(`tr[data-row-id="${ID(82)}"] [data-action="deactivate"]`).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${dialogOpen} [data-action="toggle-confirm"]`);
    await page.locator(`${dialogOpen} [data-action="toggle-confirm"]`).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector(`tr[data-row-id="${ID(82)}"] [data-action="reactivate"]`);
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'reactivate');
    steps.push(`비활성화 뒤 초점: ${await active(page)}`);
    // 역할·권한: 키보드만으로 권한 선택 → 넓힘 확인 → 저장 → 초점
    await page.goto(`${base}/admin/roles?role=${ID(55)}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('tr[data-permission]');
    const r5 = await tabTo(page, () => document.activeElement?.getAttribute('aria-label') === 'Lead 조회 범위');
    steps.push(`Tab으로 'Lead 조회 범위' 도달: ${r5}`);
    if (!r5) fail('키보드(역할): 권한 선택에 닿지 못함');
    await page.keyboard.press('End'); // 마지막 선택지 = 기업 전체
    await page.keyboard.press('Tab');
    const chosen = await page.locator('tr[data-permission="lead.read"] select').inputValue();
    if (chosen !== 'COMPANY') fail(`키보드(역할): 선택이 바뀌지 않음(${chosen})`);
    await page.getByRole('button', { name: '권한 저장' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${dialogOpen} [data-slot="widened"]`);
    steps.push(`넓힘 확인 창 첫 초점: ${await active(page)}`);
    await page.locator(`${dialogOpen} [data-action="widen-confirm"]`).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.p-toast:has-text("권한을 저장했습니다")');
    await page.waitForFunction(() => document.activeElement?.id === 'role-name');
    steps.push(`저장 뒤 초점: ${await active(page)}`);
    await ctx.close();

    writeFileSync(
      path.join(OUT, 'summary.md'),
      ['# 시스템 관리 브라우저 확인 (V9-FE)', '', '| 테마 | 폭 | 가로 스크롤 | 대비 검사 항목 수(사용자/역할 필터/서랍/본인 서랍/역할/이관/이관 상한/등록/기업/코드/코드편집/단계/단계 수정/단계 비활성화/역할/역할 잠김/역할 변경/넓힘 확인/역할 복사/역할 비활성화/기본값 복원/Audit) |', '|---|---|---|---|', ...rows, '', '## 키보드 흐름', '', ...steps.map((s) => `- ${s}`), '', `## 콘솔 오류·경고: ${msgs.length}건`, ...msgs.map((m) => `- ${m}`), '', `## 실패: ${failures.length}건`, ...failures.map((f) => `- ${f}`), ''].join('\n'),
    );
    for (const m of msgs) fail(`콘솔: ${m}`);
  } finally {
    await browser.close();
    server.httpServer.close();
  }
  if (failures.length) {
    console.error(`[admin-check] 실패 ${failures.length}건\n` + failures.map((f) => ' - ' + f).join('\n'));
    process.exit(1);
  }
  console.log(`[admin-check] 통과 — ${rows.length}개 조합, 결과 docs/admin-check/summary.md`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
