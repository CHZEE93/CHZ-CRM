// P7-QA-17 권한 이름과 감사 기록의 한글 표기. 다른 시나리오가 남긴 감사 기록을 쓰므로 마지막에 돌린다. WebKit은 1·3 화면만
import { D, ENGINE, act, closeLead, codeOf, go, grantsOf, mkLead, mkOpp, mkQuote, mkTask, role, scenario, setGrants, sleep, textOf, toPerms, without } from './lib.mjs';
import { S, dialog } from './selectors.mjs';

await scenario('P7-QA-17', '권한 이름과 감사 기록의 한글 표기', ['N'], async (r) => {
  const [A, M, O] = await Promise.all(['A-ADM1', 'A-MGR', 'A-OPS'].map((w) => r.api(w)));
  const id = D['role:Q17'].id, full = grantsOf(await role(A, id)), perms = (await role(A, id)).permissions, CODES = new Set(perms.map((x) => x.permission));
  const found = [];
  /** 화면 글자에서 코드 문자열 찾기: 권한·행위 코드, 범위 형식, 밑줄이 든 영문 토큰 */
  const SHAPE = /:(OWN|COMPANY)\b|\b(OWN|COMPANY|FULL|SUMMARY)\b|\b[a-z]+(?:_[a-z]+)+\b|\b[a-z]+(?:[._][a-z_]+)+\b/g;
  const scan = (where, t) => { const f = [...new Set([...[...CODES].filter((c) => t.includes(c)), ...(t.match(SHAPE) ?? [])])].filter((x) => !/example\.invalid|sales-rep/.test(x)); found.push({ 화면: where, 찾음: f }); return f; };
  const p = await r.page('A-ADM1');
  await r.part('1', async () => {
    const lab = perms.map((x) => x.label);
    r.ok(lab.every(Boolean) && new Set(lab).size === lab.length, '응답의 모든 행에 label이 있고 서로 다름', { 행: lab.length });
    await go(p, `/admin/roles?role=${id}`);
    const rows = await p.locator('tr[data-permission]').evaluateAll((l) => l.map((e) => [e.dataset.permission, e.innerText.split('\n')[0].trim()]));
    const by = Object.fromEntries(perms.map((x) => [x.permission, x.label]));
    r.eq(rows.length, perms.length, '화면의 행 수 = 응답의 권한 수');
    r.eq(rows.filter(([c, t]) => !t.includes(by[c])), [], '모든 행의 화면 이름 = 응답의 label');
    const op = await p.locator('tr[data-permission] select option').allInnerTexts();
    r.ok([...new Set(op)].every((x) => !/OWN|COMPANY|TEAM/.test(x)) && op.includes('본인'), '범위는 본인·기업 전체', [...new Set(op)]);
    r.eq(scan('권한 편집표', await p.locator('main').innerText()), [], '편집표에 코드 문자열 없음');
    await p.locator(S.permSelect('lead.read')).selectOption('');
    await sleep(500);
    await r.shot(p, 'cascade');
    r.eq(scan('변경 요약·함께 빠지는 권한', await textOf(p)), [], '변경 요약·함께 빠지는 권한에 코드 없음');
    await go(p, `/admin/roles?role=${id}`);
    await p.locator(S.permSelect('lead.read')).selectOption('COMPANY');
    await p.locator(S.savePerms).click();
    await sleep(700);
    r.ok(await p.locator('[data-action="widen-confirm"]').isVisible(), '넓힘 확인 창');
    r.eq(scan('넓힘 확인 창', await dialog(p).innerText()), [], '넓힘 확인 창에 코드 없음');
    await r.shot(p, 'widen');
    await p.keyboard.press('Escape');
  });
  if (ENGINE !== 'webkit') await r.part('2', async () => {
    const bad = [['Lead 조회 없이 Task·활동 조회', Object.fromEntries(Object.entries(full).filter(([k]) => !k.startsWith('lead.')))], ['기업 전체만 되는 권한에 본인', { ...full, [perms.find((x) => x.editable && !x.allowedScopes.includes('OWN')).permission]: 'OWN' }]];
    for (const [n, g] of bad) {
      const x = await A.put(`/admin/roles/${id}/permissions`, toPerms(g), (await role(A, id)).version), e = x.body?.errors ?? [];
      r.ok(x.status === 422 && e.length && e.every((i) => i.code === 'PERMISSION_NOT_ASSIGNABLE' && /^permissions\[\d+\]/.test(i.field)), `${n}: 422 PERMISSION_NOT_ASSIGNABLE, permissions[n]`, e.map((i) => [i.field, i.code]));
      r.eq(scan(`422 문구: ${n}`, [x.body?.detail, ...e.map((i) => i.message)].join('\n')), [], `${n}: 문구에 코드·OWN·COMPANY 없음`);
      r.note(`${n} 문구`, e.map((i) => i.message).slice(0, 3));
      if (n.startsWith('Lead')) r.ok(e.some((i) => i.message.includes("'Lead 조회', '영업기회 조회'") || i.message.includes("'Lead 조회'")), '문구가 권한 이름을 따옴표로 보임');
    }
  });
  await r.part('3', async () => {
    const made = [];
    const step = async (n, f) => { try { const x = await f(); if (x?.status >= 300) throw new Error(`${x.status} ${x.code}`); made.push(n); } catch (e) { r.note(`감사 만들기 실패: ${n}`, String(e.message).slice(0, 200)); } };
    const tag = Date.now().toString(36), acc = D['acc:M'];
    let ro, st, l, o, t;
    if (ENGINE !== 'webkit') {
      await step('역할 생성', async () => { ro = await A.must('POST', '/admin/roles', { name: `QA7A 17새 ${tag}`, sourceRoleId: id }); });
      const rv = async () => (await role(A, ro.id)).version;
      await step('역할 이름', async () => A.patch(`/admin/roles/${ro.id}`, { name: `QA7A 17이름 ${tag}` }, await rv()));
      await step('역할 권한', async () => setGrants(A, ro.id, without(full, 'quotation.send')));
      await step('역할 비활성화', async () => A.post(`/admin/roles/${ro.id}/actions/deactivate`, undefined, await rv()));
      await step('역할 다시 활성화', async () => A.post(`/admin/roles/${ro.id}/actions/reactivate`, undefined, await rv()));
      await step('역할 기본값 복원', async () => { const s = (await A.get('/admin/roles')).body.items.find((x) => x.code === 'SALES_REP'), g = grantsOf(await role(A, s.id)); await setGrants(A, s.id, { ...g, 'lead.read': 'COMPANY' }); return A.post(`/admin/roles/${s.id}/actions/restore-defaults`, undefined, (await role(A, s.id)).version); });
      const pv = async () => (await A.get('/admin/pipeline')).body;
      await step('단계 추가', async () => { st = (await A.must('POST', '/admin/pipeline/stages', { label: `QA7 단계 ${tag}`, allowsQuoteSend: false }, (await pv()).version)).stages.find((x) => x.label.endsWith(tag)); });
      await step('단계 수정', async () => A.patch(`/admin/pipeline/stages/${st.id}`, { label: `QA7 단계고침 ${tag}`, allowsQuoteSend: true }, (await pv()).version));
      await step('단계 순서', async () => { const y = await pv(), ids = y.stages.filter((s) => s.category === 'OPEN').map((s) => s.id); await A.must('PUT', '/admin/pipeline/stages/order', { stageIds: [ids.at(-1), ...ids.slice(0, -1)] }, y.version); return A.put('/admin/pipeline/stages/order', { stageIds: ids }, (await pv()).version); });
      await step('단계 비활성화', async () => A.post(`/admin/pipeline/stages/${st.id}/actions/deactivate`, undefined, (await pv()).version));
      await step('매핑 등록', async () => { const pr = await A.must('POST', '/products', { code: `Q17-${tag}`, name: 'QA7A 17품목', type: 'GOODS', uomId: (await A.get('/lookups/units-of-measure')).body.items[0].id, basePrice: '1000.0000', isSellable: true }); return O.put(`/integration/mappings/PRODUCT/${pr.id}`, { erpId: `ERP-I-17${tag}` }, 0); });
      await step('Lead 이관·부적격·재개', async () => { l = await mkLead(M, `QA7A-17 리드 ${tag}`); await act(M, `/leads/${l.id}`, 'transfer', { ownerUserId: D['u:A-REP2'] }); await closeLead(M, l.id); return act(M, `/leads/${l.id}`, 'reopen', { reason: 'QA7' }); });
      await step('영업기회 이관·실패·재개', async () => { o = await mkOpp(M, acc.id, `QA7A-17 기회 ${tag}`, { primaryContactId: acc.con }); await act(M, `/opportunities/${o.id}`, 'transfer', { ownerUserId: D['u:A-REP2'] }); await act(M, `/opportunities/${o.id}`, 'lose', { lossReasonCode: await codeOf(M, 'LOSS_REASON') }); return act(M, `/opportunities/${o.id}`, 'reopen', { reason: 'QA7' }); });
      await step('견적 작성·제출·승인', async () => { const q = await mkQuote(M, o.id, D['p:A'], acc.con); for (const v of ['submit', 'withdraw']) { const n = (await M.get(`/quotations/${q.id}/revisions/1`)).body; await M.post(`/quotations/${q.id}/revisions/1/actions/${v}`, v === 'withdraw' ? { reason: 'QA7' } : undefined, n.version); } });
      await step('Task 수정·기한·재배정·완료', async () => { t = await mkTask(M, `QA7A 17할일 ${tag}`, { opportunityId: o.id }); await M.patch(`/tasks/${t.id}`, { title: '고침' }, t.version); await act(M, `/tasks/${t.id}`, 'change-due', { dueDate: '2099-01-01' }); await act(M, `/tasks/${t.id}`, 'reassign', { ownerUserId: D['u:A-REP2'] }); return act(M, `/tasks/${t.id}`, 'complete', {}); });
      r.ok(made.length === 15, '감사 기록을 만들 변경 15종을 모두 실행', made);
    }
    // 화면을 끝까지 내려 읽고, 서버에 있는 행위 코드마다 화면 이름을 짝짓는다
    await go(p, '/admin/audit-log');
    for (let i = 0; i < 60 && (await p.locator(S.loadMore).isVisible().catch(() => false)); i++) { await p.locator(S.loadMore).click(); await sleep(350); }
    const items = {};
    for (let c = '', i = 0; i < 80; i++) { const b = (await A.get(`/audit-logs?limit=100${c && `&cursor=${encodeURIComponent(c)}`}`)).body; for (const x of b.items) items[x.id] = x; c = b.nextCursor; if (!c) break; }
    for (const x of Object.values(items)) CODES.add(x.action);
    const rows = await p.locator(S.auditRow).evaluateAll((l) => l.map((e) => [e.dataset.rowId, e.innerText]));
    const map = {}, bad = [];
    for (const [rid, t2] of rows) { const x = items[rid]; if (!x) continue; map[x.action] ??= t2.replace(/\s+/g, ' ').slice(0, 160); const f = scan(`감사 ${x.action}`, t2); if (f.length) bad.push([x.action, f, t2.replace(/\s+/g, ' ').slice(0, 160)]); }
    r.file('action-names.json', map);
    const all = [...new Set(Object.values(items).map((x) => x.action))];
    r.eq(all.filter((x) => !map[x]), [], `서버에 있는 행위 ${all.length}종을 모두 화면에서 읽음(행 ${rows.length}/${Object.keys(items).length})`);
    r.ok(bad.length === 0, '감사 화면의 행위·대상·변경 요약에 코드 문자열 0건', bad.slice(0, 5));
    await r.shot(p, 'audit');
    r.eye('action-names.json의 이름이 화면 용어와 맞는지 읽는다. 어색한 용어는 FAIL이 아니라 의견');
  });
  if (ENGINE === 'webkit') { r.file('scan.json', found.filter((x) => x.찾음.length)); return; }
  await r.part('4', async () => {
    for (const n of ['entityType', 'actor']) {
      const b = p.locator(`[data-filter="${n}"] button, [data-filter="${n}"] select`).first();
      await b.click();
      await sleep(400);
      const o = await p.locator('[role="option"], [role="menuitemradio"], option').allInnerTexts();
      r.ok(o.length > 1 && scan(`필터 ${n}`, o.join('\n')).length === 0, `${n} 필터의 선택지가 모두 이름`, o.slice(0, 40));
      if (n === 'entityType') r.eq(o.map((x) => x.trim()).filter((x) => /^[A-Za-z_ ]+$/.test(x) && !/^(Lead|Task|ERP)$/.test(x)), [], '영문만으로 된 선택지는 Lead·Task·ERP뿐');
      await p.keyboard.press('Escape');
    }
  });
  await r.part('5', async () => {
    const q = await r.page('A-REP1'), R = await r.api('A-REP1');
    for (const u of ['/admin/users', '/admin/roles', '/admin/audit-log', '/admin/integrations', '/admin/company']) { await go(q, u); r.eq(scan(`A-REP1 ${u}`, await textOf(q)), [], `A-REP1 ${u}: 안내 문구에 코드 없음`); }
    await r.shot(q, 'forbidden');
    for (const x of [await R.get('/admin/users'), await R.post(`/leads/${D['lead:R1']}/actions/transfer`, { ownerUserId: D['u:A-REP2'] }, 1), await R.get('/audit-logs')]) r.ok(x.status === 403 && scan('403 문구', [x.body?.detail, x.body?.title, x.body?.notice].join('\n')).length === 0, '403 문구에 권한 코드 없음', x.body?.detail);
  });
  r.file('scan.json', found.filter((x) => x.찾음.length));
});
