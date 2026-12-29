// P7-QA-13 비활성 담당자의 거래 재개. 자동 시험이 없는 "재개+이관 ↔ 견적 저장" 교착(§5)을 6+로 더했다. WebKit은 화면 단계(1·3·5)만
import { readFileSync } from 'node:fs';
import { D, ENGINE, act, closeLead, closeOpp, diff, go, line, lit, mkLead, mkOpp, mkQuote, races, scenario, setActive, sleep, sql } from './lib.mjs';
import { S, TEXT, dialog } from './selectors.mjs';

await scenario('P7-QA-13', '비활성 담당자의 거래 재개', ['N'], async (r) => {
  const [A, M, T1, R2] = await Promise.all(['A-ADM1', 'A-MGR', 'Q13-T1', 'A-REP2'].map((w) => r.api(w)));
  const OFF = D['u:Q13-REP3'], X = D['u:Q13-X'], REP2 = D['u:A-REP2'];
  const ops0 = () => sql(readFileSync(new URL('./ops0.sql', import.meta.url), 'utf8')).filter((x) => x[0] === 'ROW');
  const snap = async (p) => { const b = (await M.get(p)).body; return [b.status, b.owner.id, b.version]; };
  const reopen = (c, p, body, v) => act(c, p, 'reopen', { reason: 'QA7 재개', ...body }, v);
  /** 비활성 담당자(OFF)의 종료 거래를 새로 만든다: 열린 채로 넘길 수 없으므로 담당자를 잠시 활성으로 */
  const closed = async (kind, owner, n) => {
    if (kind === 'leads') { const x = await mkLead(M, `QA7A-13 ${n}`, { ownerUserId: owner }); await closeLead(M, x.id); return `/leads/${x.id}`; }
    const x = await mkOpp(M, D['acc:M'].id, `QA7A-13 ${n}`, { ownerUserId: owner, primaryContactId: D['acc:M'].con });
    await closeOpp(M, x.id);
    return `/opportunities/${x.id}`;
  };
  const fresh = async (list) => { await setActive(A, OFF, true); const out = []; for (const [k, n] of list) out.push(await closed(k, OFF, n)); const d = await setActive(A, OFF, false); if (d.status !== 200) throw new Error(`비활성화 ${d.status} ${d.code}`); return out; };
  r.eq((await A.get(`/admin/users/${OFF}`)).body.status !== 'ACTIVE', true, '준비: A-REP3 비활성');
  const uiOpen = async (p, path) => { await go(p, path); await p.getByRole('button', { name: '재개', exact: true }).click(); await dialog(p).getByLabel('재개 사유').fill('화면에서 재개'); await dialog(p).getByText('담당자를 확인한 뒤 재개할 수 있습니다.').waitFor({ state: 'detached' }); return dialog(p); };
  const uiSubmit = async (p, d) => { const t = Date.now(), b = d.getByRole('button', { name: '재개', exact: true }); if (await b.isDisabled()) { r.note('재개 단추가 꺼져 있음', (await d.innerText()).split('\n').filter((l) => /필수|재개할 수/.test(l))); return []; } await b.click(); await sleep(1500); return p.seen.filter((x) => x.at >= t && x.m === 'POST'); };

  await r.part('1', async () => {
    const tag = Date.now().toString(36);
    const paths = ENGINE === 'webkit' ? await fresh([['leads', `화면L ${tag}`], ['opportunities', `화면O ${tag}`]]) : [`/leads/${D['lead:13-1']}`, `/opportunities/${D['opp:13-1']}`];
    const p = await r.page('A-MGR');
    for (const path of paths) {
      const k = path.split('/')[1], b = await snap(path), since = new Date(Date.now() - 500).toISOString();
      if (b[0] === 'OPEN' || b[0] === 'NEW') { r.blocked(`${k}: 이미 재개된 준비 자료`, '시드를 새로 넣거나 이 단계를 새 자료로'); continue; }
      const x = await reopen(M, path);
      r.eq([x.status, x.code, x.body?.nextAction], [409, 'INACTIVE_ASSIGNEE', 'CHOOSE_ASSIGNEE'], `${k}: ownerUserId 없이 409`);
      r.eq(await snap(path), b, `${k}: 실패한 요청 뒤 변화 없음`);
      const d = await uiOpen(p, path);
      r.ok((await d.innerText()).includes(TEXT.reopen), `${k}: 창의 안내 문구`);
      const s = d.locator(`${S.reopenOwner} select[name="ownerUserId"]`);
      const sent = await uiSubmit(p, d);
      r.ok(sent.length === 0 && (await d.isVisible()), `${k}: 고르지 않으면 화면이 막음(요청 0)`, sent.map((y) => y.s));
      await r.shot(p, `reopen-${k}`);
      await s.selectOption(REP2);
      r.eq((await uiSubmit(p, d)).map((y) => y.s), [200], `${k}: 골라서 재개 200`);
      const n = await snap(path);
      r.eq(n[1], REP2, `${k}: 담당자가 A-REP2`);
      const id = path.split('/')[2];
      const au = sql(`SELECT action, trace_id FROM audit_log WHERE entity_id = ${lit(id)} AND occurred_at >= ${lit(since)}`);
      const noun = k === 'leads' ? 'lead' : 'opportunity';
      r.eq(au.filter((y) => [`${noun}.reopen`, `${noun}.transfer`].includes(y[0])).map((y) => y[0]).sort(), [`${noun}.reopen`, `${noun}.transfer`], `${k}: 감사에 재개·이관 각 1건`);
      r.eq(new Set(au.map((y) => y[1])).size, 1, `${k}: 추적 id가 같음`);
      if (k === 'opportunities') {
        const h = (await M.get(`${path}/stage-history`)).body.items.filter((y) => y.changedAt >= since).map((y) => y.transition).sort();
        r.eq(h, ['REOPEN', 'TRANSFER'], '이력에 재개·이관 각 1건');
        if (ENGINE !== 'webkit') {
          r.eq((await M.get(`/quotations/${D['quote:13-1']}`)).body.owner.id, REP2, '견적의 담당자도 따라감');
          const lost = sql(`SELECT owner_user_id_snapshot FROM opportunity_stage_history WHERE opportunity_id = ${lit(id)} AND transition = 'LOSE'`);
          r.eq(lost, [[OFF]], '과거 실패 실적은 A-REP3에게 남음');
        }
      }
    }
  });
  await r.part('3', async () => {
    const [l, o] = ENGINE === 'webkit' ? await fresh([['leads', `삼L ${Date.now()}`], ['opportunities', `삼O ${Date.now()}`]]) : [`/leads/${D['lead:13-2']}`, `/opportunities/${D['opp:13-2']}`];
    const p = await r.page('Q13-T1');
    for (const path of [l, o]) {
      const b = await snap(path), x = await reopen(T1, path, { ownerUserId: REP2 });
      r.eq([x.status, x.code], [403, 'FORBIDDEN'], `${path.split('/')[1]}: 이관 권한 없이 새 담당자 지정 403`);
      r.eq(await snap(path), b, '변화 없음');
      const d = await uiOpen(p, path);
      r.ok((await d.innerText()).includes(TEXT.noTransfer) && (await d.locator('select[name="ownerUserId"]').count()) === 0, '선택 칸 대신 권한 안내');
      await r.shot(p, `no-transfer-${path.split('/')[1]}`);
    }
  });
  await r.part('5', async () => {
    await setActive(A, X, true);
    const p = await r.page('A-MGR');
    for (const k of ['leads', 'opportunities']) {
      await setActive(A, X, true);
      const path = await closed(k, X, `오 ${k} ${Date.now().toString(36)}`), d = await uiOpen(p, path);
      r.eq(await d.locator(S.reopenOwner).count(), 0, `${k}: 활성일 때는 선택 칸 없음`);
      r.eq((await setActive(A, X, false)).status, 200, `${k}: 창을 연 사이 담당자 비활성화`);
      const s = await uiSubmit(p, d);
      r.eq(s.map((x) => [x.s, x.code]), [[409, 'INACTIVE_ASSIGNEE']], `${k}: 409`);
      r.ok(await d.locator(`${S.reopenOwner} select`).isVisible(), `${k}: 같은 선택 칸이 나옴`);
      r.eq(await d.getByLabel('재개 사유').inputValue(), '화면에서 재개', `${k}: 입력한 사유가 남음`);
      await r.shot(p, `late-inactive-${k}`);
    }
    await setActive(A, X, true);
  });
  if (ENGINE === 'webkit') return;
  await r.part('2', async () => {
    for (const k of ['leads', 'opportunities']) for (const body of [{}, { ownerUserId: REP2 }]) {
      const path = await closed(k, REP2, `이 ${k} ${body.ownerUserId ? '같은값' : '없음'} ${Date.now().toString(36)}`), since = new Date(Date.now() - 300).toISOString();
      const x = await reopen(M, path, body);
      const n = sql(`SELECT count(*) FROM audit_log WHERE entity_id = ${lit(path.split('/')[2])} AND action LIKE '%.transfer' AND occurred_at >= ${lit(since)}`)[0][0];
      r.eq([x.status, n], [200, '0'], `${k} 활성 담당자, ownerUserId ${body.ownerUserId ? '현재와 같음' : '없음'}: 200, 이관 기록 없음`);
    }
  });
  await r.part('4', async () => {
    for (const path of [`/leads/${D['lead:13-3']}`, `/opportunities/${D['opp:13-3']}`]) {
      const k = path.split('/')[1], b = await snap(path);
      const [i, o] = [await reopen(M, path, { ownerUserId: D['u:A-OFF'] }), await reopen(M, path, { ownerUserId: D['u:B-REP'] })];
      r.eq([i.status, i.code, diff(i, o)], [409, 'INACTIVE_ASSIGNEE', []], `${k}: 비활성·다른 기업 사용자는 같은 409`);
      const n = await reopen(M, path, { ownerUserId: D[k === 'leads' ? 'u:Q12-T2' : 'u:Q12-T1'] }), e = n.body?.errors?.[0];
      r.eq([n.status, e?.field, e?.code], [422, 'ownerUserId', 'INVALID_CHOICE'], `${k}: 조회 권한 없는 사용자 422`);
      const v = await reopen(M, path, { ownerUserId: D['u:A-OFF'] }, b[2] - 1);
      r.eq([v.status, v.code], [412, 'VERSION_CONFLICT'], `${k}: 옛 If-Match가 담당자 오류보다 먼저 412`);
      r.eq(await snap(path), b, `${k}: 실패한 요청 뒤 변화 없음`);
    }
  });
  await r.part('6', async () => {
    const orders = {};
    for (const first of ['재개', '비활성화']) {
      const rows = await races(r, 10, `재개와 비활성화(${first}를 먼저 보냄)`, async (i) => {
        await setActive(A, X, true);
        const k = i % 2 ? 'leads' : 'opportunities';
        for (const kind of ['leads', 'opportunities']) for (const y of (await M.get(`/${kind}?ownerUserId=${X}&pageSize=50${kind === 'opportunities' ? '&status=OPEN' : ''}`)).body.items) if (!['DISQUALIFIED', 'CONVERTED', 'LOST', 'WON'].includes(y.status)) await act(M, `/${kind}/${y.id}`, 'transfer', { ownerUserId: REP2 });
        const path = await closed(k, X, `육 ${first} ${i} ${Date.now().toString(36)}`), v = (await M.get(path)).body.version, u = (await A.get(`/admin/users/${X}`)).body.version;
        const re = () => M.post(`${path}/actions/reopen`, { reason: '경합' }, v), de = () => A.post(`/admin/users/${X}/actions/deactivate`, {}, u);
        const late = (f) => async () => { await sleep(3); return f(); };
        return { run: first === '재개' ? [re, late(de)] : [late(re), de], check: ([a, b]) => { const win = a.status === 200 && b.status === 409 && b.code === 'OPEN_RECORDS_OWNED' ? '재개' : b.status === 200 && a.status === 409 && a.code === 'INACTIVE_ASSIGNEE' ? '비활성화' : null; orders[win] = (orders[win] ?? 0) + 1; return win ? true : [[a.status, a.code], [b.status, b.code]]; } };
      });
      void rows;
      r.eq(ops0(), [], `${first} 먼저 10회 뒤: 비활성 담당자의 열린 건 0(OPS-0 쿼리)`);
    }
    r.ok(orders.재개 > 0 && orders.비활성화 > 0, '두 순서가 모두 나옴', orders);
    await setActive(A, X, true);
    await races(r, 10, '재개끼리', async (i) => {
      const path = await closed('leads', REP2, `재재 ${i} ${Date.now().toString(36)}`), v = (await M.get(path)).body.version;
      return { run: [M, M].map((c) => () => c.post(`${path}/actions/reopen`, { reason: '경합' }, v)), check: (x) => (x.filter((y) => y.status === 200).length === 1 && x.filter((y) => y.status < 500).length === 2) || x.map((y) => [y.status, y.code]) };
    });
  });
  await r.part('6+', async () => { // §5 자동 시험 몫(교착) — 시험이 없어 하위 확인으로 넣었다
    await races(r, 10, '재개+이관과 견적 저장', async (i) => {
      const o = await mkOpp(R2, D['acc:R2'].id, `QA7A-13 교착 ${i} ${Date.now().toString(36)}`, { primaryContactId: D['acc:R2'].con }), q = await mkQuote(R2, o.id, D['p:A'], D['acc:R2'].con);
      await closeOpp(M, o.id);
      const v = (await M.get(`/opportunities/${o.id}`)).body.version, rv = (await R2.get(`/quotations/${q.id}/revisions/1`)).body.version;
      return { run: [() => M.post(`/opportunities/${o.id}/actions/reopen`, { reason: '교착 확인', ownerUserId: D['u:A-REP1'] }, v), () => R2.put(`/quotations/${q.id}/revisions/1/lines`, { lines: [line(D['p:A'], '3')] }, rv)],
        check: async ([a, b]) => (a.status === 200 && b.status < 500 && a.end - a.start < 5000 && b.end - b.start < 5000 && (await M.get(`/quotations/${q.id}`)).body.owner.id === D['u:A-REP1']) || [[a.status, a.code, Math.round(a.end - a.start)], [b.status, b.code, Math.round(b.end - b.start)]] };
    });
  });
  await r.part('7', async () => {
    const o = await mkOpp(M, D['acc:M'].id, `QA7A-13 과거자료 ${Date.now().toString(36)}`);
    r.sqlw(`UPDATE opportunity SET owner_user_id = ${lit(OFF)} WHERE id = ${lit(o.id)}`);
    r.eq(ops0().length, 1, '시험 자료: 비활성 담당자의 열린 영업기회 1건(점검 쿼리가 찾음)');
    r.eq((await act(M, `/opportunities/${o.id}`, 'transfer', { ownerUserId: REP2 })).status, 200, '기존 단건 이관 200');
    r.eq(ops0(), [], '옮긴 뒤 점검 쿼리 0행');
  });
});
