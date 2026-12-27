/**
 * 라우터 이동이 아닌 이탈(로그아웃)의 확인. 라우터 막기는 세션이 끝나면서 화면이 함께 내려가 확인 창을 띄울 수 없으므로,
 * 세션을 끝내기 **전에** 셸이 여기에 묻고, `logout`을 켠 `LeaveGuard`가 같은 확인 창을 띄운다.
 */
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
