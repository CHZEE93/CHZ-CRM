import { useEffect } from 'react';
import { INPUT_LOST_TEXT, registerInputLostLine } from './unsaved';

/** 없음·권한 없음 안내에 더하는 한 줄(screen-spec §10) */
export function InputLostLine() {
  useEffect(registerInputLostLine, []);
  return <span data-slot="input-lost">{INPUT_LOST_TEXT}</span>;
}
