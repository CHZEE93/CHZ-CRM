// http.jsonl에서 탭 하나가 1초 안에 /auth/me를 몰아 보낸 횟수(만료 직전). node meburst.mjs <증거 폴더 이름…>
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EVID } from './lib.mjs';
for (const d of process.argv.slice(2)) {
  const L = readFileSync(path.join(EVID, d, 'http.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.ui && x.p === '/auth/me');
  let run = [];
  const out = () => { if (run.length >= 5) console.log(d, new Date(run[0].at).toISOString().slice(11, 23), `${run.length}회 / ${run.at(-1).at - run[0].at}ms`, `상태 ${[...new Set(run.map((x) => x.s))].join('→')}`, `탭 ${[...new Set(run.map((x) => x.tab ?? '-'))]}`); };
  for (const x of L) { if (run.length && x.at - run.at(-1).at > 400) { out(); run = []; } run.push(x); }
  out();
}
