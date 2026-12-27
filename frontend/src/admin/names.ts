/**
 * 이름·표시명 입력 검사 (P6). 서버는 앞뒤 공백을 자른 뒤 1~`max`자(글자 수)로 검사한다 — 화면도 자른 값으로 본다.
 * 빈 값은 필수 안내가 맡는다.
 */
export const trimmedTooLong = (max: number) => (v: unknown) => ([...String(v ?? '').trim()].length > max ? `${max}자까지 입력할 수 있습니다.` : null);
