// 진행 단계 순서 바꾸기: 412 뒤 '최신 내용 불러오기'가 도는 동안(응답을 3초 늦춤) 순서를 옮기면 어떻게 되는가(PM 2026-12-29)
//  PASS = 그동안 못 옮기거나(잠금), 옮긴 것이 저장되어 화면과 서버가 같거나, 되돌아가면 안내가 남는다. 안내 없이 되돌아가거나 서버 순서가 말없이 바뀌면 FAIL
//  '안내' = 불러오기가 끝난 뒤에도 보이는 알림, 또는 처음 412 안내와 글이 다른 새 알림. 처음 412 안내가 잠깐 다시 보였다 사라지는 것은 세지 않고 기록만 한다
import { go, scenario, sleep } from './lib.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 's'].filter(Boolean).join('-');
const J = (x) => JSON.stringify(x), DELAY = 3000;
await scenario('P7-QA-15', '12-순서: 불러오는 동안 단계 순서를 옮김', ['N'], async (r) => {
  const B = await r.api('A-ADM1'), rows = [], ORDER = '/admin/pipeline/stages/order';
  const pipe = async () => (await B.get('/admin/pipeline')).body, idsOf = (y) => y.stages.filter((s) => s.category === 'OPEN').map((s) => s.id);
  const first = idsOf(await pipe()), put = async (ids) => B.must('PUT', ORDER, { stageIds: ids }, (await pipe()).version);
  const look = (p) => p.evaluate(() => ({ 순서: [...document.querySelectorAll('tr[data-row-id]')].filter((t) => t.querySelector('[data-focus-key^="move-"]')).map((t) => t.dataset.rowId), 안내: [...document.querySelectorAll('[role=alert],[role=status],[data-error]')].filter((e) => e.checkVisibility()).map((e) => e.innerText.trim().replace(/요청 참조 \S+/, '요청 참조')).filter(Boolean) }));
  const menu = async (p, id, label) => { const b = p.locator(`[data-focus-key="move-${id}"]`); if (await b.isDisabled({ timeout: 800 }).catch(() => true)) return '메뉴 단추가 꺼짐'; await b.click({ timeout: 1000 }); const it = p.getByRole('menuitem', { name: label }); if (!(await it.isVisible().catch(() => false))) return '항목이 없음'; if (await it.isDisabled() || (await it.getAttribute('aria-disabled')) === 'true') { await p.keyboard.press('Escape'); return '항목이 꺼짐'; } await it.click({ timeout: 1000 }); return '누름'; };
  const drag = async (p, id, to) => { const row = (x) => p.locator(`tr[data-row-id="${x}"]`); if ((await row(id).getAttribute('draggable')) !== 'true') return '끌 수 없음'; await row(id).dragTo(row(to), { timeout: 2000 }); return '끌어 놓음'; };
  // 옮길 때: 바로 = 불러오기를 누른 직후, 늦게 = 응답이 오기 1초 전. 없음 = 대조(불러온 뒤 옮기면 저장되고 화면과 같음)
  const CASES = [['메뉴로 바로', 0, 'menu'], ['메뉴로 늦게', DELAY - 1000, 'menu'], ['끌어서 바로', 0, 'drag'], ['불러온 뒤 메뉴로(대조)', null, 'menu']];
  await r.part('12-순서', async () => {
    try {
      for (const [name, wait, by] of CASES) {
        await put(first);
        const p = await r.page('A-ADM2'), x = { 경우: name, 처음: first }, puts = [], trail = [];
        rows.push(x);
        try {
          p.on('response', (z) => { const q = z.request(); if (q.method() === 'PUT' && q.url().endsWith(ORDER)) puts.push({ at: Date.now(), s: z.status(), 'If-Match': q.headers()['if-match'], 순서: JSON.parse(q.postData()).stageIds }); });
          await go(p, '/admin/pipeline'); await p.locator(`[data-focus-key="move-${first[0]}"]`).waitFor(); await sleep(300);
          const theirs = [...first.slice(0, -2), first.at(-1), first.at(-2)]; // B는 끝의 두 단계를 바꾼다
          await put(theirs);
          x['첫 이동'] = await menu(p, first[0], '아래로 이동'); await sleep(1200);
          const v0 = (x['412 뒤'] = await look(p)), old = v0.안내;
          r.ok(puts.length === 1 && puts[0].s === 412 && J(idsOf(await pipe())) === J(theirs), `${name}: 준비(첫 이동은 412, 서버는 B의 순서)`, puts);
          let released = null; const asked = Date.now();
          if (wait !== null) await p.route('**/api/v1/admin/pipeline', async (route) => { if (route.request().method() !== 'GET') return route.continue(); await sleep(DELAY); released ??= Date.now(); await route.continue().catch(() => {}); });
          await p.getByRole('button', { name: '최신 내용 불러오기' }).last().click();
          let on = true;
          const watch = (async () => { while (on) { const v = await look(p).catch(() => null); if (v && J([v.순서, v.안내]) !== J(trail.at(-1)?.v)) trail.push({ ms: Date.now() - asked, v: [v.순서, v.안내] }); await sleep(60); } })();
          await sleep(wait ?? 1500);
          const at = Date.now(), base = (await look(p)).순서, move = (x['불러오는 중 이동'] = by === 'menu' ? await menu(p, base[1], '아래로 이동') : await drag(p, base[1], base[2]));
          const early = wait === null || !released;
          x['이동이 불러오기 응답보다 앞섬'] = wait === null ? '대조' : early;
          await r.shot(p, `${name}-옮긴 직후`);
          await sleep(DELAY + 2500); on = false; await watch;
          const v1 = (x['마지막 화면'] = await look(p)), end = (x['마지막 서버'] = idsOf(await pipe()));
          await r.shot(p, `${name}-마지막`);
          const want = [...base]; [want[1], want[2]] = [want[2], want[1]];
          const later = puts.slice(1), ok200 = later.filter((q) => q.s === 200), moved = trail.some((t) => t.ms >= at - asked && J(t.v[0]) === J(want));
          const fresh = [...new Set(trail.filter((t) => t.ms >= at - asked).flatMap((t) => t.v[1]))].filter((t) => !old.includes(t));
          Object.assign(x, { '그 뒤 저장 요청': later, '화면에서 옮겨졌음': moved, '새 안내': fresh, 화면변화: trail });
          r.ok(early, `${name}: 준비(이동이 불러오기 응답보다 앞섬)`, { asked, at, released });
          r.ok(J(end) === J(ok200.length ? ok200.at(-1).순서 : theirs), `${name}: 서버의 순서가 말없이 바뀌지 않음(B의 순서 또는 받아들여진 이동)`, { 서버: end, B: theirs, 요청: later });
          r.ok(J(v1.순서) === J(end), `${name}: 마지막 화면의 순서와 서버의 순서가 같음`, { 화면: v1.순서, 서버: end });
          if (wait === null) r.ok(ok200.length === 1 && J(end) === J(want), `${name}: 불러온 뒤에는 옮길 수 있고 저장됨`, later);
          else {
            const kind = ok200.length ? '옮긴 것이 저장됨' : !later.length && !moved ? `잠김(${move})` : fresh.length || v1.안내.length ? '되돌아갔고 안내가 있음' : '되돌아갔고 안내가 남지 않음';
            x.결과 = kind;
            r.ok(!kind.endsWith('남지 않음'), `${name}: 옮긴 순서가 안내 없이 사라지지 않음 - ${kind}`, { 이동: move, 요청: later.map((q) => q.s), 새안내: fresh, 마지막안내: v1.안내, 변화: trail.map((t) => [t.ms, t.v[0].slice(0, 4).map((i) => first.indexOf(i)), t.v[1].length]) });
          }
        } catch (e) { r.ok(false, `${name}: 스크립트 중단(제품 결함인지 확인 필요)`, String(e.message).split('\n')[0]); await r.shot(p, `중단-${name}`).catch(() => {}); }
        r.file('stage-order.json', rows);
        await p.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
        await p.context().close().catch(() => {});
      }
    } finally { await put(first); }
  });
});
