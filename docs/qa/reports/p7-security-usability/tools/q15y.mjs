// P7-QA-15 보강 2: 조회 권한이 빠질 때(15-7) 수정 중이던 입력이 사라졌다고 알리는가. 화면 6개 × 창 복귀 2회·바로 저장 1회. 회차마다 6개를 한 번에 연다
import { D, aware, go, grantsOf, inputsOf, lost, mkLead, refocus, role, scenario, setGrants, sleep, textOf } from './lib.mjs';
const noRead = (g) => Object.fromEntries(Object.entries(g).filter(([k]) => !/^(opportunity|task|quotation|account|contact|lead|activity|report)[.]/.test(k)));
import { S, TEXT, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'y'].filter(Boolean).join('-');
await scenario('P7-QA-15', '보강: 조회 권한이 빠질 때의 안내', ['N'], async (r) => {
  const A = await r.api('A-ADM1'), id = D['role:Q15'].id, full = grantsOf(await role(A, id)), V = 'QA7A-15 입력값', rows = [], M = await r.api('A-MGR'), u = D['u:Q15-T1'], tag = Date.now().toString(36);
  const acc = (await M.must('POST', '/accounts', { name: `QA7A-15 y고객 ${tag}`, ownerUserId: u })).id, con = (await M.must('POST', '/contacts', { accountId: D['acc:15'].id, name: `QA7A-15 y담당 ${tag}`, ownerUserId: u })).id, led = (await mkLead(M, `QA7A-15 y리드 ${tag}`, { ownerUserId: u })).id;
  const form = (path, label) => async (p) => { await go(p, path); await doAction(p, 'update', '수정'); await dialog(p).getByLabel(label, { exact: true }).fill(V); };
  const W = {
    영업기회: async (p) => { await go(p, `/opportunities/${D['opp:15o']}`); await p.locator(S.update).first().click(); await dialog(p).getByLabel('기회명').fill(V); },
    Task: async (p) => { await go(p, `/tasks?task=${D['task:15']}`); await doAction(p, 'update', '수정'); await dialog(p).getByLabel('제목').fill(V); },
    견적: async (p) => { await go(p, `/quotes/${D['quote:15']}`); await p.locator('input[aria-label*="수량"]').or(p.getByLabel('1행 수량')).first().fill('55'); },
    고객사: form(`/accounts/${acc}`, '표시명'),
    담당자: form(`/contacts/${con}`, '이름'),
    Lead: form(`/leads/${led}`, '회사'),
  };
  for (const [no, how] of ['창 복귀', '창 복귀', '바로 저장'].entries()) await r.part(`403-${no + 1}`, async () => {
    const list = [];
    for (const [name, open] of Object.entries(W)) { const p = await r.page('Q15-T1'); await open(p); list.push({ p, name, how }); }
    try {
      await sleep(16000); // 조회의 신선 시간 15초
      await setGrants(A, id, noRead(full));
      await Promise.all(list.map(async ({ p, name, how }, i) => {
        const t = Date.now(), lineAt = [];
        if (how === '창 복귀') await refocus(p); else await (name === '견적' ? p.locator(S.saveLines) : dialog(p).locator('button[type="submit"]')).first().click({ timeout: 4000 }).catch(() => {});
        while (Date.now() - t < 7000) { if (await p.getByText(TEXT.lost).count()) lineAt.push(Date.now() - t); await sleep(50); }
        const s = await textOf(p), v = await inputsOf(p);
        rows.push({ 화면: name, 방법: how, '권한 없음 안내': s.includes('권한이 없습니다'), '저장되지 않았다는 줄': lineAt.length ? [lineAt[0], lineAt.at(-1)] : null, 입력남음: v.some((x) => x === V || x === '55'), ...(name === '담당자' && how === '창 복귀' ? { 앎: await aware(p, t, 'contacts') } : {}), 응답: p.seen.filter((x) => x.at >= t && x.s >= 400).map((x) => [x.m, x.p.split('?')[0].split('/')[1], x.s]) });
        await r.shot(p, `${name}-${how}-${i}`);
      }));
    } finally { await setGrants(A, id, full); await r.closePages(); }
  });
  const 뺀권한 = lost(full, noRead(full));
  await r.part('403', async () => {
    r.note('뺀 권한(읽기가 들어 있으므로 규칙 ③이 아니라 "비워지고 줄" 규칙으로 본다)', 뺀권한);
    if (!뺀권한.읽기.length) r.blocked('읽기 권한이 빠지지 않아 이 규칙으로 볼 수 없다', 뺀권한);
    rows.sort((a, b) => a.방법.localeCompare(b.방법) || a.화면.localeCompare(b.화면));
    r.file('forbidden.json', rows);
    for (const x of rows) if (x.입력남음 && x.앎 && !x.앎['권한 변경을 앎'] && x.앎['상세 200']) { r.ok(!x.앎['빠진 권한의 값(활동 건수)'], `${x.화면}(${x.방법}): 화면이 권한 변경을 모르고 입력이 남음 - 남은 값은 지금도 읽을 수 있는 것뿐`, x); r.note(`${x.화면}(${x.방법}): 입력이 남음(관찰, PM 결정)`, x); } else r.ok(!x.입력남음 && x['저장되지 않았다는 줄']?.[1] > 6500, `${x.화면}(${x.방법}): 읽기 권한이 빠짐 - 입력이 내려가고 줄이 남아 있음(7초 관찰)`, x); // 잠깐 보였다 사라지는 것은 알린 것이 아니다
  });
});
