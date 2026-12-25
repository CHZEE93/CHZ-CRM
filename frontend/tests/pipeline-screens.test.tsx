// @vitest-environment jsdom
/**
 * P6 FE-B1 영업 화면의 단계 처리 — 비활성 단계(선택지 제외·이력·재개의 `(비활성)`), 다른 관리자가 끈 단계로의 거부 뒤 다시 읽기, 모르는 stageKey.
 * 응답은 영업기회 가짜 응답 계층(계약 기준) — **실서버 대조는 live 단계**.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeOpportunityServer, STAGES } from '../src/dev/opportunity/fakeOpportunityServer';
import { stageName } from '../src/opportunity/api';
import { gets, posts, renderOpportunity, setupDom } from './helpers/opportunityEnv';

beforeEach(setupDom);
afterEach(() => cleanup());

const toast = () => document.querySelector('.p-toast')?.textContent ?? '';
const col = (id: string) => document.querySelector<HTMLElement>(`.c-kcol[data-stage-id="${id}"]`);
const stageFilter = () =>
  waitFor(() => {
    const b = screen.getByRole<HTMLButtonElement>('button', { name: /^단계/ });
    expect(b.disabled).toBe(false);
    return b;
  });
const boardLoaded = async () => {
  await waitFor(() => expect(document.querySelector('[data-card-link]')).toBeTruthy());
  await waitFor(() => expect(document.querySelector('[data-state-region="kanban-column"][data-state="loading"]')).toBeNull());
};

describe('stageName', () => {
  it('비활성 단계만 뒤에 (비활성)', () => {
    expect(stageName({ label: '제안', isActive: true })).toBe('제안');
    expect(stageName({ label: '제안', isActive: false })).toBe('제안 (비활성)');
  });
});

describe('선택지에서 빠지고 이력에는 남는다', () => {
  it('단계 필터·Kanban 열·카드 메뉴에는 비활성 단계가 없다', async () => {
    const server = createFakeOpportunityServer({ role: 'rep' });
    server.opportunities.filter((o) => o.stageId === 's-nego').forEach((o) => (o.stageId = 's-prop'));
    server.setStageActive('s-nego', false);
    const user = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities?view=kanban', { server });
    await boardLoaded();
    expect(col('s-nego')).toBeNull();
    await user.click(screen.getByRole('button', { name: '라인 증설 이동 메뉴' }));
    const menu = screen.getByRole('menu');
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: /'자격 확인'/ })).toBeTruthy());
    expect(within(menu).queryByRole('menuitem', { name: /'협상'/ })).toBeNull();
    cleanup();
    renderOpportunity('/opportunities', { server });
    await user.click(await stageFilter());
    expect(screen.queryByRole('menuitemradio', { name: /협상/ })).toBeNull();
    expect(screen.getByRole('menuitemradio', { name: '제안' })).toBeTruthy();
  });

  it('URL에 걸린 비활성 단계 필터는 (비활성)으로 보인다', async () => {
    const server = createFakeOpportunityServer({ role: 'rep' });
    server.setStageActive('s-nego', false);
    const user = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities?stage=s-nego', { server });
    await user.click(await stageFilter());
    expect(screen.getByRole('menuitemradio', { name: '협상 (비활성)' })).toBeTruthy();
  });

  it('단계 이력에는 비활성 표시와 함께 남는다', async () => {
    const server = createFakeOpportunityServer({ role: 'rep' });
    server.setStageActive('s-qual', false);
    renderOpportunity('/opportunities/op-0412?tab=history', { server });
    await waitFor(() => expect(document.querySelector('[data-state-region="opportunity-stage-history"] tbody')?.textContent).toContain('자격 확인 (비활성) → 제안'));
  });

  it('재개: 직전 단계가 비활성이면 이름에 (비활성)을 붙여 알리고 사용 중인 단계만 고른다', async () => {
    const server = createFakeOpportunityServer({ role: 'manager' });
    server.setStageActive('s-prop', false);
    const user = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities/op-0421', { server, role: 'manager' });
    await user.click(await screen.findByRole('button', { name: '재개' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText("직전 진행 단계 '제안 (비활성)'을(를) 쓸 수 없어 돌아갈 단계를 고릅니다.")).toBeTruthy();
    const options = [...within(dialog).getByRole<HTMLSelectElement>('combobox').options].map((o) => o.textContent);
    expect(options).toContain('협상');
    expect(options).not.toContain('제안');
  });
});

describe('다른 관리자가 끈 단계(화면은 아직 모른다)', () => {
  it('Kanban 이동이 거부되면 단계 목록을 다시 읽어 열이 사라지고 알린다', async () => {
    const server = createFakeOpportunityServer({ role: 'rep' });
    const user = userEvent.setup({ delay: null });
    server.opportunities.filter((o) => o.stageId === 's-nego').forEach((o) => (o.stageId = 's-prop'));
    renderOpportunity('/opportunities?view=kanban', { server });
    await boardLoaded();
    server.setStageActive('s-nego', false);
    await user.click(screen.getByRole('button', { name: '라인 증설 이동 메뉴' }));
    const item = await screen.findByRole('menuitem', { name: /'협상'/ });
    await waitFor(() => expect((item as HTMLButtonElement).disabled).toBe(false));
    const before = gets(server, /pipeline-stages/).length;
    await user.click(item);
    await waitFor(() => expect(toast()).toContain('선택한 단계를 사용할 수 없게 바뀌었습니다.'));
    await waitFor(() => expect(col('s-nego')).toBeNull());
    expect(gets(server, /pipeline-stages/).length).toBeGreaterThan(before);
    expect(posts(server, /change-stage/)).toHaveLength(1);
  });

  it('상세 단계 막대의 이동이 거부되면 창을 닫고 막대를 새 목록으로', async () => {
    const server = createFakeOpportunityServer({ role: 'rep' });
    const user = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities/op-0412', { server });
    await waitFor(() => expect(document.querySelector('[data-stage-id="s-nego"]')).toBeTruthy());
    server.setStageActive('s-nego', false);
    await user.click(document.querySelector<HTMLElement>('[data-slot="stage-bar"] [data-stage-id="s-nego"]')!);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '이동' }));
    await waitFor(() => expect(toast()).toContain('선택한 단계를 사용할 수 없게 바뀌었습니다.'));
    await waitFor(() => expect(document.querySelector('[data-stage-id="s-nego"]')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('재개가 거부되면 선택지를 다시 읽고 고른 값을 비운다', async () => {
    const server = createFakeOpportunityServer({ role: 'manager' });
    server.setStageActive('s-prop', false);
    const user = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities/op-0421', { server, role: 'manager' });
    await user.click(await screen.findByRole('button', { name: '재개' }));
    const dialog = await screen.findByRole('dialog');
    const select = await within(dialog).findByRole<HTMLSelectElement>('combobox');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '고객 재검토' } });
    await waitFor(() => expect([...select.options].some((o) => o.value === 's-nego')).toBe(true));
    await user.selectOptions(select, 's-nego');
    server.setStageActive('s-nego', false);
    await user.click(within(dialog).getByRole('button', { name: '재개' }));
    await waitFor(() => expect([...select.options].some((o) => o.value === 's-nego')).toBe(false));
    expect(select.value).toBe('');
  });
  it('재개: 직전 단계가 그사이 꺼지면 422 targetStageId REQUIRED 뒤 단계를 고르는 칸이 열리고 알린 다음 다시 보낸다', async () => {
    const server = createFakeOpportunityServer({ role: 'manager' });
    const user = userEvent.setup({ delay: null });
    renderOpportunity('/opportunities/op-0421', { server, role: 'manager' });
    await user.click(await screen.findByRole('button', { name: '재개' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('[data-slot="reopen-target"]')).toBeTruthy());
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', { name: '재개' });
    await waitFor(() => expect(submit.getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '고객 재검토' } });
    server.setStageActive('s-prop', false);
    await user.click(submit);
    const select = await within(dialog).findByRole<HTMLSelectElement>('combobox');
    expect(dialog.querySelector('[data-slot="stage-changed"]')!.textContent).toContain('선택한 단계를 사용할 수 없게 바뀌었습니다.');
    expect(dialog.querySelector('[data-slot="reopen-target"]')).toBeNull();
    expect([...select.options].map((o) => o.value)).not.toContain('s-prop');
    await user.selectOptions(select, 's-nego');
    await user.click(within(dialog).getByRole('button', { name: '재개' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(server, /reopen/)).toHaveLength(2);
  });
});

describe('모르는 stageKey(서버가 만든 새 단계)', () => {
  it('Kanban 열이 표시명으로 나오고 카드를 옮길 수 있다', async () => {
    const extra = { id: 's-new', pipelineId: 'pl-1', stageKey: 'CUSTOM_7', label: '현장 실사', category: 'OPEN' as const, sortOrder: 40, isActive: true, allowsQuoteSend: false };
    STAGES.push(extra);
    try {
      const server = createFakeOpportunityServer({ role: 'rep' });
      renderOpportunity('/opportunities?view=kanban', { server });
      await boardLoaded();
      expect(col('s-new')!.querySelector('.c-kl1')!.textContent).toContain('현장 실사');
    } finally {
      STAGES.splice(STAGES.indexOf(extra), 1);
    }
  });
});
