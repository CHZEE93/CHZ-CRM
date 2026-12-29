// 손으로 본 결과를 실행 기록에 더한다: QA_HEAD=… node manual.mjs P7-QA-03 '절전 복귀' PASS '관찰한 것' [브라우저]
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const [id, step, result, note = '', browser = 'chromium'] = process.argv.slice(2);
if (!process.env.QA_HEAD || !/^P7-QA-\d\d$/.test(id ?? '') || !step || !['PASS', 'FAIL', 'BLOCKED', 'NOT RUN', 'NOT VERIFIED'].includes(result)) { console.error('QA_HEAD=<커밋> node manual.mjs P7-QA-NN <단계> PASS|FAIL|BLOCKED|"NOT RUN"|"NOT VERIFIED" <관찰> [브라우저]'); process.exit(1); }
const E = process.env.QA_EVID ? path.resolve(process.env.QA_EVID) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), at = new Date().toISOString();
mkdirSync(path.join(E, id), { recursive: true });
appendFileSync(path.join(E, id, 'manual.jsonl'), JSON.stringify({ at, head: process.env.QA_HEAD, step, result, browser, note }) + '\n');
appendFileSync(path.join(E, 'runs.log'), `${at} ${id} head=${process.env.QA_HEAD} browser=${browser} 손 확인 단계=${step} => ${result}\n`);
