// sweep-*.json 을 모아 화면×모드×폭 표와 axe 집계를 만든다. node aggregate.mjs <p5-ui-a11y 폴더>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const DIR = process.argv[2];
const AXE = path.join(DIR, 'axe');
const all = [];
const ids = {};
// 1차 실행에서 ADMIN(영업 권한 없음)으로 연 화면은 2차(pass2)에서 맞는 역할로 다시 열었다 — 1차 결과는 '권한 없음 상태'로 따로 남긴다
const REDO = ['leads', 'opportunities', 'tasks', 'activities', 'quotes', 'admin-integrations', 'admin-erp-mapping'];
const files = readdirSync(AXE).filter((x) => /^sweep-.*\.json$/.test(x));
for (const f of files) {
  const j = JSON.parse(readFileSync(path.join(AXE, f), 'utf8'));
  ids[f] = j.ids;
  for (const r of j.results) {
    if (!f.includes('pass2') && REDO.includes(r.screen)) r.screen = `${r.screen}@admin(권한 없음 상태)`;
    if (f.includes('pass2') && r.screen === 'quote-approvals') r.screen = 'quote-approvals(대기 1건)';
    all.push(r);
  }
}
const key = (r) => `${r.screen}|${r.theme}|${r.width}`;
const map = new Map(all.map((r) => [key(r), r]));
const screens = [...new Set(all.map((r) => r.screen))];
const lines = [];
lines.push('| 화면 | 경로(최종) | 라이트 1440 | 라이트 390 | 다크 1440 | 다크 390 |', '|---|---|---|---|---|---|');
for (const s of screens) {
  const cells = [];
  let p = '';
  for (const t of ['light', 'dark']) for (const w of [1440, 390]) {
    const r = map.get(`${s}|${t}|${w}`);
    if (!r) { cells.push('미점검'); continue; }
    p = r.finalPath ?? r.path;
    if (!r.ok) { cells.push(`오류(${r.error?.slice(0, 40)})`); continue; }
    const ax = r.axe.reduce((a, v) => a + v.count, 0);
    const flags = [];
    if (r.hOverflow) flags.push(`가로넘침 ${r.scrollWidth}/${r.clientWidth}`);
    if (r.offenderCount) flags.push(`밖으로 나간 요소 ${r.offenderCount}`);
    if (ax) flags.push(`axe ${ax}`);
    cells.push(flags.length ? `**확인** ${flags.join(', ')}` : 'PASS');
  }
  lines.push(`| ${s} | \`${p}\` | ${cells.join(' | ')} |`);
}
// axe 집계
const byImpact = {};
const byRule = {};
for (const r of all) for (const v of r.axe ?? []) {
  byImpact[v.impact] = (byImpact[v.impact] ?? 0) + v.count;
  const k = v.id;
  byRule[k] ??= { id: k, impact: v.impact, help: v.help, count: 0, where: new Set(), ex: v.nodes[0] };
  byRule[k].count += v.count;
  byRule[k].where.add(`${r.screen}(${r.theme[0]}${r.width})`);
}
const ruleLines = ['| 규칙 | impact | 건수(노드) | 화면(모드·폭) | 요소 예시 |', '|---|---|---|---|---|'];
for (const v of Object.values(byRule).sort((a, b) => b.count - a.count)) {
  ruleLines.push(`| \`${v.id}\` ${v.help} | ${v.impact} | ${v.count} | ${[...v.where].join(', ')} | \`${v.ex?.target}\` — ${v.ex?.summary.replace(/\n/g, ' ').replace(/\|/g, '/').slice(0, 220)} |`);
}
const ovf = all.filter((r) => r.hOverflow || r.offenderCount).map((r) => `- ${r.screen} ${r.theme} ${r.width}: scrollWidth ${r.scrollWidth} / clientWidth ${r.clientWidth}; ${r.offenders?.join('; ')}`);
const errs = all.filter((r) => !r.ok).map((r) => `- ${r.screen} ${r.theme} ${r.width}: ${r.error}`);
const cons = all.filter((r) => r.consoleErr?.length).map((r) => `- ${r.screen} ${r.theme} ${r.width}: ${r.consoleErr.join(' / ')}`);
const out = [
  `실행 수: ${all.length} (화면 ${screens.length} × 모드·폭), 실행 오류 ${errs.length}`,
  `상세 ID: ${JSON.stringify(ids)}`,
  '', '## 점검표', ...lines,
  '', '## axe impact 별', JSON.stringify(byImpact),
  '', '## axe 규칙별', ...ruleLines,
  '', '## 가로 넘침·밖으로 나간 요소', ...(ovf.length ? ovf : ['- 없음']),
  '', '## 실행 오류', ...(errs.length ? errs : ['- 없음']),
  '', '## 콘솔 오류', ...(cons.length ? cons : ['- 없음']),
].join('\n');
writeFileSync(path.join(DIR, 'aggregate.md'), out);
console.log(out);
