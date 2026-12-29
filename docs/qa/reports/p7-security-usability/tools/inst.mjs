// 환경 두 벌(qa2, qa2b)의 이름·포트·파일. QA_INST로 고른다. 파일은 모두 worktree 루트에 있고 커밋되지 않는다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../../../../..');
const ALL = {
  qa2: { web: 5861, tls: 5862, ext: 5863, api: 18261, db: 55861, env: '.env', pre: '.env.qa-' },
  qa2b: { web: 5871, tls: 5872, ext: 5873, api: 18271, db: 55871, env: '.env.qa2b', pre: '.env.qa2b-' },
};
export const INST = process.env.QA_INST ?? 'qa2';
export const I = ALL[INST];
if (!I) throw new Error(`모르는 환경: ${INST}(qa2 또는 qa2b)`);
export const ENVFILE = path.join(ROOT, I.env);
export const file = (name) => path.join(ROOT, I.pre + name); // state.json, mode
