// @vitest-environment jsdom
/** 단계 이동 확인 창을 연 채 뒤로 가면: 요청은 창을 연 Lead로 가고, 안내도 그 Lead의 이름을 말한다(리뷰 L1) */
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createFakeLeadServer } from '../src/dev/lead/fakeLeadServer';
import { openSurface } from './helpers/lostInput';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('Lead 단계 이동 창 — 화면이 다른 Lead로 바뀌어도 안내는 옮긴 Lead의 이름', async () => {
  const server = createFakeLeadServer({ role: 'manager' }).fetch;
  const posts: string[] = [];
  const spy = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(new URL(String(input), 'http://x').pathname);
    return server(input, init);
  }) as typeof fetch;
  const { router, user } = await openSurface({ name: 'Lead 단계 이동', path: '/leads/l-0233', open: [], server: () => spy, read: 'lead.read', target: /leads/ });
  const heading = () => document.querySelector('#rec-name')?.textContent;
  await waitFor(() => expect(heading()).toBe('한울테크'));
  await act(() => router.navigate('/leads/l-0237'));
  await waitFor(() => expect(heading()).toBe('관리자소유 산업'));
  await user.click(document.querySelector<HTMLElement>('[data-slot="stage-bar"] [data-stage-id="QUALIFIED"]')!);
  await waitFor(() => expect(document.querySelector('[data-action="move-confirm"]')).toBeTruthy());
  await act(() => router.navigate(-1));
  await waitFor(() => expect(heading()).toBe('한울테크'));
  fireEvent.click(document.querySelector('[data-action="move-confirm"]')!);
  await waitFor(() => expect(posts).toEqual(['/api/v1/leads/l-0237/actions/qualify']));
  await waitFor(() => expect(document.body.textContent).toContain("관리자소유 산업 Lead를 '적격' 단계로 옮겼습니다."));
  expect(document.body.textContent).not.toContain("한울테크 Lead를 '적격' 단계로 옮겼습니다.");
});
