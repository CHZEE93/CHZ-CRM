// P7-QA-15의 4단계 새 기준(PM 결정 2026-12-28, f67265a 다음 HEAD부터): 저장이 404·403으로 거절된 뒤 상세를 다시 읽은 결과로 나눈다.
//  ② 상세 200이지만 요약 보기로 줄었음: 창과 옛 내용이 내려가고, 요약 보기 위에 미저장 줄이 계속 보인다. 옛 값이 화면이나 DOM(입력값 포함)에 남으면 FAIL
//     담당자의 상태 변경(비활성화 창에 사유를 적고 바로 누름)도 한다. 고객사 보관 창은 적는 칸이 없어 잃을 입력이 없다
//     고객사·담당자 × 바로 저장 / 창 복귀(입력 고침) / 창 복귀(입력 안 고침: 줄이 없어야 PASS), QA_ROUNDS회(기본 2)
//  ③ 상세가 전체 보기 그대로이고 수정 권한만 빠졌음: 창과 입력이 남고 창 안에 오류. 역할에서 *.update만 빼고 바로 저장(실서버 403)
import { D, act, go, grantsOf, lost, mkLead, pathOf, refocus, role, scenario, setGrants, sleep, textOf } from './lib.mjs';
import { S, TEXT, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 't'].filter(Boolean).join('-');
const V = 'QA7A-15 입력값', HOW = ['바로 저장', '창 복귀(고침)', '창 복귀(안 고침)'], ROUNDS = Number(process.env.QA_ROUNDS ?? 2), WATCH = 7000;
/** 사업자등록번호: 검증 숫자까지 맞춘 열 자리 */
const brn = () => { const n = [...String(100000000 + Math.floor(Math.random() * 899999999))].map(Number), w = [1, 3, 7, 1, 3, 7, 1, 3, 5]; const s = n.reduce((a, d, i) => a + d * w[i], 0) + Math.floor((n[8] * 5) / 10); return n.join('') + ((10 - (s % 10)) % 10); };
/** 화면과 DOM 전체(속성·숨은 글자·입력값)에서 값을 찾는다. 하이픈과 공백은 없애고도 본다. main=true인 값은 본문에서만(셸에 자기 이름이 있다) */
const look = (p, values) => p.evaluate(({ values, lost }) => {
  const WIN = '[role=dialog]:not(.c-user-menu)'; // 사용자 메뉴는 늘 DOM에 있는 셸의 것이고 자기 이름이 들어 있다
  const flat = (s) => s.replace(/[-\s]/g, ''), of = (root) => [root.outerHTML, ...[...root.querySelectorAll('input,textarea,select')].map((e) => e.value)].join('\n');
  const all = of(document.documentElement), page = document.querySelector('main') ?? document.body, main = [of(page), ...[...document.querySelectorAll(WIN)].map(of)].join('\n');
  const shown = getComputedStyle(document.documentElement).display === 'none' ? '' : document.body.innerText;
  return { 요약: !!document.querySelector('[data-access-level="SUMMARY"]'), 창: document.querySelectorAll(WIN).length, 줄: shown.includes(lost), 남은값: Object.entries(values).filter(([, v]) => { const h = v.main ? main : all; return h.includes(v.v) || flat(h).includes(flat(v.v)); }).map(([k]) => k) };
}, { values, lost: TEXT.lost });
await scenario('P7-QA-15', '4단계 새 기준 ②·③', ['N'], async (r) => {
  const M = await r.api('A-MGR'), A = await r.api('A-ADM1'), u = D['u:Q15-T1'], rows = [], three = [];
  const nameOf = async (id) => (await A.get(`/admin/users/${id}`)).body.displayName, me = await nameOf(u), next = await nameOf(D['u:A-REP2']), acc = (await M.get(`/accounts/${D['acc:15'].id}`)).body.name;
  const KIND = {
    고객사: async (tag) => {
      const old = { 등록번호: brn(), 전화: `02-${tag.slice(-4)}-7315`, 웹도메인: `old-${tag}.example.invalid`, 주소: `옛주소 ${tag}`, 상세주소: `옛상세 ${tag}`, 도시: `옛도시${tag}` };
      const x = await M.must('POST', '/accounts', { name: `QA7A-15t 고객사 ${tag}`, ownerUserId: u, registrationNo: old.등록번호, registrationType: 'BRN', jurisdiction: 'KR', phone: old.전화, websiteDomain: old.웹도메인, addresses: [{ type: 'BILLING', line1: old.주소, line2: old.상세주소, city: old.도시, country: 'KR', isDefault: true }] });
      return { path: `/accounts/${x.id}`, label: '표시명', name: x.name, old };
    },
    담당자: async (tag) => {
      const old = { 직책: `옛직책 ${tag}`, 고객사: acc };
      const x = await M.must('POST', '/contacts', { accountId: D['acc:15'].id, name: `QA7A-15t 담당자 ${tag}`, ownerUserId: u, jobTitle: old.직책 });
      return { path: `/contacts/${x.id}`, label: '이름', name: x.name, old };
    },
  };
  for (let n = 1; n <= ROUNDS; n++) await r.part(`②-${n}`, async () => {
    const list = [];
    for (const [i, [how, kind]] of [...HOW.flatMap((h) => Object.keys(KIND).map((k) => [h, k])), [HOW[0], '담당자 비활성화']].entries()) {
      const off = kind === '담당자 비활성화', x = await KIND[off ? '담당자' : kind](`${Date.now().toString().slice(-7)}${i}`), p = await r.page('Q15-T1');
      await go(p, x.path);
      await (off ? doAction(p, 'deactivate', '비활성화') : doAction(p, 'update', '수정')); // 상태 변경 창은 사유를 적는다
      const f = off ? dialog(p).getByLabel(/^사유/).first() : dialog(p).getByLabel(x.label, { exact: true });
      await f.waitFor();
      if (how !== HOW[2]) await f.fill(V);
      const values = { ...Object.fromEntries(Object.entries(x.old).map(([k, v]) => [k, { v }])), '옛 소유자(본문)': { v: me, main: true }, '새 소유자': { v: next }, ...(how === HOW[2] ? {} : { '고친 입력값': { v: V } }) };
      const before = (await look(p, values)).남은값;
      list.push({ ...x, kind, how, p, values, before });
    }
    await sleep(16000); // 조회의 신선 시간 15초
    await Promise.all(list.map(async ({ kind, how, path, name, p, values, before }) => {
      const a = await act(M, path, 'transfer', { ownerUserId: D['u:A-REP2'] });
      if (a.status !== 200) throw new Error(`이관 ${a.status}`);
      const t = Date.now(), seen = [];
      if (how === HOW[0]) await dialog(p).locator('button[type="submit"]').first().click(); else await refocus(p);
      while (Date.now() - t < 2000 + WATCH) { seen.push({ ms: Date.now() - t, ...(await look(p, values)) }); await sleep(100); }
      const sum = seen.filter((s) => s.요약), from = sum[0]?.ms ?? null, line = seen.filter((s) => s.줄).map((s) => s.ms), after = sum.filter((s) => s.ms >= from + 500); // 줄이 그려질 0.5초를 준다
      rows.push({ 회차: n, 화면: kind, 방법: how, '저장 응답': p.seen.filter((x) => x.at >= t && ['PATCH', 'POST'].includes(x.m) && x.p.startsWith(path)).map((x) => [x.s, x.code]), '상세 다시 읽기': p.seen.filter((x) => x.at >= t && x.m === 'GET' && x.p.split('?')[0] === path).map((x) => x.s), '이관 전 DOM에서 찾은 값(대조)': before, '못 찾은 값(대조)': Object.keys(values).filter((k) => !before.includes(k)), '요약 보기가 그려진 ms': from, '요약 보기 뒤 창이 있던 표본': sum.filter((s) => s.창).length, '요약 보기 뒤 DOM에 남은 옛 값': [...new Set(sum.flatMap((s) => s.남은값))], '끝에 남은 값': seen.at(-1).남은값, '줄 ms': line.length ? [line[0], line.at(-1)] : null, '줄이 없던 표본/본 표본(요약 보기 0.5초 뒤부터)': [after.filter((s) => !s.줄).length, after.length], '서버 값 그대로': (await M.get(path)).body.name === name, 주소: pathOf(p) });
      await r.shot(p, `2-${kind}-${how}-${n}`);
    }));
    await r.closePages();
  });
  await r.part('②', async () => {
    rows.sort((a, b) => a.방법.localeCompare(b.방법) || a.화면.localeCompare(b.화면) || a.회차 - b.회차);
    r.file('summary-view.json', rows);
    for (const x of rows) {
      const l = `② ${x.화면} ${x.방법} ${x.회차}회`, [none, all] = x['줄이 없던 표본/본 표본(요약 보기 0.5초 뒤부터)'];
      r.ok(x['요약 보기가 그려진 ms'] !== null && x['요약 보기 뒤 창이 있던 표본'] === 0, `${l}: 요약 보기로 바뀌고 창이 내려감`, x);
      r.eq(x['요약 보기 뒤 DOM에 남은 옛 값'], [], `${l}: 화면과 DOM에 옛 값 없음`);
      r.ok(all > 0 && (x.방법 === HOW[2] ? none === all && !x['줄 ms'] : none === 0), `${l}: 미저장 줄이 ${x.방법 === HOW[2] ? '없음(고친 것이 없다)' : '계속 보임'}`, { '줄 ms': x['줄 ms'], '없던/본 표본': [none, all] });
      r.ok(x['서버 값 그대로'], `${l}: 서버의 값 그대로`);
    }
  });
  // 쓰기만 뺌 → ③. 쓰기와 읽기(활동·보고서)를 함께 뺌 → 전체 보기라도 내용이 비워지고 미저장 줄(PM 결정 2026-12-28). 뺀 권한을 기록하고 그에 따라 판정한다
  for (const [partName, drop] of [['③', /^(account|contact|lead|opportunity|task)[.]update$/], ['③-읽기', /^(account|contact|lead|opportunity|task)[.]update$|^(activity|report)[.]/]]) await r.part(partName, async () => {
    three.length = 0;
    const id = D['role:Q15'].id, full = grantsOf(await role(A, id)), cut = Object.fromEntries(Object.entries(full).filter(([k]) => !drop.test(k))), gone = lost(full, cut), tag = Date.now().toString().slice(-7), list = [], acct = await KIND.고객사(tag), cont = await KIND.담당자(tag);
    const W = {
      고객사: [acct.path, '표시명', null, acct.old], 담당자: [cont.path, '이름', null, cont.old],
      Lead: [`/leads/${(await mkLead(M, `QA7A-15t 리드 ${tag}`, { ownerUserId: u })).id}`, '회사'],
      영업기회: [`/opportunities/${D['opp:15o']}`, '기회명'], Task: [`/tasks/${D['task:15']}`, '제목', `/tasks?task=${D['task:15']}`],
    };
    for (const [name, [path, label, url, old = {}]] of Object.entries(W)) {
      const p = await r.page('Q15-T1');
      await go(p, url ?? path);
      if (name === '영업기회') await p.locator(S.update).first().click(); else await doAction(p, 'update', '수정');
      await dialog(p).getByLabel(label, { exact: name !== '영업기회' && name !== 'Task' }).fill(V);
      list.push({ name, path, p, old });
    }
    const T = await r.api('Q15-T1');
    try {
      await setGrants(A, id, cut);
      await Promise.all(list.map(async ({ name, path, p, old }) => {
        const t = Date.now(), seen = [];
        await dialog(p).locator('button[type="submit"]').first().click();
        while (Date.now() - t < WATCH) { const g = await p.getByRole('dialog').allInnerTexts(); seen.push({ ms: Date.now() - t, 입력: await p.evaluate((v) => [...document.querySelectorAll('[role=dialog] input,[role=dialog] textarea')].some((e) => e.value === v), V), 오류: g.some((s) => /권한이 없습니다|권한이 없어|찾을 수 없습니다/.test(s)), 줄: (await textOf(p)).includes(TEXT.lost) }); await sleep(100); }
        const dom = await look(p, { 입력값: { v: V }, ...Object.fromEntries(Object.entries(old).map(([k, v]) => [k, { v }])) }), me = p.seen.find((x) => x.at >= t && x.p === '/auth/me' && x.s === 200), again = p.seen.find((x) => x.at >= t && x.m === 'GET' && x.p.split('?')[0] === path && x.s === 200);
        const d = await T.get(path), left = seen.find((s) => !s.입력), err = seen.filter((s) => s.오류).map((s) => s.ms);
        three.push({ 화면: name, '저장 응답': p.seen.filter((x) => x.at >= t && x.m === 'PATCH').map((x) => [x.s, x.code]), '상세(API)': [d.status, d.body?.accessLevel ?? null, (d.body?.availableActions ?? []).some((a) => a.action === 'update' && a.enabled !== false)], '화면의 재조회': p.seen.filter((x) => x.at >= t && x.m === 'GET' && x.p.split('?')[0] === path).map((x) => x.s), '입력이 창에서 사라진 ms': left?.ms ?? null, 'DOM에 입력값이 남음': dom.남은값.includes('입력값'), '끝에 보이는 대상의 값': dom.남은값.filter((k) => k !== '입력값'), 창: dom.창, '권한을 다시 읽은 ms': me ? me.at - t : null, '상세를 새로 받은 ms': again ? again.at - t : null, '줄이 없던 표본(줄이 처음 보인 뒤)': seen.slice(Math.max(0, seen.findIndex((s) => s.줄))).filter((s) => !s.줄).length, '창 안 오류 ms': err.length ? [err[0], err.at(-1)] : null, '줄 ms': seen.filter((s) => s.줄).map((s) => s.ms).filter((_, i, a) => i === 0 || i === a.length - 1) });
        await r.shot(p, `3-${name}`);
      }));
    } finally { await setGrants(A, id, full); await r.closePages(); }
    r.file(`full-view-${partName}.json`, { 뺀권한: gone, 결과: three });
    r.note(`${partName}: 뺀 권한 → ${gone.읽기.length ? '읽기도 빠짐: 비워지고 줄' : '쓰기만 빠짐: ③'}`, gone);
    if ((partName === '③') === gone.읽기.length > 0) r.blocked(`${partName}: 뜻한 권한이 빠지지 않음`, gone);
    for (const x of three) {
      r.ok(x['저장 응답'][0]?.[0] === 403 && x['상세(API)'][0] === 200, `③ ${x.화면}: 조건(저장 403, 상세 200)이 만들어짐`, x);
      if (gone.읽기.length) r.ok(!x['DOM에 입력값이 남음'] && x.창 <= (x.화면 === 'Task' ? 1 : 0) /* Task 상세는 서랍도 dialog다 */ && (!x['끝에 보이는 대상의 값'].length || x['상세를 새로 받은 ms'] !== null) /* 새로 받은 값은 지금 볼 수 있는 값이다 */ && x['줄 ms'].length > 0 && x['줄이 없던 표본(줄이 처음 보인 뒤)'] === 0, `${partName} ${x.화면}: 창과 입력이 내려가고 미저장 줄이 계속 보임`, x);
      else r.ok(x['입력이 창에서 사라진 ms'] === null && x['창 안 오류 ms']?.[1] > WATCH - 700, `③ ${x.화면}: 창과 입력이 남고 창 안에 오류`, x);
    }
  });
});
