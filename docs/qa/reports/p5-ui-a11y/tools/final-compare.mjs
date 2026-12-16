// 최초 일괄(axe/) vs 최종 재확인(final/axe/) axe 비교: 실행 수, impact별, 규칙×요소 분류별 노드 수, 넘침.
// node final-compare.mjs <p5-ui-a11y 폴더>  → final/axe-compare.md
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const DIR = process.argv[2];
const REDO = ['leads', 'opportunities', 'tasks', 'activities', 'quotes', 'admin-integrations', 'admin-erp-mapping'];
function load(axeDir, isOld) {
  const runs = [];
  for (const f of readdirSync(axeDir).filter((x) => /^sweep-.*\.json$/.test(x))) {
    const j = JSON.parse(readFileSync(path.join(axeDir, f), 'utf8'));
    for (const r of j.results) {
      let s = r.screen;
      if (isOld && !f.includes('pass2') && REDO.includes(s)) s = `${s}@admin`;
      if (isOld && f.includes('pass2') && s === 'quote-approvals') s = 'quote-approvals(대기 1건)';
      runs.push({ src: 'sweep', screen: s, theme: r.theme, width: r.width, ok: r.ok, hOverflow: r.hOverflow, offenders: r.offenderCount, axe: (r.axe ?? []).map((v) => ({ id: v.id, impact: v.impact, count: v.count, targets: v.nodes.map((n) => n.target + ' ' + n.summary) })) });
    }
  }
  const ex = JSON.parse(readFileSync(path.join(axeDir, 'extra.json'), 'utf8'));
  for (const r of ex) runs.push({ src: 'extra', screen: `extra-${r.name}`, theme: r.theme, width: r.w, ok: r.ok, hOverflow: r.docOverflow, axe: (r.axe ?? []).map((v) => ({ id: v.id, impact: v.impact, count: v.count, targets: v.ex ?? [] })) });
  return runs;
}
// 대비 위반을 색 쌍으로 분류(요소 예시 문자열에서)
const cls = (v) => {
  if (v.id !== 'color-contrast') return v.id;
  const t = v.targets.join(' ');
  const m = [...t.matchAll(/contrast of ([\d.]+)/g)].map((x) => x[1]);
  return `color-contrast(${[...new Set(m)].join('/') || '?'})`;
};
function summarize(runs) {
  const impact = {}; const rule = {}; const where = {};
  for (const r of runs) for (const v of r.axe) {
    impact[v.impact] = (impact[v.impact] ?? 0) + v.count;
    rule[v.id] = (rule[v.id] ?? 0) + v.count;
    where[v.id] ??= new Set(); where[v.id].add(`${r.screen}(${r.theme[0]}${r.width})`);
  }
  return { runs: runs.length, screens: new Set(runs.map((r) => r.screen)).size, errors: runs.filter((r) => !r.ok).length, overflow: runs.filter((r) => r.hOverflow || r.offenders).length, impact, rule, where };
}
// 대비 노드를 비율별로 세기(노드 예시는 규칙당 3개만 저장되어 있어 정확한 비율 분포는 화면별 예시 기준)
function contrastBy(runs) {
  const out = {};
  for (const r of runs) for (const v of r.axe) if (v.id === 'color-contrast') for (const t of v.targets) {
    const m = t.match(/contrast of ([\d.]+)/); const k = m ? m[1] : '?';
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}
const oldR = load(path.join(DIR, 'axe'), true);
const newR = load(path.join(DIR, 'final', 'axe'), false);
const o = summarize(oldR); const n = summarize(newR);
const rules = [...new Set([...Object.keys(o.rule), ...Object.keys(n.rule)])];
const lines = [];
lines.push(`# axe 비교 (최초 9ce112c vs 최종 e5a5137)`, '');
lines.push('| 항목 | 최초 | 최종 |', '|---|---|---|');
lines.push(`| 실행 수(화면·상태 × 테마 × 폭) | ${o.runs} (화면 ${o.screens}) | ${n.runs} (화면 ${n.screens}) |`);
lines.push(`| 실행 오류 | ${o.errors} | ${n.errors} |`);
lines.push(`| 문서 가로 넘침·밖으로 나간 요소 | ${o.overflow} | ${n.overflow} |`);
for (const k of ['critical', 'serious', 'moderate', 'minor']) lines.push(`| ${k} 노드 | ${o.impact[k] ?? 0} | ${n.impact[k] ?? 0} |`);
lines.push('', '| 규칙 | 최초 노드 | 최종 노드 | 증감 | 최종 화면(모드·폭) |', '|---|---|---|---|---|');
for (const r of rules) lines.push(`| \`${r}\` | ${o.rule[r] ?? 0} | ${n.rule[r] ?? 0} | ${(n.rule[r] ?? 0) - (o.rule[r] ?? 0)} | ${n.where[r] ? [...n.where[r]].join(', ') : '—'} |`);
lines.push('', '대비 위반 예시 노드의 대비값 분포(규칙당 예시 최대 3개만 저장 — 비율 경향 확인용):', '');
const oc = contrastBy(oldR); const nc = contrastBy(newR);
lines.push('| 대비 | 최초 예시 | 최종 예시 |', '|---|---|---|');
for (const k of [...new Set([...Object.keys(oc), ...Object.keys(nc)])].sort()) lines.push(`| ${k} | ${oc[k] ?? 0} | ${nc[k] ?? 0} |`);
const onlyOld = [...new Set(oldR.map((r) => r.screen))].filter((s) => !newR.some((x) => x.screen === s));
const onlyNew = [...new Set(newR.map((r) => r.screen))].filter((s) => !oldR.some((x) => x.screen === s));
lines.push('', `최초에만 있는 화면: ${onlyOld.join(', ') || '없음'}`, `최종에만 있는 화면: ${onlyNew.join(', ') || '없음'}`);
// 화면별 노드 비교
lines.push('', '| 화면 | 최초 노드(4회 합) | 최종 노드(4회 합) |', '|---|---|---|');
const scr = [...new Set([...oldR, ...newR].map((r) => r.screen))];
const sum = (rs, s) => rs.filter((r) => r.screen === s).reduce((a, r) => a + r.axe.reduce((b, v) => b + v.count, 0), 0);
for (const s of scr) { const a = sum(oldR, s); const b = sum(newR, s); if (a || b) lines.push(`| ${s} | ${a} | ${b} |`); }
writeFileSync(path.join(DIR, 'final', 'axe-compare.md'), lines.join('\n') + '\n');
console.log(lines.join('\n'));
