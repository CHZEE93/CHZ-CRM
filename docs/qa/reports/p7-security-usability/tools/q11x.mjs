// P7-QA-11 보강: 화면에서 역할을 바꿀 때 PUT /roles가 실제로 나가는가, 응답 시간(Frontend가 본 응답 지연). 누르기와 응답을 따로 기다린다
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { D, INST, go, pathOf, scenario, setRoles, sleep, textOf, wsl } from './lib.mjs';
import { dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'x'].filter(Boolean).join('-');
const N = Number(process.env.QA_N ?? 10);
await scenario('P7-QA-11', `보강: 화면에서 역할 변경 ${N}회의 요청과 응답 시간`, ['N'], async (r) => {
  const A = await r.api('A-ADM1'), u = D['u:Q11-T1'], own = D['role:R11'].code, other = 'INTEGRATION_OPERATOR';
  await setRoles(A, u, [own]);
  const rows = [], since = new Date(Date.now() - 1000).toISOString();
  await r.part('화면에서 역할 변경', async () => {
    const p = await r.page('A-ADM1');
    for (let i = 1; i <= N; i++) {
      const [from, to] = i % 2 ? [own, other] : [other, own];
      await go(p, `/admin/users?user=${u}`);
      if (!(await p.locator('[role="dialog"], .c-layer').count())) { await p.getByText('QA7A 11하나').first().click(); }
      await sleep(600);
      await doAction(p, 'assign-roles', '역할 변경');
      const d = dialog(p), box = (c) => d.locator(`[data-role="${c}"] input`);
      await box(to).waitFor();
      await box(to).check();
      await box(from).uncheck();
      const btn = d.locator('button[type="submit"]').first(), t = Date.now(), row = { 회차: i, to };
      row.단추꺼짐 = await btn.isDisabled();
      const click = btn.click({ timeout: 10000 }).then(() => { row['누르기 ms'] = Date.now() - t; }, (e) => { row.누르기실패 = e.message.split('\n')[0]; });
      const isPut = (x) => x.at >= t && x.m === 'PUT' && x.p.endsWith('/roles');
      for (let k = 0; k < 200 && !p.seen.some(isPut); k++) await sleep(100); // 응답은 20초까지
      await click;
      const s = p.sent.find(isPut), g = p.seen.find(isPut);
      Object.assign(row, { 보냄: !!s, 응답: g?.s ?? null, code: g?.code, '응답 ms': g?.ms ?? null });
      if (!g) {
        row.사유줄 = (await d.innerText().catch(() => '')).slice(-300);
        row.단추꺼짐뒤 = await btn.isDisabled().catch(() => null);
        await r.shot(p, `no-response-${i}`);
        writeFileSync(path.join(r.dir, `api-full-${i}.log`), wsl('up.sh', ['logs', since]));
        await sleep(20000);
        row['40초 뒤 응답'] = p.seen.find(isPut)?.ms ?? null;
      }
      await sleep(700);
      row.창닫힘 = !(await dialog(p).locator('[data-region="role-picker"]').count().catch(() => 0));
      if (i === 1) { await r.shot(p, 'after-assign'); r.note('저장 뒤 화면(경고 포함)', (await textOf(p)).split('\n').filter((l) => /본인이 볼 수 없|역할을 (바|변)/.test(l)).slice(0, 4)); }
      rows.push(row);
    }
    r.file('roles-put.json', rows);
    r.ok(rows.every((x) => x.보냄 && x.응답 === 200), `${N}회 모두 요청이 나가고 200`, rows.filter((x) => !(x.보냄 && x.응답 === 200)));
    const ms = rows.map((x) => x['응답 ms']).filter((x) => x !== null).sort((a, b) => a - b);
    r.note('PUT /roles 응답 시간(ms): 최소·가운데·최대', [ms[0], ms[ms.length >> 1], ms.at(-1)]);
    r.ok(ms.every((x) => x <= 12000), '12초를 넘은 응답 없음', ms.at(-1));
    void pathOf; void INST;
  });
  await setRoles(A, u, [own]);
});
