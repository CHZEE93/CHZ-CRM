// 검수용 .env(커밋 안 됨)를 이 worktree 루트에 만든다. 값은 난수이며 출력하지 않는다.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { ENVFILE as f, I } from './inst.mjs';

if (existsSync(f)) {
  console.log('이미 있음');
  process.exit(0);
}
const s = () => randomBytes(24).toString('hex');
writeFileSync(f, [
  'POSTGRES_DB=chz_crm', 'POSTGRES_USER=crm_bootstrap',
  ...['POSTGRES_PASSWORD', 'CRM_LOGIN_THROTTLE_KEY', 'CRM_DB_OWNER_PASSWORD', 'CRM_DB_APP_PASSWORD', 'CRM_DB_WORKER_PASSWORD', 'CRM_SEED_DEV_PASSWORD', 'CRM_SEED_ADMIN_PASSWORD', 'QA_USER_PASSWORD', 'QA_FIRST_PASSWORD'].map((k) => `${k}=${s()}`),
  `CRM_DB_HOST_PORT=${process.env.QA_DB_PORT ?? I.db}`, `CRM_API_HOST_PORT=${process.env.QA_API_PORT ?? I.api}`,
  `CRM_AUTH_ALLOWED_ORIGINS='["http://localhost:${I.web}"]'`, 'CRM_ERP_ADAPTER=mock', 'CRM_ERP_MOCK_SCENARIO=ACCEPT', '',
].join('\n'));
console.log('만듦');
