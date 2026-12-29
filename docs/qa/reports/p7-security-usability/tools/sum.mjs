// 결과 요약: node sum.mjs <증거 폴더 이름…> [-a: PASS까지]
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { EVID } from './lib.mjs';
const all = process.argv.includes('-a');
for (const d of process.argv.slice(2).filter((x) => x !== '-a')) {
  const f = path.join(EVID, d, 'result.json');
  if (!existsSync(f)) { console.log(`===== ${d} 결과 없음`); continue; }
  const j = JSON.parse(readFileSync(f, 'utf8'));
  console.log(`===== ${j.id} ${j.verdict} ${JSON.stringify(j.counts)} ${j.seconds}s`);
  for (const s of j.steps) if (all || !['PASS', 'NOT RUN'].includes(s.r)) console.log(`  ${s.r} [${s.step}] ${s.text} ${JSON.stringify(s.observed ?? '').slice(0, 380)}`);
}
