// P7-QA-15의 10단계: 입력을 고친 뒤 배경에서 상세가 다시 읽히고 나서 저장하면 412가 나오는가(PM 추가 2026-12-28, QA2-P7-11). 실서버, 사용자 두 명
//  ① 견적 품목: A(Q15-T1)가 고침 → B(A-MGR)가 같은 개정을 저장 → 15초 뒤 A의 창 복귀로 재조회 → A 저장. PASS = 412 안내, 서버에 B의 값
//  ② 같은 순서에서 B가 승인 요청·철회·개정으로 새 작성 중 개정을 만듦. PASS = A의 입력이 새 개정에 들어가지 않음
//  ② 의 PASS는 셋 모두다(PM 결정): 요청 대상이 A가 보던 개정, 서버 거절, 두 개정의 값 그대로. 요청이 나가지 않으면 창의 종류로 가른다(PM 결정)
//    (a) 입력·사유를 적는 창: 쓰기 요청 0, 값 그대로, 대상이 바뀌었다는 안내(창 안 오류, 창이 닫혔으면 미저장 줄)가 보여야 PASS
//    (b) 입력이 없는 확인 창(승인 요청, 승인, 앞으로 가는 단계 이동): 쓰기 요청 0, 값 그대로, 화면이 새 상태를 보여 주면 PASS. 안내가 없으면 관찰로 적는다
//  10-확인창: 승인 요청·승인·반려·철회·거절·개정 작성·수락(②), 10-폼: PM 후보 폼(①)
//  합치기(상품 수정, 단계 수정. PM 추가): 412 → 최신 내용 불러오기 → 다시 저장. PASS = B가 바꾼 칸(기준가, 견적 발송 가능 여부)이 서버에서 그대로(핵심)이고 A가 고친 칸(명칭, 표시명)만 바뀜
//  Lead 단계 이동, 단계 역행(저장)(PM 추가): 요청을 보내면 412 안내(역행은 창 안 안내와 사유 유지). 요청이 없으면 B의 값이 그대로이고, Lead는 화면이 새 내용을 보여 주면, 역행은 창 안에 안내가 보이고 사유가 남으면 PASS
//  10-더: 31092e0에서 시험하지 못한 폼과 확인 창(①). 이름은 보고서 S-7을 따른다. 끝난 것을 다시 켜는 창은 B가 켰다가 다시 꺼서 버전만 올린다
//  ③ 영업기회·고객사·Task 수정 창에서 ①. 대조 = 재조회 없이 바로 저장(412가 원래 동작하는지)
import { D, act, actionRequired, codeOf, env, go, grantsOf, inputsOf, line, mkLead, mkNote, mkOpp, mkQuote, mkTask, role, roleByCode, setActive, setGrants, setRoles, wonQuote, pathOf, refocus, rev, scenario, sleep, sql, lit, textOf } from './lib.mjs';
import { S, TEXT, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'v'].filter(Boolean).join('-');
const WRITE = (q) => q.method() !== 'GET' && /\/(accounts|activities|contacts|leads|products|opportunities|tasks|quotations|admin|integration|company)/.test(q.url()) && !q.url().endsWith('/calculate');
const MINE = 'QA7A-15v A의 값', THEIRS = 'QA7A-15v B의 값';
await scenario('P7-QA-15', '10: 재조회 뒤 저장의 동시 수정 검사', ['N'], async (r) => {
  const T = await r.api('Q15-T1'); // 첫 비밀번호를 바꿔 둔다
  const B = await r.api('A-MGR'), u = D['u:Q15-T1'], acc = D['acc:15'], tag = Date.now().toString(36), rows = [], all = [];
  const quote = async (label, how, second, terms) => { // terms: 품목 대신 조건 수정 창의 조건 문구
    const o = await mkOpp(B, acc.id, `QA7A-15v ${label} ${tag}`, { primaryContactId: acc.con, ownerUserId: u }), q = await mkQuote(B, o.id, D['p:A'], acc.con), path = `/quotations/${q.id}`;
    const lines = async () => { const l = (await B.get(path)).body.latestRevision; const all = []; for (let n = 1; n <= l.revisionNo; n++) { const x = await rev(B, q.id, n); all.push({ 개정: n, 상태: x.status, version: x.version, 조건: x.terms, 행: x.lines.map((y) => [y.quantity, y.unitPrice]) }); } return all; };
    return { label, how, path, kind: '견적', mine: terms ? MINE : '55', open: async (p) => { await go(p, `/quotes/${q.id}`); if (!terms) return p.getByLabel('1행 수량').fill('55'); await p.locator('[data-slot="quotation-document"] [data-action="update"]').click(); await dialog(p).getByLabel('조건 문구').fill(MINE); }, save: (p) => (terms ? dialog(p).locator('button[type="submit"]') : p.locator(S.saveLines)).first().click({ timeout: 4000 }), read: lines,
      shows: second ? '개정 2' : null, other: second ? async () => { // 승인 요청 → 철회 → 새 개정
        const R = `${path}/revisions/1/actions`, v = async () => (await rev(B, q.id)).version;
        await B.must('POST', `${R}/submit`, {}, await v());
        await B.must('POST', `${R}/withdraw`, { reason: 'QA7' }, await v());
        await B.must('POST', `${path}/actions/revise`, { fromRevisionNo: 1, reason: 'QA7' }, (await B.get(path)).body.version);
        return [200];
      } : terms ? async () => { const x = await B.patch(`${path}/revisions/1`, { terms: THEIRS }, (await rev(B, q.id)).version); return [x.status, x.etag]; } : async () => { const x = await B.put(`${path}/revisions/1/lines`, { lines: [{ ...line(D['p:A'], '77'), unitPrice: '2000' }] }, (await rev(B, q.id)).version); return [x.status, x.etag]; },
      db: () => sql(`select r.revision_no, r.status, r.version, l.quantity, l.unit_price, coalesce(r.terms, '') from quotation_revision r join quotation_line l on l.revision_id = r.id where r.quotation_id = ${lit(q.id)} order by 1`) };
  };
  const form = async (label, how, kind) => {
    const n = `QA7A-15v ${label} ${tag}`;
    const [path, url, field, key] = kind === '영업기회' ? [`/opportunities/${(await mkOpp(B, acc.id, n, { primaryContactId: acc.con, ownerUserId: u })).id}`, null, '기회명', 'name'] : kind === '고객사' ? [`/accounts/${(await B.must('POST', '/accounts', { name: n, ownerUserId: u })).id}`, null, '표시명', 'name'] : await (async () => { const t = (await mkTask(B, n, { ownerUserId: u })).id; return [`/tasks/${t}`, `/tasks?task=${t}`, '제목', 'title']; })();
    return { label, how, path, kind, mine: MINE, open: async (p) => { await go(p, url ?? path); if (kind === '영업기회') await p.locator(S.update).first().click(); else await doAction(p, 'update', '수정'); await dialog(p).getByLabel(field).first().fill(MINE); }, save: (p) => dialog(p).locator('button[type="submit"]').first().click({ timeout: 4000 }), read: async () => { const b = (await B.get(path)).body; return { version: b.version, 값: b[key] }; }, other: async () => { const x = await B.patch(path, { [key]: THEIRS }, (await B.get(path)).body.version); return [x.status, x.etag]; } };
  };
  const base = async () => {
    const list = [await quote('①', '재조회 뒤'), await quote('① 대조', '바로'), await quote('②', '재조회 뒤', true), await quote('② 대조', '바로', true), await quote('① 조건 창', '재조회 뒤', false, true), await quote('② 조건 창', '재조회 뒤', true, true)];
    for (const k of ['영업기회', '고객사', 'Task']) list.push(await form(`③ ${k}`, '재조회 뒤', k), await form(`③ ${k} 대조`, '바로', k));
    return list;
  };
  /** 견적 발송 기록 창: A가 승인된 개정 1의 창을 연 사이 B가 철회하고 개정 2를 만든다(작성 중까지 또는 승인까지). A가 보지 않은 개정이 발송으로 기록되면 FAIL */
  const send = async (label, how, approved) => {
    const o = await mkOpp(B, acc.id, `QA7A-15v ${label} ${tag}`, { primaryContactId: acc.con, ownerUserId: u });
    const st = await act(B, `/opportunities/${o.id}`, 'change-stage', { stageId: (await B.get('/pipeline-stages')).body.items.find((x) => x.stageKey === 'NEGOTIATION').id }); // 제안·협상 단계라야 발송할 수 있다
    if (st.status !== 200) throw new Error(`단계 이동 ${st.status}`);
    const q = await mkQuote(B, o.id, D['p:A'], acc.con), path = `/quotations/${q.id}`;
    const go1 = async (n, verb, body) => (verb === 'submit' ? T : B).must( // 승인 요청한 사람은 승인할 수 없다
      'POST', `${path}/revisions/${n}/actions/${verb}`, body, (await rev(B, q.id, n)).version);
    await go1(1, 'submit'); await go1(1, 'approve');
    const read = async () => (await B.get(`${path}/revisions`)).body.items.map((x) => [x.revisionNo, x.status, x.version]).sort();
    return { label, how, path, kind: '견적 발송 기록', shows: '개정 2', mine: MINE, open: async (p) => { await go(p, `/quotes/${q.id}`); await doAction(p, 'send', '발송 기록'); await dialog(p).getByLabel(/방법/).fill(MINE); }, save: (p) => dialog(p).locator('button[type="submit"]').first().click({ timeout: 4000 }), read,
      other: async () => { await go1(1, 'withdraw', { reason: 'QA7' }); await B.must('POST', `${path}/actions/revise`, { fromRevisionNo: 1, reason: 'QA7' }, (await B.get(path)).body.version); if (approved) { await go1(2, 'submit'); await go1(2, 'approve'); } return [200]; } };
  };
  const run = async (all0) => {
    const list = [];
    for (const c of all0) {
      const p = (c.p = await r.page(c.who ?? 'Q15-T1'));
      c.sent = [];
      p.on('request', (q) => { if (WRITE(q)) c.sent.push({ m: q.method(), p: q.url().split('/api/v1')[1], 'If-Match': q.headers()['if-match'] ?? null, 본문: q.postData() }); });
      p.on('response', async (x) => { const q = x.request(); if (!WRITE(q)) return; const g = { s: x.status(), ETag: x.headers().etag ?? null }; (c.got ??= []).push(g); g.본문 = x.status() >= 400 ? (await x.text().catch(() => '')).slice(0, 600) : undefined; });
      try { await c.open(p); } catch (e) { r.blocked(`${c.label}: 창을 열지 못함`, String(e.message).split('\n')[0]); await r.shot(p, `열지 못함-${c.label}`); continue; } // 그 창만 막히고 나머지는 계속한다
      list.push(c);
      c.sent = []; c.got = []; // 창을 여는 동안 나간 요청은 세지 않는다
      c.wins = await p.locator('[role=dialog]:not(.c-user-menu)').filter({ visible: true }).count();
      c.before = await c.read();
    }
    for (const c of list) { c.b = await c.other(); c.afterB = await c.read(); }
    await sleep(16000); // 조회의 신선 시간 15초
    await Promise.all(list.map(async (c) => {
      const p = c.p, t = Date.now();
      if (c.how === '재조회 뒤') { await refocus(p); await sleep(2500); }
      const reread = p.seen.filter((x) => x.at >= t && x.m === 'GET' && x.p.split('?')[0].startsWith(c.reread ?? c.path)).map((x) => { let v = null; try { const j = JSON.parse(x.text); v = j.latestRevision ? [j.latestRevision.revisionNo, j.latestRevision.version] : j.version; } catch { /* 본문 없음 */ } return [x.p.slice(0, 80), x.s, v]; });
      const held = (await inputsOf(p)).includes(c.mine);
      const told = async () => p.evaluate((lost) => { const vis = (e) => e.checkVisibility(), win = [...document.querySelectorAll('[role=dialog]:not(.c-user-menu),[data-state-region="quotation-lines"]')].filter(vis), t = document.body.innerText; return { 창: win.filter((e) => e.matches('[role=dialog]')).length, 창안안내: win.flatMap((e) => [...e.querySelectorAll('[role=alert],[data-error]')].filter(vis).map((x) => x.innerText.trim())).filter(Boolean), 미저장줄: t.includes(lost) }; }, TEXT.lost);
      const before = await told();
      await r.shot(p, `${c.label}-저장 전`);
      const clicked = await c.save(p).then(() => true, () => false);
      await sleep(3000);
      const after = await told(), keptAfter = (await inputsOf(p)).includes(c.mine);
      const text = await textOf(p), first = (c.got ?? []).length, mid = await c.read(); let again = null, merged = null;
      if (c.merge && (c.got ?? []).at(-1)?.s === 412) {
        await r.shot(p, `${c.label}-412`);
        const 불러옴 = await p.getByRole('button', { name: '최신 내용 불러오기' }).last().click({ timeout: 4000 }).then(() => true, () => false);
        await sleep(2000);
        await r.shot(p, `${c.label}-불러온 뒤`);
        const 다시저장 = await c.save(p).then(() => true, () => false);
        await sleep(2500);
        merged = { 불러옴, 다시저장 };
      } else if (!c.once && (c.got ?? []).at(-1)?.s === 412) { again = await c.save(p).then(() => '누름', () => '누를 수 없음'); await sleep(2000); } // PM 추가 조건: 412 뒤 바로 다시 저장해도 덮어쓰지 않는다
      const end = await c.read();
      const j = (x) => JSON.stringify(x);
      rows.push({ 경우: c.label, 종류: c.type ?? 'a', 켜기재개: !!c.on, '연 때 창 수': c.wins, '안내(저장 전·후)': [before, after], '화면이 새 상태를 보임': c.sees ? await c.sees(p).catch(() => false) : c.shows ? text.includes(c.shows) : null, 방법: c.how, 화면: c.kind, '처음 서버': c.before, 'B의 저장': c.b, 'B 저장 뒤 서버': c.afterB, 'A의 재조회(버전)': reread, '재조회 뒤에도 A의 입력이 남음': held, '저장을 눌렀음': clicked, 'A의 요청': c.sent, 'A의 응답': c.got ?? [], '412 뒤 다시 저장': again === null ? null : { 결과: again, 요청: c.sent.slice(first).map((x) => x['If-Match']), 응답: (c.got ?? []).slice(first).map((x) => x.s), '덮어쓰지 않음': j(end) === j(mid) }, '412 안내': text.includes(TEXT.conflict), '저장 뒤 입력이 남음': keptAfter, 합치기: c.merge ? { ...merged, 'A가 고친 칸': c.merge.칸, 'B가 바꾼 칸': c.merge.B칸, 'B가 바꾼 칸의 값(처음, B 저장 뒤, 마지막)': [c.before, c.afterB, end].map((y) => y.값[c.merge.B칸]), '첫 저장 뒤 서버': mid, '달라진 칸': Object.keys(end.값).filter((k) => j(end.값[k]) !== j(c.afterB.값[k])), 'A의 값이 저장됨': c.merge.want(end.값[c.merge.칸]) } : undefined, 창안: !!c.inDialog, '저장했다는 안내': /저장했습니다|수정했습니다/.test(text.replaceAll(TEXT.conflict, '')), '마지막 서버': end, 'B의 값이 그대로': j(end) === j(c.afterB), DB: c.db ? c.db() : undefined, 주소: pathOf(p) });
      await r.shot(p, `${c.label}-저장 뒤`);
    }));
    const j = (x) => JSON.stringify(x);
    rows.sort((a, b) => list.findIndex((c) => c.label === a.경우) - list.findIndex((c) => c.label === b.경우));
    all.push(...rows);
    r.file('stale-write.json', all);
    for (const x of rows) {
      r.ok(x['B의 저장'][0] === 200 && (x.방법 === '바로' || x['A의 재조회(버전)'].some(([, s]) => s === 200)), `${x.경우}: 준비(B의 저장 200${x.방법 === '바로' ? '' : ', A가 다시 읽음'})`, x['A의 재조회(버전)']);
      if (x.합치기) {
        const m = x.합치기;
        r.ok(x['A의 응답'][0]?.s === 412 && x['412 안내'] && j(m['첫 저장 뒤 서버']) === j(x['B 저장 뒤 서버']), `${x.경우}: 첫 저장은 412와 안내, 서버는 B의 값`, x['A의 응답']);
        r.ok(m.불러옴 && m.다시저장 && x['A의 응답'].at(-1)?.s === 200, `${x.경우}: 최신 내용을 불러와 다시 저장함`, [m, x['A의 응답']]);
        const v = m['B가 바꾼 칸의 값(처음, B 저장 뒤, 마지막)'];
        r.ok(v[0] !== v[1], `${x.경우}: 준비(B가 ${m['B가 바꾼 칸']}을 실제로 바꿈)`, v);
        r.ok(v[1] === v[2], `${x.경우}: 핵심 - B가 바꾼 ${m['B가 바꾼 칸']}이 서버에서 그대로`, v);
        r.ok(m['A의 값이 저장됨'] && j(m['달라진 칸']) === j([m['A가 고친 칸']]), `${x.경우}: A가 고친 칸만 바뀜`, x);
        continue;
      }
      r.ok(x['B의 값이 그대로'], `${x.경우}: ${x.경우.startsWith('②') ? '개정 1과 개정 2의 값이 모두 그대로' : '서버에 B의 값이 남음'}`, x);
      if (x.창안) { // 요청을 보냈으면 412 안내, 보내지 않았으면 바뀌었다는 안내(글은 사람이 읽는다)
        const none = x['A의 요청'].length === 0, said = x['안내(저장 전·후)'][1].창안안내;
        r.ok((none ? said.length > 0 : said.some((y) => y.includes(TEXT.conflict))) && x['저장 뒤 입력이 남음'], `${x.경우}: ${none ? '요청 없음, 바뀌었다는' : '412'} 안내가 창 안에 보이고 적은 사유가 남음`, x);
      }
      if (x.켜기재개) { // PM 결정 2026-12-28: 412 거절이거나, 요청이 나가지 않고 값이 그대로이면(값은 위에서 봄) PASS. 요청 없이 닫히면 관찰
        const n = x['안내(저장 전·후)'];
        if (x['A의 요청'].length) { r.ok(x['A의 응답'].some((a) => a.s === 412), `${x.경우}: 412 거절`, x['A의 응답']); if (!x['412 안내']) r.note(`${x.경우}: 관찰 - 412 안내 글이 보이지 않음`, n); }
        else if (n[1].창 < x['연 때 창 수']) r.note(`${x.경우}: 관찰 - 요청 없이 창이 닫힘`, n);
        else r.ok(x['B의 값이 그대로'], `${x.경우}: 요청이 나가지 않고 값이 그대로`, n);
      } else if (x['A의 요청'].length === 0) {
        const n = x['안내(저장 전·후)'], tell = n.some((y) => y.창안안내.length || y.미저장줄);
        r.note(`${x.경우}: 쓰기 요청이 나가지 않음 - 안내 글을 사람이 읽고 대상이 바뀌었다는 뜻인지 확인한다`, n);
        if (x.종류 === 'b') { r.ok(x['화면이 새 상태를 보임'] === true, `${x.경우}: (b) 확인 창, 요청 없음, 화면이 새 상태를 보여 줌`, x); if (!tell) r.note(`${x.경우}: 안내 없이 닫힘(관찰)`, n); }
        else r.ok(tell, `${x.경우}: (a) 입력 창, 요청 없음, 대상이 바뀌었다는 안내가 보임`, x);
      } else if (x.경우.startsWith('②')) { // PM 결정 2026-12-28: 주소가 A가 보던 개정이고, 서버가 거절하고, 두 개정의 값이 모두 그대로여야 PASS(값은 위에서 봄)
        r.ok(x['A의 요청'].length > 0 && x['A의 요청'].every((q) => (q.p.endsWith('/actions/revise') ? JSON.parse(q.본문).fromRevisionNo === 1 : q.p.includes('/revisions/1'))), `${x.경우}: 요청 대상이 A가 보던 개정 1(개정 작성은 본문의 fromRevisionNo)`, x['A의 요청'].map((q) => [q.p, q.본문]));
        r.ok(x['A의 응답'].length > 0 && x['A의 응답'].every((a) => a.s >= 400), `${x.경우}: 서버가 거절`, x['A의 응답']);
      } else r.ok(x['A의 응답'].some((a) => a.s === 412) && x['412 안내'], `${x.경우}: 412와 안내`, x['A의 응답']);
      if (x['412 뒤 다시 저장']) r.ok(x['412 뒤 다시 저장']['덮어쓰지 않음'], `${x.경우}: 412 뒤 바로 다시 저장해도 덮어쓰지 않음`, x['412 뒤 다시 저장']);
    }
    rows.length = 0;
    for (const c of all0) await c.after?.();
    await r.closePages();
  };
  await r.part('10', async () => run(await base()));
  await r.part('10-발송', async () => run([await send('② 발송(새 개정 작성 중)', '재조회 뒤', false), await send('② 발송(새 개정 승인됨)', '재조회 뒤', true), await send('② 발송 대조', '바로', true)]));

  // ---- 아래 두 부분은 f67265a에서 돌려 보지 못했다(그 HEAD의 화면 코드를 읽고 썼다). QA_FORMS=이름,이름 으로 고른다(비우면 전부)
  const pick = (all) => Object.entries(all).filter(([k]) => !process.env.QA_FORMS || process.env.QA_FORMS.split(',').includes(k));
  const press = (sel) => (p) => p.locator(sel).last().click({ timeout: 4000 });
  /** 막힌 준비는 그 폼만 BLOCKED로 적고 나머지를 계속한다 */
  const build = async (defs) => { const out = []; for (const [k, f] of defs) try { out.push(await f(k)); } catch (e) { r.blocked(k, String(e.message).split('\n')[0].slice(0, 300)); } return out; };
  /** 견적의 창: A가 개정 1에서 창을 연 사이 B가 새 개정을 만들고 같은 상태까지 올린다. from = A가 창을 열 때의 상태 */
  const verb = ({ verb: v, label: name, from, reason, who, fill, sel, type = 'a', url }) => async (k) => {
    const o = await mkOpp(B, acc.id, `QA7A-15v ${k} ${tag}`, { primaryContactId: acc.con, ownerUserId: u });
    const st = await act(B, `/opportunities/${o.id}`, 'change-stage', { stageId: (await B.get('/pipeline-stages')).body.items.find((x) => x.stageKey === 'NEGOTIATION').id });
    if (st.status !== 200) throw new Error(`단계 이동 ${st.status}`);
    const q = await mkQuote(B, o.id, D['p:A'], acc.con), path = `/quotations/${q.id}`, other = who === 'A-MGR' ? T : B; // A가 매니저면 B는 담당자다
    const go1 = async (n, a, body, c) => c.must('POST', `${path}/revisions/${n}/actions/${a}`, body, (await rev(B, q.id, n)).version);
    const up = async (n, to) => { // DRAFT → 승인대기 → 승인됨 → 발송됨 / 철회됨
      if (to === 'WITHDRAWN') return go1(n, 'withdraw', { reason: 'QA7' }, other);
      if (to === 'DRAFT') return;
      await go1(n, 'submit', undefined, T);
      if (to === 'PENDING_APPROVAL') return;
      await go1(n, 'approve', undefined, B);
      if (to === 'SENT') await go1(n, 'send', {}, T);
    };
    await up(1, from);
    return { label: `② ${k}`, how: '재조회 뒤', path, kind: `견적 ${name}`, type, shows: url ? null : '개정 2', who, mine: MINE, reread: path,
      read: async () => { const items = (await B.get(`${path}/revisions`)).body.items, out = []; for (const x of items) { const d = await rev(B, q.id, x.revisionNo); out.push([x.revisionNo, d.status, d.version, d.lines.map((l) => [l.quantity, l.unitPrice])]); } return out.sort((a, b) => a[0] - b[0]); },
      open: async (p) => { await go(p, url ? url(o) : `/quotes/${q.id}`); await doAction(p, url ? 'acceptLatestQuotation' : v, name); await dialog(p).waitFor(); if (reason) await dialog(p).locator('textarea').first().fill(MINE); await fill?.(p); },
      save: sel ? press(sel) : press(`[data-action="confirm-${v}"]`),
      other: async () => { if (!['SENT', 'WITHDRAWN'].includes(from)) await go1(1, 'withdraw', { reason: 'QA7' }, other); await other.must('POST', `${path}/actions/revise`, { fromRevisionNo: 1, reason: 'QA7' }, (await B.get(path)).body.version); await up(2, from); return [200]; } };
  };
  const CONFIRM = {
    '승인 요청': verb({ verb: 'submit', label: '승인 요청', from: 'DRAFT', type: 'b' }),
    승인: verb({ verb: 'approve', label: '승인', from: 'PENDING_APPROVAL', who: 'A-MGR', type: 'b' }),
    반려: verb({ verb: 'reject', label: '반려', from: 'PENDING_APPROVAL', who: 'A-MGR', reason: true }),
    철회: verb({ verb: 'withdraw', label: '철회', from: 'DRAFT', reason: true }),
    '거절 기록': verb({ verb: 'decline', label: '거절 기록', from: 'SENT', reason: true }),
    '개정 작성': verb({ verb: 'revise', label: '개정 작성', from: 'WITHDRAWN', reason: true }),
    // 새 개정까지 발송됐을 때만 위험하다. 수락 시각은 비우면 막힐 수 있어 지금으로 채운다
    // 발송된 개정은 고칠 수 없어 ①(같은 개정 저장)을 만들 수 없다. 그래서 두 수락 창 모두 ②의 순서로 본다
    ...Object.fromEntries([['수락 기록', null], ['수락 기록(영업기회)', (o) => `/opportunities/${o.id}`]].map(([k, url]) => [k, verb({ verb: 'accept', url, label: '고객 수락 기록', from: 'SENT', sel: '[role=dialog] button[type="submit"]', fill: async (p) => { await dialog(p).getByText('이메일', { exact: true }).first().click(); await dialog(p).getByLabel('증빙 참조').fill('QA7-EVID'); const c = dialog(p).locator('select[name="contactId"]'); if (await c.count()) await c.selectOption(acc.con); await sleep(60500 - (Date.now() % 60000)); /* 발송과 같은 분이면 화면이 '발송 시각 이후' 검증으로 막는다(31092e0 1회째) */ const at = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16), f = dialog(p).getByLabel('실제 수락 시각').first(); if (!(await f.inputValue().catch(() => 'x'))) await f.fill(at); } })])),
  };
  await r.part('10-확인창', async () => run(await build(pick(CONFIRM))));

  /** 나머지 폼의 ①. 이름은 PM의 후보 목록(2026-12-28)을 따른다 */
  const A1 = await r.api('A-ADM1'), O = await r.api('A-OPS');
  const save = press('[role=dialog] button[type="submit"]');
  const patchBy = (c, path, body) => async () => { const x = await c.patch(path, body, (await c.get(path)).body.version); return [x.status, x.etag]; };
  const FORMS = {
    '기업 설정': async (k) => { const old = (await A1.get('/admin/company')).body.name, read = async () => { const b = (await A1.get('/admin/company')).body; return { version: b.version, 값: b.name }; }; return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path: '/admin/company', mine: MINE, read, open: async (p) => { await go(p, '/admin/company'); await p.getByLabel('기업명').fill(MINE); }, save: press(S.saveCompany), other: patchBy(A1, '/admin/company', { name: THEIRS }), after: patchBy(A1, '/admin/company', { name: old }) }; }, // 끝나면 이름을 되돌린다
    '코드 수정': async (k) => {
      const set = (await A1.get('/admin/code-sets')).body.items.find((x) => /LEAD_SOURCE|INDUSTRY|SOURCE/.test(x.code ?? '')) ?? (await A1.get('/admin/code-sets')).body.items[0], name = `QA7A 15v코드 ${tag}`;
      const val = await A1.must('POST', `/admin/code-sets/${set.id}/values`, { code: `QA7V_${tag.toUpperCase()}`, label: name, sortOrder: 901 }), path = `/admin/code-sets/${set.id}/values/${val.id}`;
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, reread: `/admin/code-sets/${set.id}/values`, mine: MINE, read: async () => { const b = (await A1.get(path)).body; return { version: b.version, 값: b.label }; }, open: async (p) => { await go(p, `/admin/codes?set=${encodeURIComponent(set.code)}`); await p.getByRole('button', { name: `코드 편집: ${name}` }).first().click(); await dialog(p).getByLabel('표시명').first().fill(MINE); }, save, other: patchBy(A1, path, { label: THEIRS }) };
    },
    'ERP 매핑': async (k) => {
      const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id, code = `Q15V-${tag}`, id = (await A1.must('POST', '/products', { code, name: 'QA7A-15v 품목', type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true })).id, put = async (v, n) => { const x = await O.put(`/integration/mappings/PRODUCT/${id}`, { erpId: v }, n); return [x.status, x.etag]; };
      await put(`ERP-I-0-${tag}`, 0);
      const mine = `ERP-I-A-${tag}`;
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-OPS2', path: `/integration/mappings/PRODUCT/${id}`, reread: '/integration/mappings', mine, read: async () => sql(`SELECT external_id, version FROM external_ref WHERE entity_id = ${lit(id)}`), open: async (p) => { await go(p, `/admin/erp-mapping?target=PRODUCT&q=${code}`); await p.locator('tbody tr').first().locator('button, a').first().click(); await dialog(p).getByLabel('대상 Item').fill(mine); }, save, other: () => put(`ERP-I-B-${tag}`, 1) };
    },
    'ERP 재시도': async (k) => { // B도 재시도하고, 매핑이 없어 다시 조치 필요가 될 때까지 기다린다: 상태는 같고 버전만 오른다
      const R1 = await r.api('A-REP1'), a = (await R1.must('POST', '/accounts', { name: `QA7A-15v ERP고객 ${tag}` })).id, con = (await R1.must('POST', '/contacts', { accountId: a, name: '담당' })).id, q = await wonQuote(R1, B, a, con, `QA7A-15v ERP ${tag}`, D['p:A']);
      const wait = async (min) => { for (let i = 0; i < 60; i++) { const it = (await R1.get(`/quotations/${q}`)).body.integration; if (it?.requestId) { const x = (await O.get(`/integration/requests/${it.requestId}`)).body; if (x.status === 'ACTION_REQUIRED' && x.version > min) return x; } await sleep(500); } throw new Error('연동 요청이 조치 필요가 되지 않음'); };
      const x = await wait(0), path = `/integration/requests/${x.id}`;
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-OPS2', path, mine: MINE, read: async () => { const b = (await O.get(path)).body; return { version: b.version, 상태: b.status }; }, open: async (p) => { await go(p, `/admin/integrations?request=${x.id}`); await p.locator('[data-action="retry"]').first().click(); await dialog(p).locator('textarea, input[type="text"]').first().fill(MINE); }, save: press('[data-action="confirm-retry"]'), other: async () => { const y = await O.post(`${path}/actions/retry`, { reason: 'QA7' }, x.version); await wait(x.version); return [y.status, y.etag]; } };
    },
    // 앞으로: A가 셋째 단계로 가려는 사이 B가 둘째로 옮긴다. 역행: 셋째에서 A가 첫째로 되돌리는 사유를 적는 사이 B가 둘째로 되돌린다(시드의 진행 단계가 셋뿐이다)
    ...Object.fromEntries([['단계 변경', false], ['단계 역행', true]].map(([k, back]) => [k, async () => {
      const o = await mkOpp(B, acc.id, `QA7A-15v 단계 ${tag}`, { primaryContactId: acc.con, ownerUserId: u }), path = `/opportunities/${o.id}`, st = (await B.get('/pipeline-stages')).body.items.filter((x) => (x.category ? x.category === 'OPEN' : !['WON', 'LOST'].includes(x.stageKey)) && x.isActive !== false), now = (await B.get(path)).body.stage?.id, i = st.findIndex((x) => x.id === now), move = async (s, reason) => act(B, path, 'change-stage', { stageId: s.id, ...(reason ? { reason } : {}) }), [b, a] = back ? [st[i + 1], st[i]] : [st[i + 1], st[i + 2]];
      if (!a || !b) throw new Error('진행 단계가 모자라다');
      if (back) { const y = await move(st[i + 2]); if (y.status !== 200) throw new Error(`단계 이동 ${y.status} ${y.code}`); }
      return { label: k, how: '재조회 뒤', kind: k, type: back ? 'a' : 'b', shows: b.label, path, mine: back ? MINE : a.label, read: async () => { const d = (await B.get(path)).body; return { version: d.version, 단계: d.stage?.label }; }, open: async (p) => { await go(p, path); await p.locator(`button[data-stage-id="${a.id}"]`).first().click(); await p.locator('[data-action="move-confirm"]').waitFor(); if (back) await dialog(p).locator('textarea').first().fill(MINE); }, save: press('[data-action="move-confirm"]'), other: async () => { const x = await move(b, back && 'QA7'); return [x.status, x.etag]; } };
    }])),
    // 창에서 적용한 뒤 임시 저장까지가 A의 저장이다. B는 같은 개정의 수량·단가·설명을 바꾼다
    '품목 설명': async (k) => {
      const o = await mkOpp(B, acc.id, `QA7A-15v 설명 ${tag}`, { primaryContactId: acc.con, ownerUserId: u }), q = await mkQuote(B, o.id, D['p:A'], acc.con), path = `/quotations/${q.id}`;
      return { label: k, how: '재조회 뒤', kind: k, path, mine: MINE, read: async () => { const d = await rev(B, q.id); return { version: d.version, 행: d.lines.map((l) => [l.quantity, l.unitPrice, l.description]) }; }, open: async (p) => { await go(p, `/quotes/${q.id}`); await p.locator('[data-focus-key="line-menu-0"]').click(); await p.getByRole('menuitem', { name: '설명 편집' }).click(); await dialog(p).getByLabel('설명', { exact: true }).fill(MINE); }, save: async (p) => { const b = p.locator('[data-action="apply-description"]'); if (await b.count()) await b.click({ timeout: 4000 }); await p.locator(S.saveLines).first().click({ timeout: 4000 }); }, other: async () => { const x = await B.put(`${path}/revisions/1/lines`, { lines: [{ ...line(D['p:A'], '77'), unitPrice: '2000', description: THEIRS }] }, (await rev(B, q.id)).version); return [x.status, x.etag]; } };
    },
    // A는 상품의 명칭과 단계의 표시명을, B는 기준가와 견적 발송 가능 여부를 바꾼다. 리뷰에서 재현된 결함은 B의 값이 옛 값으로 돌아가는 것이다(PM 정정 2026-12-28)
    '상품 수정': async (k) => {
      const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id, path = `/products/${(await A1.must('POST', '/products', { code: `Q15VP-${tag}`, name: 'QA7A-15v 합치기', type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true })).id}`;
      return { label: k, how: '바로', kind: k, who: 'A-ADM2', path, mine: MINE, merge: { 칸: 'name', B칸: 'basePrice', want: (v) => v === MINE }, read: async () => { const b = (await A1.get(path)).body; return { version: b.version, 값: Object.fromEntries(['code', 'name', 'type', 'uomId', 'basePrice', 'isSellable', 'defaultTaxRateId', 'isActive'].map((f) => [f, b[f] ?? null])) }; }, open: async (p) => { await go(p, path); await doAction(p, 'update', '수정'); await dialog(p).getByLabel('명칭').first().fill(MINE); }, save, other: patchBy(A1, path, { basePrice: '2345.0000' }) };
    },
    '단계 수정': async (k) => { // 버전은 파이프라인 전체에 하나다. 새 단계를 만들어 쓰고 끝나면 비활성으로 돌린다
      const all = async () => (await A1.get('/admin/pipeline')).body, name = `QA7A 15v단계 ${tag}`, mine = `${MINE} ${tag}`;
      await A1.must('POST', '/admin/pipeline/stages', { label: name, allowsQuoteSend: false }, (await all()).version);
      const id = (await all()).stages.find((x) => x.label === name).id, path = `/admin/pipeline/stages/${id}`;
      return { label: k, how: '바로', kind: k, who: 'A-ADM2', path, mine, merge: { 칸: 'label', B칸: 'allowsQuoteSend', want: (v) => v === mine }, read: async () => { const b = await all(), s = b.stages.find((x) => x.id === id); return { version: b.version, 값: Object.fromEntries(['label', 'allowsQuoteSend', 'isActive', 'stageKey'].map((f) => [f, s[f] ?? null])) }; }, open: async (p) => { await go(p, '/admin/pipeline'); await p.locator(`tr[data-row-id="${id}"] [data-action="update"]`).click(); await dialog(p).getByLabel('표시명').first().fill(mine); }, save, other: async () => { const x = await A1.patch(path, { allowsQuoteSend: true }, (await all()).version); return [x.status, x.etag]; }, after: async () => A1.post(`${path}/actions/deactivate`, {}, (await all()).version) };
    },
    'Lead 단계 이동': async (k) => {
      const path = `/leads/${(await mkLead(B, `QA7A-15v 리드 ${tag}`, { ownerUserId: u })).id}`;
      return { label: k, how: '재조회 뒤', kind: k, path, mine: '(입력 없음)', type: 'b', shows: `${THEIRS} ${tag}`, once: true, read: async () => { const d = (await B.get(path)).body; return { version: d.version, 상태: d.status, 회사명: d.companyName }; }, open: async (p) => { await go(p, path); await p.locator('button[data-stage-id="CONTACTING"]').first().click(); await p.locator('[data-action="move-confirm"]').waitFor(); }, save: press('[data-action="move-confirm"]'), other: patchBy(B, path, { companyName: `${THEIRS} ${tag}` }) };
    },
    // 위의 '단계 역행'은 B가 단계를 옮긴 경우, 이것은 B가 다른 칸(기회명)을 저장한 경우다
    '단계 역행(저장)': async (k) => {
      const c = await FORMS['단계 역행'](k);
      return { ...c, label: k, kind: k, inDialog: true, once: true, read: async () => { const d = (await B.get(c.path)).body; return { version: d.version, 단계: d.stage?.label, 기회명: d.name }; }, other: patchBy(B, c.path, { name: `${THEIRS} ${tag}` }) };
    },
    ...Object.fromEntries([['담당자 비활성화', 'deactivate', '비활성화'], ['담당자 재활성', 'reactivate', '재활성']].map(([k, v, label]) => [k, async () => {
      const path = `/contacts/${(await B.must('POST', '/contacts', { accountId: acc.id, name: `QA7A-15v ${k} ${tag}`, ownerUserId: u })).id}`, on = v === 'reactivate', who = on ? 'A-MGR' : undefined /* 영업 담당자는 재활성할 수 없다 */, go1 = async (a) => { const x = await act(B, path, a, { reason: 'QA7' }); // 재활성은 관리자에게도 권한이 없어 같은 매니저의 두 세션으로 본다
      if (x.status !== 200) throw new Error(`${a} ${x.status} ${x.code}`); return x; };
      if (on) await go1('deactivate');
      return { label: k, on, how: '재조회 뒤', kind: k, who, path, mine: MINE, read: async () => { const d = (await B.get(path)).body; return { version: d.version, 상태: d.status, 직책: d.jobTitle }; }, open: async (p) => { await go(p, path); await doAction(p, v, label); await dialog(p).getByLabel(/^사유/).first().fill(MINE); }, save: press(`[data-action="${v}-confirm"]`), other: on ? async () => { await go1('reactivate'); const x = await go1('deactivate'); return [x.status, x.etag]; } : patchBy(B, path, { jobTitle: THEIRS }) };
    }])),
    '사용자 비활성 이관': async (k) => {
      const x = await A1.must('POST', '/admin/users', { email: `q15v-${tag}@example.invalid`, displayName: `QA7A 15v이관 ${tag}`, password: env.QA_FIRST_PASSWORD, roles: ['SALES_REP'] }), path = `/admin/users/${x.id}`;
      await mkLead(B, `QA7A-15v 이관리드 ${tag}`, { ownerUserId: x.id });
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, mine: D['u:A-REP2'], read: async () => { const d = (await A1.get(path)).body; return { version: d.version, 상태: d.status, 이름: d.displayName }; }, open: async (p) => { await go(p, `/admin/users?user=${x.id}`); await doAction(p, 'deactivate', '비활성'); await p.locator('[data-action="toggle-confirm"]').click(); const s = dialog(p).locator('select[name="transferToUserId"]'); await s.locator(`option[value="${D['u:A-REP2']}"]`).waitFor({ state: 'attached', timeout: 10000 }); await s.selectOption(D['u:A-REP2']); }, save, other: patchBy(A1, path, { displayName: `QA7A 15v바뀜 ${tag}` }) };
    },
  };
  await r.part('10-폼', async () => run(await build(pick(FORMS))));

  // ---- 31092e0에서 시험하지 못한 폼과 확인 창(보고서 S-7). 31092e0의 화면 코드를 읽고 썼다
  /** 이름을 바꾸는 B의 저장. 확인 창은 뒤 화면에 새 이름이 보여야 한다 */
  const NEW = `${THEIRS} ${tag}`;
  const good = (x, what) => { if (x.status !== 200) throw new Error(`${what} ${x.status} ${x.code}`); return x; };
  const st = (x) => [x.status, x.etag];
  const name1 = (at) => (p) => dialog(p).locator(`[name="${at}"]`).first();
  const confirm = (a) => press(`[data-action="${a}"]`);
  const user = async (k) => (await A1.must('POST', '/admin/users', { email: `q15vm-${k}-${tag}@example.invalid`, displayName: `QA7A 15v사용자 ${k} ${tag}`, password: env.QA_FIRST_PASSWORD, roles: ['SALES_REP'] })).id;
  const newRole = async (k) => (await A1.must('POST', '/admin/roles', { name: `QA7A 15v역할 ${k} ${tag}`, sourceRoleId: (await roleByCode(A1, 'SALES_REP')).id })).id;
  const mk = { // 상세 화면이 있는 것 → [요청 경로, 이름 칸(요청)]
    고객사: async (n) => [`/accounts/${(await B.must('POST', '/accounts', { name: n, ownerUserId: u })).id}`, 'name'],
    담당자: async (n) => [`/contacts/${(await B.must('POST', '/contacts', { accountId: acc.id, name: n, ownerUserId: u })).id}`, 'name'],
    Lead: async (n) => [`/leads/${(await mkLead(B, n, { ownerUserId: u })).id}`, 'companyName'],
    영업기회: async (n) => [`/opportunities/${(await mkOpp(B, acc.id, n, { primaryContactId: acc.con, ownerUserId: u })).id}`, 'name'],
    Task: async (n) => [`/tasks/${(await mkTask(B, n, { ownerUserId: u })).id}`, 'title'],
  };
  const url = (path) => (path.startsWith('/tasks/') ? `/tasks?task=${path.slice(7)}` : path);
  const state = (c, path, key) => async () => { const d = (await c.get(path)).body; return { version: d.version, 상태: d.status ?? d.isActive, 이름: d[key], 소유자: d.owner?.id, 기한: d.dueDate }; };
  /** 상세에서 여는 창 하나. B는 이름을 바꾼다. fill이 있으면 (a) 적는 창, 없으면 (b) 확인 창 */
  const layer = (kind, action, label, { who, fill, sel, mine = MINE, before, other, press: hit = (p) => doAction(p, action, label) } = {}) => async (k) => {
    const [path, key] = await mk[kind](`QA7A-15v ${k} ${tag}`);
    await before?.(path);
    return { label: k, how: '재조회 뒤', kind: k, who, path, type: fill ? 'a' : 'b', on: !!other, shows: other ? null : NEW, mine: fill ? mine : '(입력 없음)', read: state(B, path, key), open: async (p) => { await go(p, url(path)); await hit(p); await (sel ? p.locator(`[data-action="${sel}"]`) : dialog(p).locator('button[type="submit"]').first()).waitFor(); await fill?.(p); }, save: sel ? confirm(sel) : save, other: other ? () => other(path) : patchBy(B, path, { [key]: NEW }) };
  };
  const heir = D['u:A-REP2'];
  const toHeir = async (p) => { const s = name1('ownerUserId')(p); await s.locator(`option[value="${heir}"]`).waitFor({ state: 'attached', timeout: 10000 }); await s.selectOption(heir); };
  const transfer = (kind) => layer(kind, 'transfer', '소유자 이관', { who: 'A-MGR', mine: heir, fill: toHeir }); // 이관은 영업 관리자만 할 수 있어 같은 사람의 두 세션으로 본다
  const reason = (sel, code) => async (p) => { if (sel) { const s = name1(sel)(p); await s.locator(`option[value="${code}"]`).waitFor({ state: 'attached', timeout: 10000 }); await s.selectOption(code); } await dialog(p).locator('textarea').first().fill(MINE); };
  const [disq, loss] = [await codeOf(B, 'DISQUALIFY_REASON'), await codeOf(B, 'LOSS_REASON')];
  /** 끝난 건을 재개하는 창: 끝난 건은 고칠 수 없어 B가 재개했다가 다시 끝낸다. 상태는 같고 버전만 오른다 */
  const again = (close) => async (path) => { good(await act(B, path, 'reopen', { reason: 'QA7' }), '재개'); await close(path); return [200, (await B.get(path)).etag]; };
  const endLead = async (path) => good(await act(B, path, 'disqualify', { reasonCode: disq }), '부적격'), endOpp = async (path) => good(await act(B, path, 'lose', { lossReasonCode: loss }), '실패 처리');
  /** 관리 화면의 켜고 끄는 확인 창. on=true면 꺼진 것을 켠다: B는 켰다가 다시 끈다(보이는 새 값이 없어 요청이 없으면 사람이 본다) */
  const toggle = (on, { who = 'A-ADM2', path, reread, get, open, sel, rename, flip }) => async (k) => {
    if (on) await flip(false);
    return { label: k, how: '재조회 뒤', kind: k, who, path, reread, type: 'b', on, shows: on ? null : NEW, mine: '(입력 없음)', read: get, open, save: confirm(sel), other: on ? async () => { await flip(true); await flip(false); return [200]; } : async () => st(good(await rename(), 'B의 저장')) };
  };
  const pair = (off, onName, make) => ({ [off]: async (k) => (await make(k, false))(k), [onName]: async (k) => (await make(k, true))(k) });
  const MORE = {
    ...Object.fromEntries([['담당자 수정', '담당자', 'name'], ['Lead 수정', 'Lead', 'companyName']].map(([k, kind, f]) => [k, layer(kind, 'update', '수정', { fill: (p) => name1(f)(p).fill(MINE) })])),
    '활동 수정': async (k) => { const acc = await B.must('POST', '/accounts', { name: `QA7A-15v 활동 고객 ${Date.now().toString(36)}${k.length}`, ownerUserId: u, duplicateOverrideReason: 'QA 시험 자료' }), n = await mkNote(T, `QA7A-15v ${k}`, { accountId: acc.id }), path = `/activities/${n.id}`; return { label: k, how: '재조회 뒤', kind: k, reread: '/activities', path, mine: MINE, read: async () => { const d = (await B.get(path)).body; return { version: d.version, 내용: d.body }; }, open: async (p) => { await go(p, `/accounts/${acc.id}?tab=activity`); await p.locator(`[data-activity-open="${n.id}"]`).first().click(); await p.locator('[data-action="edit-activity"]').click(); await name1('body')(p).fill(MINE); }, save, other: patchBy(B, path, { body: THEIRS }) }; },
    '사용자 이름': async (k) => { const path = `/admin/users/${await user('n')}`; return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, mine: MINE, read: state(A1, path, 'displayName'), open: async (p) => { await go(p, `/admin/users?user=${path.split('/').pop()}`); await doAction(p, 'update', '이름 수정'); await name1('displayName')(p).fill(MINE); }, save, other: patchBy(A1, path, { displayName: NEW }) }; },
    '사용자 역할': async (k) => { const id = await user('r'), path = `/admin/users/${id}`; return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, mine: '(체크)', read: async () => { const d = (await A1.get(path)).body; return { version: d.version, 역할: [...d.roles].sort() }; }, open: async (p) => { await go(p, `/admin/users?user=${id}`); await doAction(p, 'assign-roles', '역할 변경'); await dialog(p).locator('[data-role="INTEGRATION_OPERATOR"] input').check(); }, save, other: async () => st(await setRoles(A1, id, ['SALES_REP', 'SALES_MANAGER'])) }; },
    '역할 권한 편집표': async (k) => { const id = await newRole('표'), path = `/admin/roles/${id}`, full = grantsOf(await role(A1, id)), X = 'contact.deactivate', Y = 'account.archive'; return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, mine: '(선택)', read: async () => { const d = await role(A1, id), g = grantsOf(d); return { version: d.version, [X]: g[X] ?? '', [Y]: g[Y] ?? '' }; }, open: async (p) => { await go(p, `/admin/roles?role=${id}`); await p.locator(S.permSelect(X)).selectOption(''); }, save: press(S.savePerms), other: async () => st(await setGrants(A1, id, { ...full, [Y]: undefined })) }; },
    '고객사 이관': transfer('고객사'), '담당자 이관': transfer('담당자'), 'Lead 이관': transfer('Lead'), '영업기회 이관': transfer('영업기회'),
    'Lead 전환': layer('Lead', 'convert', '전환', { before: async (path) => { for (const v of ['start-contact', 'qualify']) good(await act(B, path, v), v); }, fill: (p) => name1('contactName')(p).fill(MINE) }),
    'Lead 부적격 처리': layer('Lead', 'disqualify', '부적격 처리', { fill: reason('reasonId', disq) }),
    'Lead 재개': layer('Lead', 'reopen', '재개', { who: 'A-MGR', before: endLead, fill: reason(), other: again(endLead) }),
    '영업기회 실패 처리': layer('영업기회', 'lose', '실패 처리', { fill: reason('lossReasonCode', loss) }),
    '영업기회 재개': layer('영업기회', 'reopen', '재개', { who: 'A-MGR', before: endOpp, fill: reason(), other: again(endOpp) }),
    'Task 재배정': layer('Task', 'reassign', '재배정', { who: 'A-MGR', mine: heir, fill: toHeir }),
    'Task 완료': layer('Task', 'complete', '완료 처리', { sel: 'complete-confirm', press: (p) => dialog(p).locator('[data-action="complete"]').first().click() }) /* 뒤의 목록에도 같은 단추가 있어 서랍 안에서 누른다 */,
    'Task 취소': layer('Task', 'cancel', 'Task 취소', { fill: reason(), sel: 'cancel-confirm' }),
    '고객사 보관': layer('고객사', 'archive', '보관', { sel: 'archive-confirm' }),
    '고객사 재활성화': async (k) => { // 재활성화는 운영 관리자만 할 수 있다. 보관된 고객은 고칠 수 없어 B가 켰다가 다시 보관한다
      const [path, key] = await mk.고객사(`QA7A-15v ${k} ${tag}`), to = async (v) => good(await act(A1, path, v), v);
      await to('archive');
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, type: 'b', on: true, shows: null, mine: '(입력 없음)', read: state(A1, path, key), open: async (p) => { await go(p, path); await doAction(p, 'reactivate', '재활성화'); await dialog(p).waitFor(); }, save: confirm('reactivate-confirm'), other: async () => { await to('reactivate'); return st(await to('archive')); } };
    },
    ...pair('상품 비활성', '상품 활성', async (k, on) => { const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id, path = `/products/${(await A1.must('POST', '/products', { code: `Q15VT${on ? 1 : 0}-${tag}`, name: `QA7A-15v ${k}`, type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true })).id}`; return toggle(on, { path, get: state(A1, path, 'name'), sel: 'toggle-confirm', flip: async (v) => good(await act(A1, path, v ? 'activate' : 'deactivate'), '전환'), rename: async () => A1.patch(path, { name: NEW }, (await A1.get(path)).body.version), open: async (p) => { await go(p, path); await doAction(p, on ? 'activate' : 'deactivate', on ? '활성으로 전환' : '비활성'); await dialog(p).waitFor(); } }); }),
    ...pair('진행 단계 비활성', '진행 단계 재활성', async (k, on) => { // 버전은 파이프라인 전체에 하나라 읽을 때 뺀다(함께 도는 다른 단계의 저장이 버전을 올린다)
      const all = async () => (await A1.get('/admin/pipeline')).body, n = `QA7A 15v토글 ${on ? 1 : 0} ${tag}`;
      await A1.must('POST', '/admin/pipeline/stages', { label: n, allowsQuoteSend: false }, (await all()).version);
      const id = (await all()).stages.find((x) => x.label === n).id, path = `/admin/pipeline/stages/${id}`, flip = async (v) => good(await A1.post(`${path}/actions/${v ? 'reactivate' : 'deactivate'}`, {}, (await all()).version), '전환');
      const made = toggle(on, { path, reread: '/admin/pipeline', get: async () => { const s = (await all()).stages.find((x) => x.id === id); return { 이름: s.label, 켜짐: s.isActive }; }, sel: 'toggle-confirm', flip, rename: async () => A1.patch(path, { label: NEW }, (await all()).version), open: async (p) => { await go(p, '/admin/pipeline'); await p.locator(`tr[data-row-id="${id}"] [data-action="${on ? 'reactivate' : 'deactivate'}"]`).click(); await dialog(p).waitFor(); } });
      return async (x) => ({ ...(await made(x)), after: async () => { if ((await all()).stages.find((s) => s.id === id).isActive) await flip(false); } });
    }),
    ...pair('역할 비활성화', '역할 재활성화', async (k, on) => { const id = await newRole(on ? '켬' : '끔'), path = `/admin/roles/${id}`; return toggle(on, { path, get: async () => { const d = await role(A1, id); return { version: d.version, 이름: d.name, 켜짐: d.isActive }; }, sel: 'role-action-confirm', flip: async (v) => good(await act(A1, path, v ? 'reactivate' : 'deactivate'), '전환'), rename: async () => A1.patch(path, { name: NEW }, (await role(A1, id)).version), open: async (p) => { await go(p, `/admin/roles?role=${id}`); await doAction(p, on ? 'reactivate' : 'deactivate', on ? '재활성화' : '비활성화'); await dialog(p).waitFor(); } }); }),
    '역할 기본값 복원': async (k) => { // 새 역할에는 기본값이 없고 A-ADM2는 영업 담당자 역할을 가져 막히므로 영업 관리자 역할로 본다. 끝나면 처음 권한으로 되돌린다
      const { id } = await roleByCode(A1, 'SALES_MANAGER'), path = `/admin/roles/${id}`, full = grantsOf(await role(A1, id)), X = 'account.archive', Y = 'contact.deactivate';
      if (!full[X] || !full[Y]) throw new Error('영업 관리자 역할의 권한이 시드와 다르다');
      const after = () => setGrants(A1, id, full);
      await setGrants(A1, id, { ...full, [X]: undefined });
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-ADM2', path, type: 'b', shows: null, sees: async (p) => (await p.locator(S.permSelect(Y)).inputValue()) === '', mine: '(입력 없음)', read: async () => { const d = await role(A1, id), g = grantsOf(d); return { version: d.version, [X]: g[X] ?? '', [Y]: g[Y] ?? '' }; }, open: async (p) => { await go(p, `/admin/roles?role=${id}`); await p.locator(S.permSelect(Y)).waitFor(); await doAction(p, 'restore-defaults', '기본값 복원'); await dialog(p).waitFor(); }, save: confirm('role-action-confirm'), other: async () => st(await setGrants(A1, id, { ...full, [X]: undefined, [Y]: undefined })), after };
    },
    ...pair('공통 코드 끄기', '공통 코드 켜기', async (k, on) => { const sets = (await A1.get('/admin/code-sets')).body.items, set = sets.find((x) => /LEAD_SOURCE|INDUSTRY|SOURCE/.test(x.code ?? '')) ?? sets[0], n = `QA7A 15v토글코드 ${on ? 1 : 0} ${tag}`, path = `/admin/code-sets/${set.id}/values/${(await A1.must('POST', `/admin/code-sets/${set.id}/values`, { code: `QA7VT${on ? 1 : 0}_${tag.toUpperCase()}`, label: n, sortOrder: 902 })).id}`; return toggle(on, { path, reread: `/admin/code-sets/${set.id}/values`, get: state(A1, path, 'label'), sel: 'toggle-confirm', flip: async (v) => good(await act(A1, path, v ? 'activate' : 'deactivate'), '전환'), rename: async () => A1.patch(path, { label: NEW }, (await A1.get(path)).body.version), open: async (p) => { await go(p, `/admin/codes?set=${encodeURIComponent(set.code)}`); await p.getByRole('button', { name: `코드 편집: ${n}` }).first().click(); await dialog(p).locator(`[data-slot="code-actions"] [data-action="${on ? 'activate' : 'deactivate'}"]`).click(); await p.locator('[data-action="toggle-confirm"]').waitFor(); } }); }),
    ...pair('사용자 비활성', '사용자 재활성', async (k, on) => { const id = await user(on ? 'on' : 'off'), path = `/admin/users/${id}`; return toggle(on, { path, get: state(A1, path, 'displayName'), sel: 'toggle-confirm', flip: async (v) => good(await setActive(A1, id, v), '전환'), rename: async () => A1.patch(path, { displayName: NEW }, (await A1.get(path)).body.version), open: async (p) => { await go(p, `/admin/users?user=${id}`); await doAction(p, on ? 'reactivate' : 'deactivate', on ? '재활성' : '비활성'); await p.locator('[data-action="toggle-confirm"]').waitFor(); } }); }),
    '단계 역행(Kanban)': async (k) => {
      const n = `QA7A-15v 칸반 ${tag}`, o = await mkOpp(B, acc.id, n, { primaryContactId: acc.con, ownerUserId: u }), path = `/opportunities/${o.id}`, all = (await B.get('/pipeline-stages')).body.items.filter((x) => (x.category ? x.category === 'OPEN' : !['WON', 'LOST'].includes(x.stageKey)) && x.isActive !== false), i = all.findIndex((x) => x.id === o.stage?.id), a = all[Math.max(i, 0)], up = all[Math.max(i, 0) + 1];
      good(await act(B, path, 'change-stage', { stageId: up.id }), '단계 이동');
      return { label: k, how: '재조회 뒤', kind: k, inDialog: true, once: true, path, reread: '/opportunities', mine: MINE, read: async () => { const d = (await B.get(path)).body; return { version: d.version, 단계: d.stage?.label, 기회명: d.name }; }, open: async (p) => { await go(p, `/opportunities?view=kanban&q=${encodeURIComponent(n)}`); await p.locator(`[data-focus-key="card-menu-${o.id}"]`).click(); await p.getByRole('menuitem', { name: `'${a.label}'(으)로 이동` }).click(); await p.locator('[data-action="move-confirm"]').waitFor(); await dialog(p).locator('textarea').first().fill(MINE); }, save: confirm('move-confirm'), other: patchBy(B, path, { name: `${n} B` }) }; // 검색 조건에 계속 걸리는 이름으로 바꾼다
    },
    '연동 요청 고객 매핑': async (k) => { // 상품 매핑이 없어 조치 필요로 남고, 고객은 이미 매핑돼 있어 '매핑 정정'이 된다
      const uom = (await A1.get('/lookups/units-of-measure')).body.items.find((x) => x.code === 'EA').id, pid = (await A1.must('POST', '/products', { code: `Q15VC-${tag}`, name: 'QA7A-15v 매핑 없음', type: 'GOODS', uomId: uom, basePrice: '1000.0000', isSellable: true })).id, q = await actionRequired(await r.api('A-REP1'), B, O, `QA7A-15v 고객매핑 ${tag}`, pid, `ERP-C-0-${tag}`), path = `/integration/requests/${q.id}`, mine = `ERP-C-A-${tag}`;
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-OPS2', path, mine, read: async () => [sql(`SELECT external_id, version FROM external_ref WHERE entity_id = ${lit(q.accountId)}`), (await O.get(path)).body.version], open: async (p) => { await go(p, `/admin/integrations?request=${q.id}`); await p.locator('[data-action="map-customer"]').first().click(); await name1('erpCustomerId')(p).fill(mine); }, save, other: async () => st(await O.put(`${path}/mappings`, { customer: { erpCustomerId: `ERP-C-B-${tag}` } }, (await O.get(path)).body.version)) };
    },
    'ERP 매핑 점검 고객': async (k) => {
      const n = `QA7A-15v 점검고객 ${tag}`, { id } = await B.must('POST', '/accounts', { name: n, ownerUserId: u }), path = `/integration/mappings/CUSTOMER/${id}`, put = async (v, ver) => O.put(path, { erpId: v }, ver), mine = `ERP-C-MA-${tag}`;
      good(await put(`ERP-C-M0-${tag}`, 0), '매핑 준비');
      return { label: k, how: '재조회 뒤', kind: k, who: 'A-OPS2', path, reread: '/integration/mappings', mine, read: async () => sql(`SELECT external_id, version FROM external_ref WHERE entity_id = ${lit(id)}`), open: async (p) => { await go(p, `/admin/erp-mapping?target=CUSTOMER&q=${encodeURIComponent(n)}`); await p.locator('tbody tr').first().locator('button, a').first().click(); await name1('erpCustomerId')(p).fill(mine); }, save, other: async () => st(await put(`ERP-C-MB-${tag}`, 1)) };
    },
  };
  // 화면을 한꺼번에 열면 메모리가 모자라 10개씩 나눈다. 진행 단계 두 개는 같은 묶음이어도 되도록 버전을 빼고 읽는다
  await r.part('10-더', async () => { const list = pick(MORE); for (let i = 0; i < list.length; i += 10) await run(await build(list.slice(i, i + 10))); });
});
