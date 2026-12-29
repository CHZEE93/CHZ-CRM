// @vitest-environment jsdom
/**
 * P6-FE-b ERP 매핑 점검 (screen-spec §9.4, api-conventions §10.2): 대상 전환 · 필터 · 정렬 · 페이지 · 등록·정정 · 412 · 422 · 404 · 403 ·
 * 읽기 전용 · 이중 제출 방지 · 연동 요청 서랍과의 캐시 연동. 응답은 계약 기준 가짜 응답 계층(scripts/mapping-fake.mjs) — 실서버 대조 아님.
 */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMappingFake, defaultMappings, TRACE, type MappingFake } from '../scripts/mapping-fake.mjs';
import { renderAppAt, setupDom } from './helpers/appEnv';
import { FAKE_USERS } from '../src/auth/fakeUsers';

beforeEach(setupDom);
afterEach(() => cleanup());

const user = () => userEvent.setup({ delay: null });
const OPERATOR = FAKE_USERS.INTEGRATION_OPERATOR;
const READER = { ...OPERATOR, permissions: OPERATOR.permissions.filter((p) => p !== 'integration.mapping.manage') };

const rows = () => [...document.querySelectorAll('tr[data-row-id]')].map((r) => r.getAttribute('data-row-id'));
const listCalls = (f: MappingFake) => f.log.filter((r) => r.method === 'GET' && r.path === '/integration/mappings');
const puts = (f: MappingFake) => f.log.filter((r) => r.method === 'PUT');

async function open(entry = '/admin/erp-mapping', opts: { fake?: MappingFake; user?: typeof OPERATOR; ready?: boolean } = {}) {
  const fake = opts.fake ?? createMappingFake();
  const env = renderAppAt(entry, (r) => fake.handle(r), opts.user ?? OPERATOR);
  if (opts.ready !== false) await waitFor(() => expect(rows().length).toBeGreaterThan(0));
  return { fake, ...env };
}

const dialog = () => screen.findByRole('dialog', { name: /매핑을 (등록|정정)합니다/ });
const rowButton = (number: string) => screen.getByRole('button', { name: new RegExp(`^${number} .*매핑 (등록|정정)$`) });

describe('목록', () => {
  it('기본은 품목 — targetType=PRODUCT, 기본 정렬 number, 열과 상태 표시', async () => {
    const { fake } = await open();
    expect(listCalls(fake)[0]!.query).toMatchObject({ targetType: 'PRODUCT', sort: 'number', page: '1', pageSize: '50' });
    expect(rows()).toEqual(['p-1', 'p-2', 'p-3']);
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent?.replace(/[↑↓↕\s]+$/, ''));
    expect(headers).toEqual(['품목 코드', '명칭', '대상 Item', '대상 단위', '상태', '최근 변경']);
    expect(document.querySelector('tr[data-row-id="p-1"]')!.textContent).toContain('정상');
    expect(document.querySelector('tr[data-row-id="p-1"]')!.textContent).toContain('2026-12-20 10:00 · 문재희');
    expect(document.querySelector('tr[data-row-id="p-2"] [data-chip="unmapped"]')).toBeTruthy();
    expect(document.querySelector('tr[data-row-id="p-3"]')!.textContent).toContain('비활성');
  });

  it('대상 전환: 고객 — 열이 바뀌고 상태 선택지가 보관, 상태 조건은 풀린다', async () => {
    const u = user();
    const { fake, router } = await open('/admin/erp-mapping?status=INACTIVE');
    await u.click(screen.getByRole('radio', { name: '고객' }));
    await waitFor(() => expect(rows()).toEqual(['c-1', 'c-2', 'c-3']));
    expect(listCalls(fake).at(-1)!.query.targetType).toBe('CUSTOMER');
    expect(listCalls(fake).at(-1)!.query.status).toBeUndefined();
    expect(router.state.location.search).toBe('?target=CUSTOMER');
    expect(screen.getByRole('radio', { name: '보관' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: '대상 단위' })).toBeNull();
  });

  it('주소에 다른 대상의 상태가 남아 있으면 보내지 않는다', async () => {
    const { fake } = await open('/admin/erp-mapping?target=PRODUCT&status=ARCHIVED');
    expect(listCalls(fake)[0]!.query.status).toBeUndefined();
  });

  it('검색·상태·매핑 여부 필터와 정렬·페이지가 서버 파라미터로 간다', async () => {
    const u = user();
    const many = Array.from({ length: 60 }, (_, i) => ({ ...defaultMappings()[1]!, id: `p-${i}`, number: `P-${String(i).padStart(4, '0')}` }));
    const { fake } = await open('/admin/erp-mapping', { fake: createMappingFake({ items: many }) });
    await u.click(screen.getByRole('radio', { name: '미매핑' }));
    await waitFor(() => expect(listCalls(fake).at(-1)!.query.mappingStatus).toBe('UNMAPPED'));
    await u.click(screen.getByRole('radio', { name: '활성' }));
    await waitFor(() => expect(listCalls(fake).at(-1)!.query.status).toBe('ACTIVE'));
    await u.click(screen.getByRole('button', { name: /^대상 Item/ }));
    await waitFor(() => expect(listCalls(fake).at(-1)!.query.sort).toBe('erpId'));
    await u.click(screen.getByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(listCalls(fake).at(-1)!.query.page).toBe('2'));
    await u.type(screen.getByRole('textbox', { name: '매핑 검색' }), '케이블{Enter}');
    await waitFor(() => expect(listCalls(fake).at(-1)!.query).toMatchObject({ q: '케이블', page: '1' }));
  });

  it('빈 상태를 구분한다: 미매핑 0건 · 조건 결과 없음 · 마스터 없음', async () => {
    const mapped = [defaultMappings()[0]!];
    await open('/admin/erp-mapping?mapping=UNMAPPED', { fake: createMappingFake({ items: mapped }), ready: false });
    await waitFor(() => expect(document.querySelector('[data-state-region="mapping-list"][data-state="empty"]')?.textContent).toContain('미매핑 품목이 없습니다.'));
    cleanup();
    const u = user();
    await open('/admin/erp-mapping?q=zzz', { ready: false });
    await waitFor(() => expect(document.querySelector('[data-state-region="mapping-list"][data-state="no-results"]')?.textContent).toContain('조건에 맞는 품목이 없습니다.'));
    await u.click(screen.getByRole('button', { name: '필터 초기화' }));
    await waitFor(() => expect(rows().length).toBe(3));
    cleanup();
    await open('/admin/erp-mapping?target=CUSTOMER', { fake: createMappingFake({ items: mapped }), ready: false });
    await waitFor(() => expect(document.querySelector('[data-state-region="mapping-list"][data-state="empty"]')?.textContent).toContain('등록된 고객이 없습니다.'));
  });

  it('조회 오류는 배너 + 다시 시도', async () => {
    const fake = createMappingFake();
    fake.force('GET', { status: 500, headers: {}, body: JSON.stringify({ type: 'about:blank', title: 'x', status: 500, code: 'INTERNAL_ERROR', traceId: TRACE }) });
    const u = user();
    await open('/admin/erp-mapping', { fake, ready: false });
    expect((await screen.findByRole('alert')).textContent).toContain(TRACE);
    await u.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(rows().length).toBe(3));
  });

  it('조회 권한이 없으면 화면을 볼 수 없다', async () => {
    await open('/admin/erp-mapping', { user: FAKE_USERS.SALES_REP, ready: false });
    expect(screen.getByRole('alert').textContent).toContain('이 화면을 볼 권한이 없습니다.');
  });
});

describe('등록·정정', () => {
  it('미매핑 품목 등록: If-Match "0" + 멱등 키, 단위를 비우면 보내지 않고, 목록 행이 갱신되며 초점이 그 행으로', async () => {
    const u = user();
    const { fake } = await open();
    await u.click(rowButton('P-0002'));
    const d = await dialog();
    expect(within(d).getByText('이 매핑은 이후 다른 요청에도 적용됩니다.')).toBeTruthy();
    expect(within(d).queryByText(/요청 키·상업 스냅샷·금액/)).toBeNull();
    expect(within(d).getByRole('button', { name: '매핑 등록' })).toHaveProperty('disabled', true);
    await u.type(within(d).getByRole('textbox', { name: /대상 Item/ }), ' ERP-I-EA-0002 ');
    await u.click(within(d).getByRole('button', { name: '매핑 등록' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = puts(fake)[0]!;
    expect(sent.path).toBe('/integration/mappings/PRODUCT/p-2');
    expect(sent.headers['if-match']).toBe('"0"');
    expect(sent.headers['idempotency-key']).toBeTruthy();
    expect(sent.body).toEqual({ erpId: 'ERP-I-EA-0002' });
    await waitFor(() => expect(document.querySelector('tr[data-row-id="p-2"]')!.textContent).toContain('ERP-I-EA-0002'));
    await waitFor(() => expect(document.activeElement).toBe(rowButton('P-0002')));
    expect(screen.getByText('매핑을 저장했습니다.')).toBeTruthy();
  });

  it('행(빈 곳)을 눌러도 창이 열리고 Esc로 닫으면 그 행으로 초점', async () => {
    const u = user();
    await open();
    await u.click(document.querySelector('tr[data-row-id="p-1"] td:nth-child(2)')!);
    const d = await dialog();
    expect(within(d).getByRole('textbox', { name: /대상 Item/ })).toHaveProperty('value', 'ERP-I-EA-0001');
    expect(d.textContent).toContain('현재 값 ERP-I-EA-0001 · 동등 단위 EA');
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(rowButton('P-0001'));
  });

  it('고객은 ERP ID만 보낸다(erpUom 칸이 없다)', async () => {
    const u = user();
    const { fake } = await open('/admin/erp-mapping?target=CUSTOMER');
    await u.click(rowButton('AC-0002'));
    const d = await dialog();
    expect(within(d).queryByRole('textbox', { name: /동등 단위/ })).toBeNull();
    await u.type(within(d).getByRole('textbox', { name: /대상 고객 ID/ }), 'ERP-C-0002{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(puts(fake)[0]!.body).toEqual({ erpId: 'ERP-C-0002' });
  });

  it('422 EXTERNAL_ID_ALREADY_LINKED는 ID 칸 아래', async () => {
    const u = user();
    await open();
    await u.click(rowButton('P-0002'));
    const d = await dialog();
    await u.type(within(d).getByRole('textbox', { name: /대상 Item/ }), 'ERP-I-EA-0001{Enter}');
    await waitFor(() => expect(d.querySelector('[data-field-error]')?.textContent).toBe('이 ERP ID는 다른 품목에 이미 연결되어 있습니다.'));
    expect(within(d).getByRole('textbox', { name: /대상 Item/ }).getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['erpId', 'REQUIRED', 'ERP ID를 입력해 주세요.', /대상 Item/],
    ['erpUom', 'INVALID_VALUE', '고객 매핑에는 단위가 없습니다.', /동등 단위/],
  ])('422 %s %s는 해당 칸 아래', async (field, code, message, label) => {
    const u = user();
    const fake = createMappingFake();
    fake.force('PUT', { status: 422, headers: {}, body: JSON.stringify({ type: 'about:blank', title: 'x', status: 422, code: 'VALIDATION_ERROR', traceId: TRACE, errors: [{ field, code, message }] }) });
    await open('/admin/erp-mapping', { fake });
    await u.click(rowButton('P-0002'));
    const d = await dialog();
    await u.type(within(d).getByRole('textbox', { name: /대상 Item/ }), 'ERP-I-EA-0009{Enter}');
    await waitFor(() => expect(d.querySelector('[data-field-error]')?.textContent).toBe(message));
    expect(within(d).getByRole('textbox', { name: label }).getAttribute('aria-invalid')).toBe('true');
  });

  it('412: 입력을 둔 채 최신 내용 불러오기 → 현재 값이 보이고 새 version으로 저장', async () => {
    const u = user();
    const { fake } = await open();
    await u.click(rowButton('P-0001'));
    const d = await dialog();
    const input = within(d).getByRole('textbox', { name: /대상 Item/ });
    await u.clear(input);
    await u.type(input, 'ERP-I-EA-7777');
    fake.touch('p-1', { erpId: 'ERP-I-EA-5555' });
    await u.click(within(d).getByRole('button', { name: '매핑 정정' }));
    await u.click(await within(d).findByRole('button', { name: '최신 내용 불러오기' }));
    await waitFor(() => expect(d.textContent).toContain('현재 값 ERP-I-EA-5555'));
    expect(input).toHaveProperty('value', 'ERP-I-EA-7777');
    await u.click(within(d).getByRole('button', { name: '매핑 정정' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(puts(fake).map((p) => p.headers['if-match'])).toEqual(['"1001"', '"1002"']);
    expect(puts(fake)[0]!.headers['idempotency-key']).not.toBe(puts(fake)[1]!.headers['idempotency-key']);
  });

  // 대상을 찾는 조회가 끝난 뒤에도 목록 재조회를 기다리는 동안이 있다. 그때 version만 먼저 바뀌면 칸·비교 기준은 옛 값인 채 새 version이 된다
  it('412 뒤 불러오기: `현재 값`·version은 목록 재조회까지 끝난 뒤 칸과 함께 바뀐다', async () => {
    const u = user();
    const fake = createMappingFake();
    let gate: Promise<void> | null = null;
    let waiting = 0;
    renderAppAt('/admin/erp-mapping', async (r) => {
      const url = new URL(r.url, 'http://x');
      if (gate && r.method === 'GET' && url.pathname.endsWith('/integration/mappings') && url.searchParams.get('pageSize') !== '200') {
        waiting += 1;
        await gate;
      }
      return fake.handle(r);
    }, OPERATOR);
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    await u.click(rowButton('P-0001'));
    const d = await dialog();
    const uom = within(d).getByRole('textbox', { name: /동등 단위/ });
    await u.clear(uom);
    await u.type(uom, 'BOX');
    fake.touch('p-1', { erpId: 'ERP-I-EA-5555' });
    await u.click(within(d).getByRole('button', { name: '매핑 정정' }));
    const reload = await within(d).findByRole('button', { name: '최신 내용 불러오기' });
    let release = () => {};
    gate = new Promise<void>((done) => (release = done));
    await u.click(reload);
    await waitFor(() => expect(waiting).toBeGreaterThan(0));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(d.textContent, '아직 옛 값').toContain('현재 값 ERP-I-EA-0001');
    expect(within(d).getByRole('textbox', { name: /대상 Item/ })).toHaveProperty('value', 'ERP-I-EA-0001');
    release();
    gate = null;
    await waitFor(() => expect(d.textContent).toContain('현재 값 ERP-I-EA-5555'));
    expect(within(d).getByRole('textbox', { name: /대상 Item/ })).toHaveProperty('value', 'ERP-I-EA-5555');
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'FORBIDDEN'],
  ])('%s는 창 안 배너 + 요청 참조', async (status, code) => {
    const u = user();
    const fake = createMappingFake();
    fake.force('PUT', { status, headers: {}, body: JSON.stringify({ type: 'about:blank', title: code, status, code, traceId: TRACE }) });
    await open('/admin/erp-mapping', { fake });
    await u.click(rowButton('P-0002'));
    const d = await dialog();
    await u.type(within(d).getByRole('textbox', { name: /대상 Item/ }), 'ERP-I-EA-0009{Enter}');
    await waitFor(() => expect(within(d).getByRole('alert').textContent).toContain(TRACE));
  });

  it('이중 제출 방지 + 응답을 못 받은 재시도는 같은 멱등 키', async () => {
    const u = user();
    const fake = createMappingFake();
    fake.force('PUT', { status: 503, headers: {}, body: JSON.stringify({ type: 'about:blank', title: 'x', status: 503, code: 'SERVICE_UNAVAILABLE', traceId: TRACE }) });
    await open('/admin/erp-mapping', { fake });
    await u.click(rowButton('P-0002'));
    const d = await dialog();
    await u.type(within(d).getByRole('textbox', { name: /대상 Item/ }), 'ERP-I-EA-0009');
    await u.dblClick(within(d).getByRole('button', { name: '매핑 등록' }));
    await waitFor(() => expect(within(d).getByRole('alert')).toBeTruthy());
    expect(puts(fake)).toHaveLength(1);
    await u.click(within(d).getByRole('button', { name: '매핑 등록' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(puts(fake)[1]!.headers['idempotency-key']).toBe(puts(fake)[0]!.headers['idempotency-key']);
  });

  it('읽기 전용(integration.read만): 행 버튼이 없고 눌러도 창이 열리지 않는다', async () => {
    const u = user();
    await open('/admin/erp-mapping', { user: READER });
    expect(document.querySelector('[data-slot="read-only"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /매핑 (등록|정정)$/ })).toBeNull();
    await u.click(document.querySelector('tr[data-row-id="p-1"] td:nth-child(2)')!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('가짜 매핑 서버의 version은 계약대로', () => {
  it('매핑 없음 0 → 등록 1 → 값이 바뀐 정정만 +1, 같은 값을 다시 보내면 그대로', () => {
    const fake = createMappingFake();
    const item = fake.items.find((m) => m.targetType === 'PRODUCT' && m.mappingStatus === 'UNMAPPED')!;
    const put = (erpId: string, erpUom: string) => {
      const res = fake.handle({ method: 'PUT', url: `/api/v1/integration/mappings/PRODUCT/${item.id}`, headers: { 'if-match': `"${item.version}"` }, body: JSON.stringify({ erpId, erpUom }) });
      expect(res.status).toBe(200);
      return (JSON.parse(res.body) as { version: number }).version;
    };
    expect(item.version).toBe(0);
    expect(put('ERP-I-9', 'EA')).toBe(1);
    expect(put('ERP-I-9', 'EA')).toBe(1);
    expect(put('ERP-I-9', 'BOX')).toBe(2);
    expect(put('ERP-I-10', 'BOX')).toBe(3);
  });
});
