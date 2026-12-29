// P7-QA-17 관찰(판정 아님, PM 결정 2026-12-28): 감사 화면에 서버 값 그대로 보이는 변경 값과 요청 참조의 내부 id. 화면·행 수·값 목록만 남긴다. 항목 이름의 코드는 q17이 판정한다
import { go, scenario, sleep } from './lib.mjs';
import { S } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'v'].filter(Boolean).join('-');
await scenario('P7-QA-17', '관찰: 감사 화면의 서버 값과 요청 참조', ['N', 'E', 'L'], async (r) => {
  await r.part('관찰', async () => {
    const p = await r.page('A-ADM1');
    await go(p, '/admin/audit-log');
    for (let i = 0; i < 80 && (await p.locator(S.loadMore).isVisible().catch(() => false)); i++) { await p.locator(S.loadMore).click(); await sleep(350); }
    const rows = await p.locator(S.auditRow).evaluateAll((l) => l.map((e) => e.innerText.replace(/\s+/g, ' '))), val = {}, ref = {}, names = {};
    let withVal = 0;
    for (const t of rows) {
      const f = [...new Set([...t.matchAll(/([가-힣A-Za-z ()]+): ([^,]*?) → ([^,]*?)(?=,| —| 외 |$)/g)].flatMap((m) => [m[2], m[3]].map((x) => x.trim()).filter((x) => /^[A-Z][A-Z_]+$/.test(x)).map((x) => `${m[1].trim()}: ${x}`)))];
      if (f.length) withVal += 1;
      for (const x of f) val[x] = (val[x] ?? 0) + 1;
      for (const m of t.matchAll(/[,\s]([^,:→]{1,24}): /g)) names[m[1].trim()] = (names[m[1].trim()] ?? 0) + 1;
      const k = t.match(/(ERP 매핑 · [^·]+|ERP 연동 요청) · [0-9a-f-]{36}/)?.[1]?.trim();
      if (k) ref[k] = (ref[k] ?? 0) + 1;
    }
    r.file('server-values.json', { 화면: '/admin/audit-log', 행: rows.length, '서버 값이 보이는 행': withVal, '값(항목: 값 → 행 수)': val, '내부 id가 보이는 요청 참조': ref, 원문: rows });
    r.note('서버 값이 그대로 보이는 행', { 전체행: rows.length, 행: withVal, 값: val });
    r.note('요청 참조의 내부 id', ref);
    await r.shot(p, 'values');
  });
});
