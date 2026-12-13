// 실행 스크립트가 같은 비밀번호를 쓰는 관리자 계정을 요구해서, 관리자 API로 A에 ADMIN 1명 추가.
import { client, secrets } from './lib.mjs';
const s = secrets();
const a = client('adminA');
await a.login('qa2-admin-a@example.invalid', s.ADMIN_PW);
const r = await a.post('/admin/users', { email: 'qa2-admin2@example.invalid', displayName: 'QA2 관리자2', password: s.DEV_PW, roles: ['ADMIN'] });
console.log(r.status, r.body?.id ?? r.body?.code);
