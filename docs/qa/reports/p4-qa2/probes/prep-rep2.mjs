// QA2 재확인 보조: 빈 DB에서 두 번째 영업 담당자를 "첫 로그인 비밀번호 변경까지 끝낸" 상태로 만든다.
// live-dashboard-flow를 CRM_LIVE_REP2_EMAIL 지정 경로로 돌려 QA2-02(데이터 전제 제거) 부분만 따로 확인하기 위한 준비다.
// 허용 출처를 vite 출처로 제한한 스택에 붙으므로 Origin을 QA2_ORIGIN으로 보낸다(lib.mjs의 login은 Origin=API 고정이라 쓰지 않는다).
// 사용: QA2_SECRETS=… QA2_ORIGIN=http://localhost:17727 node prep-rep2.mjs <email>
import { secrets, check, summary, API } from './lib.mjs';

const s = secrets();
const email = process.argv[2];
const ORIGIN = process.env.QA2_ORIGIN;
const temp = `Qa2Temp-${Date.now().toString(36)}-x`;

function client() {
  let cookie = '';
  let csrf = null;
  const req = async (method, path, body) => {
    const headers = { Origin: ORIGIN, Accept: 'application/json' };
    if (cookie) headers.Cookie = cookie;
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${API}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const sc of res.headers.getSetCookie?.() ?? []) cookie = sc.split(';')[0];
    const t = await res.text();
    let j = null;
    try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (path === '/auth/login' && res.status === 200) csrf = j.csrfToken;
    return { status: res.status, body: j };
  };
  return { req };
}

const admin = client();
const la = await admin.req('POST', '/auth/login', { email: 'qa2-admin-a@example.invalid', password: s.ADMIN_PW });
check('P-admin-login', '운영 관리자 로그인 200', la.status === 200, la.status);
const cr = await admin.req('POST', '/admin/users', { email, displayName: 'QA2 재확인 담당자2', password: temp, roles: ['SALES_REP'] });
check('P-create', '관리자 생성 201·mustChangePassword=true', cr.status === 201 && cr.body?.mustChangePassword === true, [cr.status, cr.body?.mustChangePassword, cr.body?.code]);

const rep2 = client();
const lr = await rep2.req('POST', '/auth/login', { email, password: temp });
check('P-rep2-login', '담당자2 첫 로그인 200·mustChangePassword=true', lr.status === 200 && lr.body?.mustChangePassword === true, [lr.status, lr.body?.mustChangePassword]);
const blocked = await rep2.req('POST', '/accounts', { name: 'QA2 차단 확인' });
check('P-rep2-blocked', '변경 전 POST /accounts 403 PASSWORD_CHANGE_REQUIRED (live-dashboard-flow 기본 경로가 받은 응답과 같은지)', blocked.status === 403 && blocked.body?.code === 'PASSWORD_CHANGE_REQUIRED', [blocked.status, blocked.body?.code]);
const ch = await rep2.req('POST', '/auth/password', { currentPassword: temp, newPassword: s.DEV_PW });
check('P-rep2-change', '비밀번호 변경 2xx', ch.status >= 200 && ch.status < 300, [ch.status, ch.body?.code]);
const rep2b = client();
const lr2 = await rep2b.req('POST', '/auth/login', { email, password: s.DEV_PW });
check('P-rep2-relogin', '새 비밀번호 로그인 200·mustChangePassword=false', lr2.status === 200 && lr2.body?.mustChangePassword === false, [lr2.status, lr2.body?.mustChangePassword]);
summary();
