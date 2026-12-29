// @vitest-environment jsdom
/** 역행 사유 창의 412: 창과 적은 사유가 남고, 최신 내용을 불러온 뒤에만 새 version으로 보낸다(상세·Kanban) */
import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createFakeOpportunityServer } from '../src/dev/opportunity/fakeOpportunityServer';
import { describeReloadUntouched, type ReloadSurface } from './helpers/reloadUntouched';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reason: Omit<ReloadSurface, 'name' | 'path' | 'open'> = {
  server: () => createFakeOpportunityServer().fetch,
  read: 'opportunity.read',
  target: /opportunities/,
  mine: [['textarea', '적던 사유']],
  others: (o) => void (o.id === 'op-0412' && 'name' in o && (o.name = '남의 이름')),
  check: (b) => expect(b).toEqual({ stageId: 's-qual', reason: '적던 사유' }),
  pressAgain: true,
  kept: ['textarea', '적던 사유'],
};

describeReloadUntouched([
  { ...reason, name: '상세의 역행 사유', path: '/opportunities/op-0412', open: ['[data-slot="stage-bar"] [data-stage-id="s-qual"]'] },
  { ...reason, name: 'Kanban의 역행 사유', path: '/opportunities?view=kanban', open: ['[data-focus-key="card-menu-op-0412"]', "'자격 확인'"], wide: true },
]);
