/**
 * 화면을 건너 전달하는 성공 토스트 한 줄. 비밀번호 변경 화면(셸 밖)에서 성공하면 문장을 맡기고, 도착한 셸(AppShell)이 한 번 꺼내 토스트로 띄운다.
 * 라우터 state를 쓰지 않는다(목록 맥락 등 다른 화면 state와 섞이지 않게). 문장만 담는다 — 비밀번호 등은 넣지 않는다.
 */
let pending: string | null = null;

export function queueFlashToast(message: string): void {
  pending = message;
}

/** 한 번만 돌려준다(StrictMode 이중 실행 안전) */
export function takeFlashToast(): string | null {
  const m = pending;
  pending = null;
  return m;
}
