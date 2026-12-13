// F4-both 보강: 스키마 검증(길이)을 통과하는 입력에서 업무 오류 두 개(현재 불일치 + 새=현재)가 한 번에 오는지
import { readFileSync } from 'node:fs';
import { client, secrets, check, summary } from './lib.mjs';
const s = secrets();
const st = JSON.parse(readFileSync(process.env.QA2_STATE, 'utf8'));
const v = client('mc-val-extra');
await v.login(st.U.val.email, s.DEV_PW);
const r = await v.post('/auth/password', { currentPassword: 'wrong-but-long-enough', newPassword: s.DEV_PW });
const f = (r.body?.errors ?? []).map((e) => `${e.field}:${e.code}`);
check('F4-both-business', '현재 틀림 + 새=현재(둘 다 12자 이상) → 422에 currentPassword·newPassword INVALID_VALUE 둘 다', r.status === 422 && f.includes('currentPassword:INVALID_VALUE') && f.includes('newPassword:INVALID_VALUE'), [r.status, f]);
summary();
