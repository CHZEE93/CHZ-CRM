// @vitest-environment jsdom
/** 미저장 표시의 규칙(forms/unsaved, QA2-P7-10): 저장 결과는 그 저장이 보낸 입력 묶음에만 적용한다 — 묶음 A·B의 순서를 바꿔 본다 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { notifyWrite } from '../src/api/session';
import { MemoryRouter } from 'react-router';
import { beginDiscard, forgetInputLost, holdUnsaved, noteInputLost, noteViewNarrowed, useDroppedNotice, useInputLost } from '../src/forms/unsaved';

const A = {};
const B = {};
let release: (() => void)[] = [];
const hold = (bundle: object) => {
  const r = holdUnsaved(bundle);
  release.push(r);
  return r;
};
const send = (bundle: object) => notifyWrite('/x', bundle);
/** 권한이 줄어 화면이 내려간다 */
const drop = () => {
  const end = beginDiscard();
  release.forEach((r) => r());
  release = [];
  end();
};
const notice = () => renderHook(() => useDroppedNotice()).result;

afterEach(() => {
  release.forEach((r) => r());
  release = [];
  forgetInputLost();
  cleanup();
});

describe.each([
  ['A를 저장', A, B],
  ['B를 저장', B, A],
])('%s', (_name, savedOne, other) => {
  it('성공해도 다른 묶음의 미저장은 남는다', () => {
    hold(A);
    hold(B);
    act(() => send(savedOne)(true));
    const n = notice();
    act(drop);
    expect(n.current).toBe(true);
  });

  it('답을 기다리는 중에 내려가도 다른 묶음 때문에 곧바로 알린다', () => {
    hold(A);
    hold(B);
    let end!: (ok: boolean) => void;
    act(() => void (end = send(savedOne)));
    const n = notice();
    act(drop);
    expect(n.current).toBe(true);
    act(() => end(true));
    expect(n.current).toBe(true);
  });

  it('둘 다 저장되면 알리지 않는다', () => {
    hold(A);
    hold(B);
    act(() => send(savedOne)(true));
    act(() => send(other)(true));
    const n = notice();
    act(drop);
    expect(n.current).toBe(false);
  });

  it.each([true, false])('적은 것이 그 묶음뿐이면 답(%s)을 보고 정한다', (ok) => {
    hold(savedOne);
    let end!: (ok: boolean) => void;
    act(() => void (end = send(savedOne)));
    const n = notice();
    act(drop);
    expect(n.current).toBe(false);
    act(() => end(ok));
    expect(n.current).toBe(!ok);
  });
});

it('첫 저장이 성공한 뒤 다시 붙든 입력은 저장되지 않은 것이다', () => {
  const first = hold(A);
  act(() => send(A)(true));
  first();
  release = [];
  hold(A);
  const n = notice();
  act(drop);
  expect(n.current).toBe(true);
});

it('묶음 없는 저장(머리의 버튼 등)은 어느 입력도 저장한 것으로 치지 않는다', () => {
  hold(A);
  act(() => notifyWrite('/x')(true));
  const n = notice();
  act(() => noteViewNarrowed());
  expect(n.current).toBe(true);
});

it('한 창을 사용자가 닫아도 다른 묶음의 표시는 남는다', () => {
  hold(A);
  hold(B);
  const n = notice();
  act(drop);
  act(() => forgetInputLost(B));
  expect(n.current).toBe(true);
  act(() => forgetInputLost(A));
  expect(n.current).toBe(false);
});

// 독립 리뷰(2449c65) A3·A5·C5
const lost = () => renderHook(() => useInputLost(), { wrapper: MemoryRouter }).result;

it('A3 — 저장에 성공하면 그 묶음에서 앞서 놓인 표시도 지워져, 나중에 줄이 뜨지 않는다', () => {
  const first = hold(A);
  act(() => noteInputLost()); // 저장 403(창은 남는다)
  first(); // 값을 되돌렸다
  release = [];
  hold(A); // 다시 적었다
  act(() => send(A)(true));
  expect(lost().current).toBe(false);
});

it('A5 — 답을 기다리는 동안 다른 입력을 시작해도, 그 저장이 실패하면 알린다', () => {
  hold(A);
  let end!: (ok: boolean) => void;
  act(() => void (end = send(A)));
  const n = notice();
  act(drop);
  act(() => void hold(B));
  act(() => end(false));
  expect(n.current).toBe(true);
});

it('C5 — 403으로 잡힌 뒤 요약 보기로 줄면 줄은 그 화면의 하나뿐이고 나중의 없음 화면에 다시 뜨지 않는다', () => {
  hold(A);
  act(() => noteInputLost());
  act(() => noteViewNarrowed());
  expect(lost().current).toBe(false);
});
