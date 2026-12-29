// P7-QA-15의 12단계: 412 뒤 '최신 내용 불러오기'를 쓰고 값이 미리 채워진 폼 22가지에 PM 기준 네 가지(2026-12-28, QA2-P7-13). 31092e0의 화면 코드를 읽고 썼다. 실행 기록은 보고서 S-7·S-8
//  [1] 불러온 뒤 고치지 않은 칸은 화면에도 최신 값  [2] 고친 칸은 입력 유지  [3] 불러온 뒤 적은 값은 옛 값과 같아도 최신 값과 다르면 저장  [4] 보이는 값과 저장된 값이 다르면 FAIL
//  경우: 그대로(불러와 바로 저장: 1·2·4), 다시 적음(불러온 뒤 B가 바꾼 칸에 연 때의 값을 적고 저장: 1·2·3·4)
//  칸이 하나뿐인 폼은 A가 그 칸을 고쳐야 412가 나와 [1]을 바로 볼 수 없다. '되돌린 뒤'(412 뒤, 불러오기 전에 연 때의 값으로 되돌림)로 대신 보고,
//  되돌려 둔 칸은 고치지 않은 칸이다(PM 결정 2026-12-28). 최신 값이 보이면 PASS, 옛 값이 보여도 저장하면 보이는 그 값이 저장되면 관찰, 보이는 값과 저장 값이 다르면 FAIL([4]). Task 기한은 고치지 않고도 저장을 누를 수 있어 '고치지 않음'으로 바로 본다
//  견적 품목은 불러오기가 A의 변경을 버린다고 먼저 묻는다(변경을 버리고 불러오기). 그래서 [2] 대신 표 전체가 최신 값인지 보고, A의 수량을 다시 적은 뒤 저장한다
//  목록(사용자 역할, 고객사 주소. PM 기준 2026-12-28): (1) A가 고치지 않은 목록은 B의 것이 남음 (2) 둘 다 고쳤으면 A의 선택이 보이고 그대로 저장되면 됨(B 항목이 빠지는 것은 잔여 위험으로 적음) (3) 보이는 목록과 저장된 목록이 다르면 FAIL
//  12-늦은 불러오기: 불러오기 응답을 3초 늦추고 곧바로 저장(단추, Enter). 12-역할 더함: A의 역할 목록이 처음 그대로일 때 B가 더한 역할이 남는가(PM 추가 2026-12-29)
// 환경: QA_FORMS=이름,이름(비우면 전부) QA_PAR=함께 여는 폼 수(기본 3). 같은 폼의 경우끼리는 차례로 돈다(기업 설정과 단계는 버전이 하나다)
import { D, CLOSE, FAR, act, actionRequired, env, go, grantsOf, line, lit, mkLead, mkNote, mkOpp, mkQuote, mkTask, refocus, rev, role, roleByCode, scenario, setGrants, setRoles, sleep, sql, today } from './lib.mjs';
import { S, TEXT, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'r'].filter(Boolean).join('-');
const J = (x) => JSON.stringify(x);
const num = (s) => (s === '' || s == null ? '' : String(Number(String(s).replaceAll(',', ''))));

await scenario('P7-QA-15', '12: 412 뒤 불러온 화면의 값과 저장되는 값', ['N'], async (r) => {
  const T = await r.api('Q15-T1');
  const [A1, B, O, R1] = await Promise.all(['A-ADM1', 'A-MGR', 'A-OPS', 'A-REP1'].map((w) => r.api(w)));
  const u = D['u:Q15-T1'], acc = D['acc:15'], tag = Date.now().toString(36), rows = [], lists = [];
  let seq = 0;
  const uid = () => `${tag}${(++seq).toString(36)}`;
  const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id;
  // 활동 탭은 고객사 상세를 다 볼 수 있는 사람(소유자)에게만 있다. acc:15는 Q15-T1 소유가 아니다
  const ownAcc = async () => B.must('POST', '/accounts', { name: `QA7A-15 활동 고객 ${uid()}`, ownerUserId: u, duplicateOverrideReason: 'QA 시험 자료' });
  const product = async (extra = {}) => { const code = `Q15R-${uid()}`; return { code, id: (await A1.must('POST', '/products', { code, name: `QA7A-15r ${code}`, type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true, ...extra })).id }; };
  const ref = (id) => { const [x] = sql(`SELECT external_id, coalesce(external_uom, ''), version FROM external_ref WHERE entity_id = ${lit(id)}`); return { x: x[0], y: x[1], v: Number(x[2]) }; };
  const need = (x, what) => { if (x.status !== 200) throw new Error(`${what} ${x.status} ${x.code} ${J(x.body?.errors)?.slice(0, 200)}`); return x; };
  const patch = (c, path, body) => async () => need(await c.patch(path, body, (await c.get(path)).body.version), 'B의 저장');

  // ---------------------------------------------------------------- 칸
  const at = (sel) => (p) => dialog(p).locator(sel).first();
  const text = (칸, f, o = {}) => ({ 칸, f: typeof f === 'string' ? at(`[name="${f}"]`) : f, show: async (l) => (o.num ? num(await l.inputValue()) : l.inputValue()), set: async (l, v) => { await l.click(); await sleep(150); /* 금액 칸은 초점이 가면 쉼표를 빼고 다시 그려 선택이 풀린다 */ await l.press('Control+A'); await l.press('Delete'); await l.pressSequentially(v); } });
  const date = (칸, f) => ({ ...text(칸, f), set: (l, v) => l.fill(v) });
  const select = (칸, f) => ({ ...text(칸, f), set: (l, v) => l.selectOption(v) });
  const check = (칸, f) => ({ 칸, f: at(`[name="${f}"]`), show: async (l) => l.isChecked(), set: async (l, v) => { if ((await l.isChecked()) === v) await l.click(); /* 이미 그 값이면 두 번 눌러 '적은 것'이 되게 */ await l.click(); } });
  const edit = (url) => async (p) => { await go(p, url); await doAction(p, 'update', '수정'); await dialog(p).locator('input').first().waitFor(); };

  // ---------------------------------------------------------------- 폼. 돌려주는 것: 요청 경로, 열기, x(A가 고치는 칸)·y(B가 바꾸는 칸), 처음·B의 값, 서버의 값
  const FORMS = {
    '상품 수정': async () => { const { id } = await product(), path = `/products/${id}`; return { who: 'A-ADM2', path, open: edit(path), x: text('명칭', 'name'), y: text('기준가', 'basePrice', { num: true }), mine: `QA7A-15r A ${uid()}`, old: '1000', theirs: '2345', read: async () => { const b = (await A1.get(path)).body; return { x: b.name, y: num(b.basePrice) }; }, other: patch(A1, path, { basePrice: '2345.0000' }), both: patch(A1, path, { name: `QA7A-15r B ${uid()}`, basePrice: '2345.0000' }) }; },
    '진행 단계 수정': async () => {
      const all = async () => (await A1.get('/admin/pipeline')).body, name = `QA7A 15r단계 ${uid()}`;
      await A1.must('POST', '/admin/pipeline/stages', { label: name, allowsQuoteSend: false }, (await all()).version);
      const id = (await all()).stages.find((s) => s.label === name).id, path = `/admin/pipeline/stages/${id}`;
      return { who: 'A-ADM2', path, open: async (p) => { await go(p, '/admin/pipeline'); await p.locator(`tr[data-row-id="${id}"] [data-action="update"]`).click(); }, x: text('표시명', 'label'), y: check('견적 발송 가능', 'allowsQuoteSend'), mine: `QA7A 15r단계A ${uid()}`, old: false, theirs: true, read: async () => { const s = (await all()).stages.find((q) => q.id === id); return { x: s.label, y: s.allowsQuoteSend }; }, other: async () => need(await A1.patch(path, { allowsQuoteSend: true }, (await all()).version), 'B의 저장'), both: async () => need(await A1.patch(path, { label: `${name} B`, allowsQuoteSend: true }, (await all()).version), 'B의 저장'), after: async () => A1.post(`${path}/actions/deactivate`, {}, (await all()).version) };
    },
    '역할 이름': async () => { const old = `QA7A 15r역할 ${uid()}`, { id } = await A1.must('POST', '/admin/roles', { name: old, sourceRoleId: D['role:R11'].id }), path = `/admin/roles/${id}`, theirs = `QA7A 15r역할B ${uid()}`; return { who: 'A-ADM2', path, open: async (p) => { await go(p, `/admin/roles?role=${id}`); await doAction(p, 'update', '이름 변경'); }, x: text('역할 이름', 'name'), mine: `QA7A 15r역할A ${uid()}`, old, theirs, read: async () => ({ x: (await role(A1, id)).name }), other: patch(A1, path, { name: theirs }) }; },
    'ERP 매핑 점검 품목': async () => { const { id, code } = await product(), path = `/integration/mappings/PRODUCT/${id}`, first = `ERP-I-0-${code}`; need(await O.put(path, { erpId: first, erpUom: 'EA' }, 0), '매핑 준비'); return { who: 'A-OPS2', path, open: async (p) => { await go(p, `/admin/erp-mapping?target=PRODUCT&q=${encodeURIComponent(code)}`); await p.locator('tbody tr').first().locator('button, a').first().click(); }, x: text('대상 Item', 'erpItemId'), y: text('동등 단위', 'erpUom'), mine: `ERP-I-A-${code}`, old: 'EA', theirs: 'BOX', read: async () => ref(id), other: async () => need(await O.put(path, { erpId: first, erpUom: 'BOX' }, ref(id).v), 'B의 저장'), both: async () => need(await O.put(path, { erpId: `ERP-I-B-${code}`, erpUom: 'BOX' }, ref(id).v), 'B의 저장') }; },
    'ERP 매핑 점검 고객': async () => { const k = uid(), name = `QA7A-15r 매핑고객 ${k}`, { id } = await R1.must('POST', '/accounts', { name }), path = `/integration/mappings/CUSTOMER/${id}`, old = `ERP-C-0-${k}`, theirs = `ERP-C-B-${k}`; need(await O.put(path, { erpId: old }, 0), '매핑 준비'); return { who: 'A-OPS2', path, open: async (p) => { await go(p, `/admin/erp-mapping?target=CUSTOMER&q=${encodeURIComponent(name)}`); await p.locator('tbody tr').first().locator('button, a').first().click(); }, x: text('대상 고객 ID', 'erpCustomerId'), mine: `ERP-C-A-${k}`, old, theirs, read: async () => ref(id), other: async () => need(await O.put(path, { erpId: theirs }, ref(id).v), 'B의 저장') }; },
    // 품목은 매핑돼 있고 고객은 아니다(요청이 조치 필요로 남는다). 고객 쪽은 반대다
    '연동 요청 품목 매핑': async () => { const { id, code } = await product(), first = `ERP-I-0-${code}`; need(await O.put(`/integration/mappings/PRODUCT/${id}`, { erpId: first, erpUom: 'EA' }, 0), '매핑 준비'); const q = await actionRequired(R1, B, O, `QA7A-15r ${code}`, id), path = `/integration/requests/${q.id}`; return { who: 'A-OPS2', path, open: async (p) => { await go(p, `/admin/integrations?request=${q.id}`); await p.locator('[data-action="map-line"]').first().click(); }, x: text('대상 Item', 'erpItemId'), y: text('동등 단위', 'erpUom'), mine: `ERP-I-L-${code}`, old: 'EA', theirs: 'BOX', read: async () => ref(id), other: async () => need(await O.put(`${path}/mappings`, { lines: [{ lineNo: 1, erpItemId: first, erpUom: 'BOX' }] }, (await O.get(path)).body.version), 'B의 저장') }; },
    '연동 요청 고객 매핑': async () => { const { id, code } = await product(), old = `ERP-C-0-${code}`, theirs = `ERP-C-B-${code}`, q = await actionRequired(R1, B, O, `QA7A-15r ${code}`, id, old), path = `/integration/requests/${q.id}`; return { who: 'A-OPS2', path, open: async (p) => { await go(p, `/admin/integrations?request=${q.id}`); await p.locator('[data-action="map-customer"]').first().click(); }, x: text('대상 고객 ID', 'erpCustomerId'), mine: `ERP-C-A-${code}`, old, theirs, read: async () => ref(q.accountId), other: async () => need(await O.put(`${path}/mappings`, { customer: { erpCustomerId: theirs } }, (await O.get(path)).body.version), 'B의 저장') }; },
    '기업 설정': async () => {
      const path = '/admin/company', was = (await A1.get(path)).body, theirs = was.timezone === 'Asia/Tokyo' ? 'Asia/Seoul' : 'Asia/Tokyo', on = (n) => (p) => p.locator(`[data-state-region="company-settings"] [name="${n}"]`).first();
      return { who: 'A-ADM2', path, open: async (p) => { await go(p, path); await on('name')(p).waitFor(); }, x: text('기업명', on('name')), y: select('시간대', on('timezone')), mine: `QA7A-15r A ${uid()}`, old: was.timezone, theirs, read: async () => { const b = (await A1.get(path)).body; return { x: b.name, y: b.timezone }; }, save: (p) => p.locator(S.saveCompany), other: patch(A1, path, { timezone: theirs }), after: patch(A1, path, { name: was.name, timezone: was.timezone }) }; // 끝나면 이름과 시간대를 되돌린다
    },
    '공통 코드 수정': async () => {
      const sets = (await A1.get('/admin/code-sets')).body.items, set = sets.find((x) => /LEAD_SOURCE|INDUSTRY|SOURCE/.test(x.code ?? '')) ?? sets[0], k = uid(), name = `QA7A 15r코드 ${k}`, path = `/admin/code-sets/${set.id}/values/${(await A1.must('POST', `/admin/code-sets/${set.id}/values`, { code: `QA7R_${k.toUpperCase()}`, label: name, sortOrder: 901 })).id}`;
      return { who: 'A-ADM2', path, open: async (p) => { await go(p, `/admin/codes?set=${encodeURIComponent(set.code)}`); await p.getByRole('button', { name: `코드 편집: ${name}` }).first().click(); }, x: text('표시명', 'label'), y: text('순서', 'sortOrder', { num: true }), mine: `QA7A 15r코드A ${k}`, old: '901', theirs: '902', read: async () => { const b = (await A1.get(path)).body; return { x: b.label, y: num(b.sortOrder) }; }, other: patch(A1, path, { sortOrder: 902 }) };
    },
    고객사: async () => { const path = `/accounts/${(await B.must('POST', '/accounts', { name: `QA7A-15r 고객 ${uid()}`, ownerUserId: u, phone: '02-555-0101', duplicateOverrideReason: 'QA 시험 자료' /* 이름이 비슷하면 사유를 요구한다 */ })).id}`; return { path, open: edit(path), x: text('표시명', 'name'), y: text('전화', 'phone'), mine: `QA7A-15r A ${uid()}`, old: '02-555-0101', theirs: '02-555-0202', read: async () => { const b = (await B.get(path)).body; return { x: b.name, y: b.phone }; }, other: patch(B, path, { phone: '02-555-0202' }), both: patch(B, path, { name: `QA7A-15r B ${uid()}`, phone: '02-555-0202' }) }; },
    담당자: async () => { const path = `/contacts/${(await B.must('POST', '/contacts', { accountId: acc.id, name: `QA7A-15r 담당 ${uid()}`, ownerUserId: u, jobTitle: '과장' })).id}`; return { path, open: edit(path), x: text('이름', 'name'), y: text('직책', 'jobTitle'), mine: `QA7A-15r A ${uid()}`, old: '과장', theirs: '부장', read: async () => { const b = (await B.get(path)).body; return { x: b.name, y: b.jobTitle }; }, other: patch(B, path, { jobTitle: '부장' }) }; },
    Lead: async () => { const path = `/leads/${(await mkLead(B, `QA7A-15r 리드 ${uid()}`, { ownerUserId: u, phone: '02-555-0101' })).id}`; return { path, open: edit(path), x: text('회사', 'companyName'), y: text('전화', 'phone'), mine: `QA7A-15r A ${uid()}`, old: '02-555-0101', theirs: '02-555-0202', read: async () => { const b = (await B.get(path)).body; return { x: b.companyName, y: b.phone }; }, other: patch(B, path, { phone: '02-555-0202' }) }; },
    영업기회: async () => { const path = `/opportunities/${(await mkOpp(B, acc.id, `QA7A-15r 기회 ${uid()}`, { primaryContactId: acc.con, ownerUserId: u, expectedCloseDate: CLOSE })).id}`; return { path, open: edit(path), x: text('기회명', 'name'), y: text('예상 공급가액', 'amount', { num: true }), mine: `QA7A-15r A ${uid()}`, old: '1000000', theirs: '2345000', read: async () => { const b = (await B.get(path)).body; return { x: b.name, y: num(b.expectedAmount?.amount) }; }, other: patch(B, path, { expectedAmount: { amount: '2345000', currency: 'KRW' } }) }; },
    Task: async () => { const t = await mkTask(B, `QA7A-15r Task ${uid()}`, { ownerUserId: u, description: '처음 메모' }), path = `/tasks/${t.id}`; return { path, open: edit(`/tasks?task=${t.id}`), x: text('제목', 'title'), y: text('메모', 'description'), mine: `QA7A-15r A ${uid()}`, old: '처음 메모', theirs: 'B의 메모', read: async () => { const b = (await B.get(path)).body; return { x: b.title, y: b.description }; }, other: patch(B, path, { description: 'B의 메모' }) }; },
    '활동 수정': async () => { const acc = await ownAcc(), n = await mkNote(T, '처음 내용', { accountId: acc.id, subject: `QA7A-15r 활동 ${uid()}` }), path = `/activities/${n.id}`; return { path, open: async (p) => { await go(p, `/accounts/${acc.id}?tab=activity`); await p.locator(`[data-activity-open="${n.id}"]`).first().click(); await p.locator('[data-action="edit-activity"]').click(); }, x: text('제목', 'subject'), y: text('내용', 'body'), mine: `QA7A-15r A ${uid()}`, old: '처음 내용', theirs: 'B의 내용', read: async () => { const b = (await B.get(path)).body; return { x: b.subject, y: b.body }; }, other: patch(B, path, { body: 'B의 내용' }) }; },
    '견적 조건 수정': async () => { const { q, path } = await quote(), one = `${path}/revisions/1`; return { path, open: async (p) => { await go(p, `/quotes/${q.id}`); await p.locator('[data-slot="quotation-document"] [data-action="update"]').click(); }, x: text('조건 문구', 'terms'), y: date('유효 기한', 'validUntil'), mine: `QA7A-15r A ${uid()}`, old: FAR, theirs: '2098-12-31', read: async () => { const b = await rev(B, q.id); return { x: b.terms ?? '', y: b.validUntil }; }, other: patch(B, one, { validUntil: '2098-12-31' }) }; },
    'Task 기한 변경': async () => { const t = await mkTask(B, `QA7A-15r 기한 ${uid()}`, { ownerUserId: u }), path = `/tasks/${t.id}`; return { path, open: async (p) => { await go(p, `/tasks?task=${t.id}`); await doAction(p, 'change-due', '기한 변경'); }, x: date('새 기한', 'dueDate'), bare: true, mine: '2027-01-11', old: today(), theirs: '2027-02-15', read: async () => ({ x: (await B.get(path)).body.dueDate }), other: async () => need(await act(B, path, 'change-due', { dueDate: '2027-02-15' }), 'B의 저장') }; },
    '사용자 이름': async () => { const x = await user(), path = `/admin/users/${x.id}`, theirs = `QA7A 15r사용자B ${uid()}`; return { who: 'A-ADM2', path, open: async (p) => { await go(p, `/admin/users?user=${x.id}`); await doAction(p, 'update', '이름 수정'); }, x: text('표시명', 'displayName'), mine: `QA7A 15r사용자A ${uid()}`, old: x.name, theirs, read: async () => ({ x: (await A1.get(path)).body.displayName }), other: patch(A1, path, { displayName: theirs }) }; },
    '사용자 역할': async () => { const f = await rolesForm(); return { ...f, asList: true, x: { 칸: '역할 목록', f: at('[data-region="role-picker"]'), show: picked, set: pickRoles }, mine: 'INTEGRATION_OPERATOR,SALES_REP', old: 'SALES_REP', theirs: 'SALES_MANAGER,SALES_REP' }; },
    '역할 권한 편집표': async () => {
      const { id } = await A1.must('POST', '/admin/roles', { name: `QA7A 15r권한 ${uid()}`, sourceRoleId: (await roleByCode(A1, 'SALES_REP')).id }), path = `/admin/roles/${id}`, full = grantsOf(await role(A1, id)), X = 'contact.deactivate', Y = 'account.archive', cell = (k) => (p) => p.locator(S.permSelect(k)).first();
      if (!full[X] || !full[Y]) throw new Error(`준비: 역할에 ${X}·${Y}가 없다`);
      return { who: 'A-ADM2', path, open: async (p) => { await go(p, `/admin/roles?role=${id}`); await cell(X)(p).waitFor(); }, x: select(X, cell(X)), y: select(Y, cell(Y)), mine: '', old: full[Y], theirs: '', read: async () => { const g = grantsOf(await role(A1, id)); return { x: g[X] ?? '', y: g[Y] ?? '' }; }, save: (p) => p.locator(S.savePerms), other: async () => setGrants(A1, id, { ...full, [Y]: undefined }) };
    },
    '견적 품목': async () => { const { q, path } = await quote(), cell = (n) => (p) => p.getByLabel(`1행 ${n}`).first(); return { path, open: async (p) => { await go(p, `/quotes/${q.id}`); await cell('수량')(p).waitFor(); }, x: text('수량', cell('수량'), { num: true }), y: text('단가', cell('단가'), { num: true }), discard: '2', mine: '55', old: '1000', theirs: '2000', read: async () => { const [l] = (await rev(B, q.id)).lines; return { x: num(l.quantity), y: num(l.unitPrice) }; }, save: (p) => p.locator(S.saveLines).first(), other: async () => need(await B.put(`${path}/revisions/1/lines`, { lines: [{ ...line(D['p:A'], '2'), unitPrice: '2000' }] }, (await rev(B, q.id)).version), 'B의 저장') }; },
    'Lead 전환': async () => {
      const k = uid(), path = `/leads/${(await mkLead(B, `QA7A-15r 전환 ${k}`, { ownerUserId: u, phone: '02-555-0101' })).id}`;
      for (const v of ['start-contact', 'qualify']) need(await act(B, path, v), v);
      return { path, open: async (p) => { await go(p, path); await doAction(p, 'convert', '전환'); }, x: text('담당자 이름', 'contactName'), y: text('담당자 전화', 'contactPhone'), mine: `전환A ${k}`, old: '02-555-0101', theirs: '02-555-0202', pre: async (p) => { const f = at('[name="duplicateOverrideReason"]')(p); if (await f.count()) await f.fill('QA7'); /* 비슷한 고객이 있으면 사유 칸이 나온다 */ },
        read: async () => { const b = (await B.get(path)).body, c = b.conversion?.contact?.id && (await B.get(`/contacts/${b.conversion.contact.id}`)).body; return c ? { x: c.name, y: c.businessPhone } : { x: b.contactName, y: b.phone }; }, other: patch(B, path, { phone: '02-555-0202' }) };
    },
  };
  async function quote() { const o = await mkOpp(B, acc.id, `QA7A-15r 견적 ${uid()}`, { primaryContactId: acc.con, ownerUserId: u }), q = await mkQuote(B, o.id, D['p:A'], acc.con); return { q, path: `/quotations/${q.id}` }; }
  async function user() { const k = uid(), name = `QA7A 15r사용자 ${k}`; return { name, id: (await A1.must('POST', '/admin/users', { email: `q15r-${k}@example.invalid`, displayName: name, password: env.QA_FIRST_PASSWORD, roles: ['SALES_REP'] })).id }; }
  async function rolesForm() { const x = await user(), path = `/admin/users/${x.id}`; return { who: 'A-ADM2', path, open: async (p) => { await go(p, `/admin/users?user=${x.id}`); await doAction(p, 'assign-roles', '역할 변경'); await dialog(p).locator('[data-role="SALES_REP"]').waitFor(); }, read: async () => ({ x: [...(await A1.get(path)).body.roles].sort().join() }), other: async () => need(await setRoles(A1, x.id, ['SALES_REP', 'SALES_MANAGER']), 'B의 저장') }; }
  /** 고른 역할 코드를 이름순으로 이은 것 */
  async function picked(l) { return (await l.locator('[data-role]').evaluateAll((e) => e.filter((x) => x.querySelector('input').checked).map((x) => x.dataset.role))).sort().join(); }
  /** 화면의 체크를 want와 같게. 이미 같으면 하나를 두 번 눌러 '적은 것'이 되게 */
  async function pickRoles(l, want) { const now = (await picked(l)).split(',').filter(Boolean), w = want.split(','), diff = [...new Set([...now, ...w])].filter((c) => now.includes(c) !== w.includes(c)).sort((a, b) => w.includes(b) - w.includes(a)); for (const c of diff.length ? diff : [w[0], w[0]]) await l.locator(`[data-role="${c}"] input`).click(); }

  // ---------------------------------------------------------------- 누르고 응답을 기다린다
  const writes = (p, f, t) => p.seen.filter((x) => x.at >= t && x.m !== 'GET' && x.p.startsWith(f.path)).map((x) => ({ m: x.m, p: x.p, s: x.s, code: x.code }));
  const saveBtn = (f, p) => f.save?.(p) ?? dialog(p).locator('button[type="submit"]').first();
  async function press(f, p) {
    await f.pre?.(p);
    const t = Date.now(), b = saveBtn(f, p);
    if (await b.isDisabled().catch(() => true)) return { 저장: '단추가 꺼져 있거나 없음', 요청: [] };
    const 저장 = await b.click({ timeout: 4000 }).then(() => '누름', () => '누를 수 없음');
    await sleep(400);
    const c = p.locator('[data-action="company-confirm"],[data-action="widen-confirm"]').last(); // 시간대를 바꾸거나 권한을 넓히면 한 번 더 묻는다
    const 확인창 = (await c.isVisible().catch(() => false)) && (await c.click().then(() => true, () => false));
    for (let i = 0; i < 16 && !writes(p, f, t).length; i++) await sleep(250);
    await sleep(900);
    return { 저장, 확인창, 요청: writes(p, f, t) };
  }
  async function reload(f, p) {
    const ok = await p.getByRole('button', { name: '최신 내용 불러오기' }).last().click({ timeout: 4000 }).then(() => true, () => false);
    if (f.discard) { const c = p.locator('[data-action="discard-reload"]'); f.asked = await c.click({ timeout: 4000 }).then(() => true, () => false); }
    await sleep(1600);
    return ok;
  }
  /** 첫 저장 412와 안내까지 */
  async function first(name, f, p, x) {
    x['B 저장 뒤 서버'] = (await f.other(), await f.read());
    x.첫저장 = await press(f, p);
    x['412 안내'] = (await p.evaluate(() => document.body.innerText)).includes(TEXT.conflict);
    await r.shot(p, `${name}-412`);
    return r.ok(x.첫저장.요청.at(-1)?.s === 412 && x['412 안내'], `${name}: 첫 저장은 412와 안내`, x.첫저장);
  }

  // 목록(사용자 역할)은 [3]을 적용하지 않는다(PM 결정 2026-12-29): 불러온 뒤 처음 목록으로 되돌리면 고치지 않은 것이다.
  // PASS = 최신 목록이 보이고, 저장이 꺼져 있거나 요청이 없고, B의 목록이 서버에 그대로. [3]은 한 칸짜리 값에만 적용한다
  /** 폼 하나의 경우 하나 */
  async function one(form, make, how) {
    const name = `${form} ${how}`;
    let f, p;
    try { f = await make(); p = await r.page(f.who ?? 'Q15-T1'); await f.open(p); await f.x.f(p).waitFor(); } catch (e) { r.blocked(`${name}: 준비하거나 창을 열지 못함`, String(e.message).split('\n')[0].slice(0, 300)); if (p) { await r.shot(p, `열지 못함-${name}`).catch(() => {}); await p.context().close(); } await f?.after?.(); return; }
    try {
      const X = f.x.f(p), Y = f.y?.f(p), shown = async () => ({ x: await f.x.show(X), ...(f.y ? { y: await f.y.show(Y) } : {}) }), saved = async () => { const s = await f.read(); return { x: s.x, ...(f.y ? { y: s.y } : {}) }; };
      const x = { 폼: form, 경우: how, 'A의 칸': f.x.칸, 'B의 칸': f.y?.칸 ?? f.x.칸, 'A의 값': f.mine, '연 때 값': f.old, 'B의 값': f.theirs, '연 때 화면': await shown(), '처음 서버': await saved() };
      rows.push(x);
      const one1 = !f.y, k = one1 ? 'x' : 'y';
      r.ok(x['연 때 화면'][k] === f.old && x['처음 서버'][k] === f.old, `${name}: 준비(연 때 화면과 서버가 같은 값)`, [x['연 때 화면'], x['처음 서버']]);
      if (how !== '고치지 않음') await f.x.set(X, f.mine);
      if (!(await first(name, f, p, x))) return;
      r.ok(x['B 저장 뒤 서버'][k] === f.theirs, `${name}: 준비(B가 ${x['B의 칸']}을 바꿈)`, x['B 저장 뒤 서버']);
      if (how === '되돌린 뒤') await f.x.set(X, f.old);
      x.불러옴 = await reload(f, p);
      x['불러온 뒤 화면'] = await shown();
      await r.shot(p, `${name}-불러온 뒤`);
      r.ok(x.불러옴, `${name}: 최신 내용 불러오기를 누름`);
      const v = x['불러온 뒤 화면'];
      if (!one1) r.ok(v.y === f.theirs, `${name}: [1] 고치지 않은 ${f.y.칸}이 화면에도 최신 값`, v);
      else if (how === '고치지 않음') r.ok(v.x === f.theirs, `${name}: [1] 고치지 않은 ${f.x.칸}이 화면에도 최신 값`, v);
      else if (how === '되돌린 뒤') (v.x === f.theirs ? r.ok(true, `${name}: [1] 연 때의 값으로 되돌린 ${f.x.칸}이 최신 값으로 보임`, v) : r.note(`${name}: 관찰 - 되돌린 ${f.x.칸}에 최신 값이 아닌 값이 보임. 보이는 값과 저장 값이 같은지는 [4]가 판정한다`, v));
      if (f.discard && f.asked) { r.ok(v.x === f.discard, `${name}: [1] 변경을 버리고 불러온 ${f.x.칸}도 최신 값([2]는 물어보고 버리는 화면이라 해당 없음)`, v); await f.x.set(X, f.mine); }
      else if (!['고치지 않음', '되돌린 뒤'].includes(how)) r.ok(v.x === f.mine, `${name}: [2] 고친 ${f.x.칸}은 입력 유지`, v);
      if (how === '다시 적음') await (one1 ? f.x.set(X, f.old) : f.y.set(Y, f.old));
      const before = (x['저장 직전 화면'] = await shown());
      const back = f.asList && how === '다시 적음';
      if (back) r.ok(before.x === f.theirs, `${name}: 처음 목록으로 되돌리면 최신 목록이 보임`, before);
      else if (how === '다시 적음') r.ok(before[k] === f.old, `${name}: 준비(옛 값이 칸에 적힘)`, before);
      await r.shot(p, `${name}-저장 직전`);
      x.둘째저장 = await press(f, p);
      const end = (x['마지막 서버'] = await saved());
      await r.shot(p, `${name}-저장 뒤`);
      const want = back ? { x: f.theirs } : one1 ? { x: how === '그대로' ? f.mine : how === '다시 적음' ? f.old : f.theirs } : { x: f.mine, y: how === '다시 적음' ? f.old : f.theirs };
      const idle = one1 && ['고치지 않음', '되돌린 뒤'].includes(how); // 바꾼 것이 없으면 저장이 꺼져 있거나 요청이 없어도 된다
      if (back) r.ok(!x.둘째저장.요청.length, `${name}: 되돌린 목록은 고치지 않은 것이라 저장 요청이 없음`, x.둘째저장);
      else r.ok(x.둘째저장.요청.at(-1)?.s === 200 || (idle && !x.둘째저장.요청.length), `${name}: 다시 저장됨${idle ? '(또는 바꾼 것이 없어 요청 없음)' : ''}`, x.둘째저장);
      if (how === '다시 적음' && !back) r.ok(end[k] === f.old, `${name}: [3] 불러온 뒤 적은 값이 옛 값과 같아도 저장됨`, { 적음: f.old, 최신: f.theirs, 저장: end[k] });
      else if (back) r.ok(end.x === f.theirs, `${name}: B의 목록이 서버에 그대로`, end);
      else if (!one1) r.ok(end.y === f.theirs, `${name}: B가 바꾼 ${f.y.칸}이 서버에 그대로`, end);
      if (how !== '되돌린 뒤') r.ok(J(end) === J(want), `${name}: 서버의 값이 기대와 같음`, { 서버: end, 기대: want });
      r.ok(J(end) === J(before), `${name}: [4] 저장 직전에 보인 값과 저장된 값이 같음`, { 화면: before, 서버: end });
    } catch (e) {
      r.ok(false, `${name}: 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0].slice(0, 300));
      await r.shot(p, `중단-${name}`).catch(() => {});
    } finally {
      r.file('reload-rule.json', rows);
      await p.context().close().catch(() => {});
      await f.after?.();
    }
  }

  const pick = (o) => Object.entries(o).filter(([k]) => !process.env.QA_FORMS || process.env.QA_FORMS.split(',').includes(k));
  const pool = async (jobs) => { const q = [...jobs]; await Promise.all(Array.from({ length: Number(process.env.QA_PAR ?? 3) }, async () => { while (q.length) await q.shift()(); })); };
  const SINGLE = ['역할 이름', 'ERP 매핑 점검 고객', '연동 요청 고객 매핑', '사용자 이름']; // 사용자 역할의 '고치지 않음'은 아래 목록 (1)이 본다
  const cases = (k) => ['그대로', '다시 적음', ...(SINGLE.includes(k) ? ['되돌린 뒤'] : k === 'Task 기한 변경' ? ['고치지 않음'] : [])];
  await r.part('12', async () => {
    await pool(pick(FORMS).map(([k, make]) => async () => { for (const how of cases(k)) await one(k, make, how); }));
    await r.closePages();
  });

  // ---------------------------------------------------------------- 목록이 한 칸인 두 폼의 세 경우(PM 기준 2026-12-28)
  const addresses = async (p) => { const e = await dialog(p).locator('[name^="addresses."]').evaluateAll((l) => l.map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value])), out = []; for (const [n, v] of e) { const [, i, k] = n.split('.'); (out[i] ??= {})[k] = v; } return out.filter(Boolean).map(tidy); };
  const tidy = (a) => Object.fromEntries(['type', 'line1', 'line2', 'city', 'postalCode', 'country', 'isDefault'].map((k) => [k, a[k] ?? (k === 'isDefault' ? false : '')]));
  const same = (a, b) => { const s = (l) => J(Array.isArray(l) ? l.map((x) => J(x)).sort() : l); return s(a) === s(b); };
  const addr = (line1, type = 'BILLING', isDefault = true) => ({ type, line1, city: '서울', country: 'KR', isDefault });
  const LISTS = {
    '사용자 역할': async () => {
      const f = await rolesForm(), box = at('[data-region="role-picker"]');
      return { ...f, field: '역할', shown: (p) => picked(box(p)), list: async () => (await f.read()).x, touch: (p) => pickRoles(box(p), 'INTEGRATION_OPERATOR,SALES_REP'), has: (v) => v.includes('INTEGRATION_OPERATOR'), theirs: (v) => v.includes('SALES_MANAGER'),
        else: null, undo: (p) => pickRoles(box(p), 'SALES_REP') }; // 창에 칸이 역할뿐이라, 고치지 않은 경우는 412 뒤 불러오기 전에 처음 선택으로 되돌려 만든다
    },
    '고객사 주소': async () => {
      const k = uid(), path = `/accounts/${(await B.must('POST', '/accounts', { name: `QA7A-15r 주소 ${k}`, ownerUserId: u, addresses: [addr(`처음 ${k}`)] })).id}`, B2 = [addr(`B가 고침 ${k}`), addr(`B가 더함 ${k}`, 'SHIPPING', false)];
      return { path, open: edit(path), field: '주소', shown: addresses, list: async () => (await B.get(path)).body.addresses.map(tidy), other: patch(B, path, { addresses: B2 }), touch: (p) => at('[name="addresses.0.line1"]')(p).fill(`A가 고침 ${k}`), has: (v) => v.some((a) => a.line1 === `A가 고침 ${k}`), theirs: (v) => v.some((a) => a.line1 === `B가 더함 ${k}`),
        else: (p) => at('[name="name"]')(p).fill(`QA7A-15r 주소A ${k}`), retype: { set: (p) => at('[name="addresses.0.line1"]')(p).fill(`처음 ${k}`), has: (v) => v.some((a) => a.line1 === `처음 ${k}`) } };
    },
  };
  const listCase = async (form, make, how) => {
    const name = `${form} ${how}`;
    let f, p;
    try { f = await make(); p = await r.page(f.who ?? 'Q15-T1'); await f.open(p); await sleep(300); } catch (e) { r.blocked(`${name}: 준비하거나 창을 열지 못함`, String(e.message).split('\n')[0].slice(0, 300)); if (p) await p.context().close(); return; }
    try {
      const x = { 폼: form, 경우: how, 처음: await f.list(), '연 때 화면': await f.shown(p) };
      lists.push(x);
      const mineToo = how.startsWith('(2)');
      if (mineToo || !f.else) await f.touch(p); else await f.else(p);
      f.read = f.list;
      if (!(await first(name, f, p, x))) return;
      const b = x['B 저장 뒤 서버'];
      r.ok(!same(x.처음, b) && same(x.처음, x['연 때 화면']), `${name}: 준비(화면에 처음 목록이 보였고 B가 목록을 바꿈)`, x);
      if (!mineToo && !f.else) await f.undo(p);
      x.불러옴 = await reload(f, p);
      const v = (x['불러온 뒤 화면'] = await f.shown(p));
      await r.shot(p, `${name}-불러온 뒤`);
      if (mineToo) r.ok(f.has(v), `${name}: 불러온 뒤 A의 선택이 보임`, v);
      else r.ok(same(v, b), `${name}: 불러온 뒤 화면에 B의 목록이 보임`, { 화면: v, 서버: b });
      if (how.includes('다시 적음')) await f.retype.set(p);
      const before = (x['저장 직전 화면'] = await f.shown(p));
      x.둘째저장 = await press(f, p);
      const end = (x['마지막 서버'] = await f.list());
      await r.shot(p, `${name}-저장 뒤`);
      const idle = !mineToo && !f.else;
      r.ok(x.둘째저장.요청.at(-1)?.s === 200 || (idle && !x.둘째저장.요청.length), `${name}: 다시 저장됨${idle ? '(또는 바꾼 것이 없어 요청 없음)' : ''}`, x.둘째저장);
      if (how.includes('다시 적음')) r.ok(f.retype.has(end), `${name}: 불러온 뒤 적은 옛 값이 저장됨`, end);
      else if (mineToo) { r.ok(f.has(end), `${name}: A의 목록이 저장됨`, end); r.note(`${name}: B의 항목이 ${f.theirs(end) ? '남음' : '빠짐 - PM이 받아들인 잔여 위험으로 보고서에 적는다'}`, { B: b, 마지막: end }); }
      else r.ok(same(end, b), `${name}: B의 목록이 서버에 그대로(되돌아가면 FAIL)`, { B: b, 마지막: end });
      r.ok(same(end, before), `${name}: (3) 보인 목록과 저장된 목록이 같음`, { 화면: before, 서버: end });
    } catch (e) {
      r.ok(false, `${name}: 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0].slice(0, 300));
      await r.shot(p, `중단-${name}`).catch(() => {});
    } finally { r.file('reload-lists.json', lists); await p.context().close().catch(() => {}); }
  };
  await r.part('12-목록', async () => {
    await pool(pick(LISTS).map(([k, make]) => async () => { for (const how of ['(1) A는 고치지 않음', '(2) 둘 다 고침', ...(k === '고객사 주소' ? ['(1) 뒤 다시 적음'] : [])]) await listCase(k, make, how); }));
    await r.closePages();
  });
  // ---------------------------------------------------------------- 불러오기 응답이 늦을 때 바로 저장(PM 추가 2026-12-29)
  // B는 A가 고친 칸(x)과 다른 칸(y)을 모두 바꾼다. 그래야 A의 저장이 받아들여지면 어느 칸이든 B의 값이 바뀐 것으로 드러난다
  const DELAY = 3000, late = [];
  const lateCase = async (form, make, how) => {
    const name = `늦은 불러오기 ${form} ${how}`;
    let f, p;
    try { f = await make(); p = await r.page(f.who ?? 'Q15-T1'); await f.open(p); await f.x.f(p).waitFor(); } catch (e) { r.blocked(`${name}: 준비하거나 창을 열지 못함`, String(e.message).split('\n')[0].slice(0, 300)); if (p) { await r.shot(p, `열지 못함-${name}`).catch(() => {}); await p.context().close(); } await f?.after?.(); return; }
    try {
      const X = f.x.f(p), x = { 폼: form, 저장방법: how, 처음: await f.read() }, sent = [], gets = [];
      late.push(x);
      await f.x.set(X, f.mine);
      f.other = f.both;
      if (!(await first(name, f, p, x))) return;
      const b = x['B 저장 뒤 서버'];
      r.ok(b.x !== x.처음.x && b.y !== x.처음.y, `${name}: 준비(B가 두 칸을 모두 바꿈)`, [x.처음, b]);
      p.on('request', (q) => { if (q.method() !== 'GET' && q.url().includes('/api/v1/')) sent.push({ q, at: Date.now(), m: q.method(), url: q.url().split('/api/v1')[1], 'If-Match': q.headers()['if-match'] ?? null, 본문: q.postData() }); });
      p.on('response', (z) => { const w = sent.find((y) => y.q === z.request()); if (w) { w.응답 = z.status(); w.응답시각 = Date.now(); } });
      await p.route('**/api/v1/**', async (route) => {
        const q = route.request();
        if (q.method() !== 'GET') return route.continue();
        const g = { url: q.url().split('/api/v1')[1], 요청: Date.now() };
        gets.push(g);
        await sleep(DELAY);
        g.보냄 = Date.now();
        await route.continue().catch(() => {});
      });
      x.불러옴 = await p.getByRole('button', { name: '최신 내용 불러오기' }).last().click({ timeout: 4000 }).then(() => true, () => false);
      const btn = saveBtn(f, p);
      x['누를 때 저장 단추 꺼짐'] = await btn.isDisabled({ timeout: 500 }).catch(() => '단추 없음');
      const t = Date.now();
      x.누름 = how === 'Enter' ? await X.press('Enter', { timeout: 1500 }).then(() => true, () => false) : await btn.click({ timeout: 1000 }).then(() => true, () => false); // 꺼진 단추는 1초 뒤 '누르지 못함'으로 적는다
      const done = Date.now();
      await r.shot(p, `${name}-누른 직후`);
      const say = () => p.evaluate(() => [...document.querySelectorAll('[role=alert],[role=status],[data-error]')].filter((e) => e.checkVisibility()).map((e) => e.innerText.trim()).filter(Boolean)).catch(() => []);
      x['누른 직후 안내'] = await say();
      await sleep(DELAY + 2500);
      x['불러오기 뒤 안내'] = await say();
      x['불러오기 뒤 화면'] = await X.isVisible().catch(() => false) ? { x: await f.x.show(X), y: await f.y.show(f.y.f(p)) } : '창이 닫힘';
      await r.shot(p, `${name}-불러온 뒤`);
      const own = sent.filter((s) => s.url.startsWith(f.path)), end = (x['마지막 서버'] = await f.read());
      x.늦춘조회 = gets.map((g) => ({ url: g.url, '누르기 시작까지(ms)': t - g.요청, '누른 뒤 응답까지(ms)': g.보냄 ? g.보냄 - done : null }));
      x.저장요청 = own.map((s) => ({ m: s.m, url: s.url, 'If-Match': s['If-Match'], 본문: s.본문, 응답: s.응답 ?? null, '누른 뒤 보냄(ms)': s.at - t, '불러오기 응답보다 먼저 보냄': !gets[0]?.보냄 || s.at < gets[0].보냄 }));
      x['다른 쓰기 요청'] = sent.filter((s) => !own.includes(s)).map((s) => [s.m, s.url, s.응답 ?? null]);
      r.ok(x.불러옴 && gets.length > 0 && gets[0].요청 <= t && gets[0].보냄 > done, `${name}: 준비(불러오기 응답이 오기 전에 저장을 누름)`, x.늦춘조회);
      r.note(`${name}: 저장 요청 ${own.length}번`, x);
      const kept = end.x === b.x && end.y === b.y;
      r.ok(own.every((s) => s.응답 === 412), `${name}: 저장 요청이 나가지 않거나 412로 거절됨`, x.저장요청);
      r.ok(kept, kept ? `${name}: 서버의 값이 B가 저장한 값 그대로` : `${name}: 바로 보고 - B가 저장한 값이 말없이 바뀜`, { B: b, 마지막: end });
    } catch (e) {
      r.ok(false, `${name}: 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0].slice(0, 300));
      await r.shot(p, `중단-${name}`).catch(() => {});
    } finally {
      r.file('reload-late.json', late);
      await p.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
      await p.context().close().catch(() => {});
      await f.after?.();
    }
  };
  await r.part('12-늦은 불러오기', async () => {
    const four = Object.fromEntries(['ERP 매핑 점검 품목', '상품 수정', '고객사', '진행 단계 수정'].map((k) => [k, FORMS[k]]));
    await pool(pick(four).map(([k, make]) => async () => { for (const how of ['단추', 'Enter']) await lateCase(k, make, how); }));
    await r.closePages();
  });

  // ---------------------------------------------------------------- 역할 창: A의 목록은 처음 그대로인데 B가 역할을 더함(PM 추가 2026-12-29)
  // 31092e0의 화면은 목록이 처음과 같으면 저장을 꺼 두므로 a·b에서는 412가 나오지 않을 수 있다. 그때도 B의 역할이 남는지 본다
  // '재조회 뒤'는 배경에서 사용자가 다시 읽혀 저장이 켜지는 경우를 본다. 412를 받은 뒤에 되돌리는 경우는 위의 목록 (1)이다
  const added = [];
  const addedCase = async (state, how) => {
    const name = `역할 더함 ${state} ${how}`, box = at('[data-region="role-picker"]');
    let f, p;
    try { f = await rolesForm(); p = await r.page(f.who); await f.open(p); } catch (e) { r.blocked(`${name}: 준비하거나 창을 열지 못함`, String(e.message).split('\n')[0].slice(0, 300)); if (p) await p.context().close(); return; }
    try {
      const list = async () => (await f.read()).x, x = { 경우: state, 방법: how, 처음: await list(), '연 때 화면': await picked(box(p)) };
      added.push(x);
      if (state.startsWith('b')) { await pickRoles(box(p), 'INTEGRATION_OPERATOR,SALES_REP'); await pickRoles(box(p), 'SALES_REP'); }
      x['저장 전 화면'] = await picked(box(p));
      await f.other();
      const b = (x['B 저장 뒤 서버'] = await list());
      r.ok(x.처음 === 'SALES_REP' && x['저장 전 화면'] === x.처음 && b.includes('SALES_MANAGER'), `${name}: 준비(A의 목록은 처음 그대로, B가 역할을 더함)`, x);
      if (how === '재조회 뒤') { const t = Date.now(); await sleep(16000); await refocus(p); await sleep(2500); x.재조회 = p.seen.filter((y) => y.at >= t && y.m === 'GET' && y.p.startsWith(f.path)).map((y) => y.s); r.ok(x.재조회.includes(200), `${name}: 준비(A의 화면이 사용자를 다시 읽음)`, x.재조회); }
      let before = await picked(box(p));
      x['첫 저장 직전 화면'] = before;
      x.첫저장 = await press(f, p);
      await r.shot(p, `${name}-첫 저장`);
      let last = x.첫저장;
      if (last.요청.at(-1)?.s === 412) {
        x.불러옴 = await reload(f, p);
        r.ok(x.불러옴, `${name}: 412 뒤 최신 내용 불러오기를 누름`);
        before = x['불러온 뒤 화면'] = await picked(box(p));
        await r.shot(p, `${name}-불러온 뒤`);
        last = x.둘째저장 = await press(f, p);
        await r.shot(p, `${name}-저장 뒤`);
      }
      const end = (x['마지막 서버'] = await list()), saved = last.요청.at(-1)?.s === 200;
      r.ok(end.split(',').includes('SALES_MANAGER'), `${name}: B가 더한 역할이 서버에 남음(없어지면 바로 보고)`, x);
      if (saved || x.불러옴) r.ok(end === before, `${name}: 보인 목록과 저장된 목록이 같음`, { 화면: before, 서버: end });
      else r.note(`${name}: 관찰 - 저장이 받아들여지지 않음(단추가 꺼져 있거나 요청이 거절됨). 화면과 서버의 목록`, { 저장: last, 화면: before, 서버: end });
    } catch (e) {
      r.ok(false, `${name}: 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0].slice(0, 300));
      await r.shot(p, `중단-${name}`).catch(() => {});
    } finally { r.file('roles-added.json', added); await p.context().close().catch(() => {}); }
  };
  await r.part('12-역할 더함', async () => {
    if (process.env.QA_FORMS && !process.env.QA_FORMS.split(',').includes('사용자 역할')) return r.notrun('역할 더함', 'QA_FORMS로 제외');
    await pool(['a 고치지 않음', 'b 고쳤다가 되돌림'].flatMap((s) => ['바로', '재조회 뒤'].map((h) => () => addedCase(s, h))));
    await r.closePages();
  });
});
