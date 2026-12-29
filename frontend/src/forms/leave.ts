/**
 * 라우터 이동이 아닌 이탈(로그아웃)의 확인. 라우터 막기는 세션이 끝나면서 화면이 함께 내려가 확인 창을 띄울 수 없으므로,
 * 세션을 끝내기 **전에** 셸이 여기에 묻고, `LeaveGuard`가 같은 확인 창을 띄운다.
 */
/** 프로그램이 스스로 다시 열 때(다른 탭의 사용자 전환, P7 §1)는 입력을 버린다 — 브라우저의 이탈 확인을 띄우지 않는다 */
let silent = false;
export function allowUnload(value = true): void {
  silent = value;
}
export const unloadAllowed = () => silent;

type Ask = (proceed: () => void) => void;

const asks: Ask[] = [];

/** 묻는 화면이 있으면 그 화면이 확인한 뒤 `proceed`를 부른다. 없으면 바로 부른다 */
export function askBeforeLeaving(proceed: () => void): void {
  const ask = asks.at(-1);
  if (ask) ask(proceed);
  else proceed();
}

export function registerLeaveAsk(ask: Ask): () => void {
  asks.push(ask);
  return () => {
    asks.splice(asks.indexOf(ask), 1);
  };
}
