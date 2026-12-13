// security-d3: d2와 같되 이미 제안 단계·SENT면 건너뛰고 수락 시각을 발송 이후(현재-1초)로. d2 수락 422 ACCEPTED_AT_OUT_OF_RANGE(발송 전 시각을 준 도구 오류).
// security.mjs 재실행분: (1) 연동 재시도 권한을 Idempotency-Key를 붙여 다시(첫 실행은 키 누락 400 — 검사 순서상 권한보다 앞, 도구 오류)
// (2) 증빙 가림: 첫 실행에서 기회가 '자격 확인'(견적 발송 불가 단계)이라 발송·수락이 409로 끝나 증빙이 기록되지 않았다 → 제안 단계로 옮겨 다시.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { client, secrets, check, summary, rnd } from './lib.mjs';

const s = secrets();
const sum = JSON.parse(readFileSync(process.env.QA2_STATE.replace('.json', '-summary.json'), 'utf8'));
const login = async (label, email, pw) => { const c = client(label); const r = await c.login(email, pw); if (r.status !== 200) throw new Error(`${label} login ${r.status}`); return c; };
const rep1 = await login('rep1', 'sales-rep@example.invalid', s.DEV_PW);
const rep2 = await login('rep2', 'qa2-rep2@example.invalid', s.DEV_PW);
const mgr = await login('mgr', 'sales-manager@example.invalid', s.DEV_PW);
const op = await login('op', 'integration-operator@example.invalid', s.DEV_PW);
const adminA = await login('adminA', 'qa2-admin-a@example.invalid', s.ADMIN_PW);
const roles = { rep1, mgr, op, adminA };
const n = rnd();

const ghost = randomUUID();
const retry = {};
for (const [name, c] of Object.entries(roles)) retry[name] = (await c.post(`/integration/requests/${ghost}/actions/retry`, { reason: 'qa2' }, { ifMatch: '"1"', idem: randomUUID() })).status;
check('A-retry', '연동 재시도(Idempotency-Key 포함): 연동 운영자만 권한 통과(없는 요청 404), 나머지 403', retry.op === 404 && ['rep1', 'mgr', 'adminA'].every((k) => retry[k] === 403), retry);
const mp = {};
for (const [name, c] of Object.entries(roles)) mp[name] = (await c.put(`/integration/requests/${ghost}/mappings`, { customer: { erpCustomerId: 'X' } }, { ifMatch: '"1"', idem: randomUUID() })).status;
check('A-mapping', '연동 매핑 정정: 연동 운영자만 권한 통과(404), 나머지 403', mp.op === 404 && ['rep1', 'mgr', 'adminA'].every((k) => mp[k] === 403), mp);

const EVID = `QA2-EVID-SECRET-${n}`;
const me = await rep1.get('/auth/me');
const proposal = (me.body.stages ?? me.body.pipelineStages ?? []).find((x) => x.stageKey === 'PROPOSAL');
const stages = await rep1.get('/pipeline-stages');
const pid = proposal?.id ?? (stages.body.items ?? stages.body).find((x) => x.stageKey === 'PROPOSAL')?.id;
let o = await rep1.get(`/opportunities/${sum.O}`);
const cs = o.body.stage?.stageKey === 'PROPOSAL' ? { status: 200, body: {} } : await rep1.post(`/opportunities/${sum.O}/actions/change-stage`, { stageId: pid }, { ifMatch: o.etag, idem: randomUUID() });
let r = await rep1.get(`/quotations/${sum.Q}/revisions/1`);
const before = r.body.status;
const se = before === 'SENT' ? { status: 200, body: {} } : await rep1.post(`/quotations/${sum.Q}/revisions/1/actions/send`, { channel: 'EMAIL' }, { ifMatch: r.etag, idem: randomUUID() });
r = await rep1.get(`/quotations/${sum.Q}/revisions/1`);
const ac = await rep1.post(`/quotations/${sum.Q}/revisions/1/actions/accept`, { contactId: sum.C, channel: 'PURCHASE_ORDER', customerAcceptedAt: new Date(Date.now() - 1000).toISOString(), evidenceRef: EVID }, { ifMatch: r.etag, idem: randomUUID() });
check('D-setup', `기회 제안 단계 이동 → 발송(개정 상태 ${before}) → 수락(증빙 참조) 성공`, [cs, se, ac].every((x) => x.status < 300), [cs, se, ac].map((x) => `${x.status}${x.body?.code ? ' ' + x.body.code : ''}`));
const ownerView = await rep1.get(`/quotations/${sum.Q}/revisions/1`);
const mgrView = await mgr.get(`/quotations/${sum.Q}/revisions/1`);
check('D-evidence-owner', '증빙 참조: 소유자·영업 관리자(quotation.evidence.read) 조회에는 보임', JSON.stringify(ownerView.body).includes(EVID) && JSON.stringify(mgrView.body).includes(EVID), [JSON.stringify(ownerView.body).includes(EVID), JSON.stringify(mgrView.body).includes(EVID)]);
const r2q = await rep2.get(`/quotations/${sum.Q}/revisions/1`);
check('D-evidence-rep2', '다른 영업 담당자: 증빙 포함 개정 404', r2q.status === 404, r2q.status);
const ids = [sum.Q, ownerView.body.id, sum.O, sum.C, sum.X].filter(Boolean);
const auds = [];
for (const id of ids) auds.push(await adminA.get(`/audit-logs?entityId=${id}&limit=200`));
const all = await adminA.get('/audit-logs?limit=200');
const blob = JSON.stringify([auds.map((a) => a.body), all.body]);
const accepted = blob.includes('quotation.accept');
check('D-audit-accept-present', '감사에 quotation.accept 기록이 있다(가림 확인 대상 존재)', accepted, { counts: auds.map((a) => a.body.items?.length) });
check('D-audit-evidence', '감사 조회 응답 전체에 증빙 참조 원문 없음(중첩 포함)', !blob.includes(EVID), { found: blob.includes(EVID) });
const accItems = (all.body.items ?? []).filter((i) => i.action === 'quotation.accept' && JSON.stringify(i).includes(ownerView.body.id ?? '§'));
check('D-audit-evidence-masked', '수락 감사 항목의 증빙 필드는 *** 로 표시', accItems.length > 0 && JSON.stringify(accItems).includes('***'), accItems.slice(0, 1));
// 연동 운영자: 이 수락으로 생긴 요청 상세에 증빙 없음
const il = await op.get('/integration/requests?limit=100');
const item = (il.body.items ?? []).find((i) => JSON.stringify(i).includes(sum.Q) || JSON.stringify(i).includes(ownerView.body.id));
const det = item ? await op.get(`/integration/requests/${item.id}`) : null;
check('D-int-evidence', '연동 운영자: 이 수락의 연동 요청 목록·상세에 증빙 참조 원문 없음', !!det && det.status === 200 && !JSON.stringify([il.body, det.body]).includes(EVID), { found: !!item, status: det?.status });
// 운영 관리자·연동 운영자는 견적(증빙) 조회 403
const ad = await adminA.get(`/quotations/${sum.Q}/revisions/1`);
const opq = await op.get(`/quotations/${sum.Q}/revisions/1`);
check('D-evidence-others', '운영 관리자·연동 운영자 견적 개정(증빙) 조회 403', ad.status === 403 && opq.status === 403, [ad.status, opq.status]);
summary();
