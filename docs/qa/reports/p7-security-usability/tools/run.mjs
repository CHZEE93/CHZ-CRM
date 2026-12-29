// 실행 단계(RUNBOOK §5). QA_HEAD·QA_SRC를 정하고: node run.mjs <단계 0~8 또는 재검수 RP·R1~R6·RR, 다음 HEAD N1~N4> [--solo]   (node run.mjs = 표만 출력)
// 한 줄(lane)은 환경 하나에서 차례로 돈다. 줄이 둘인 단계만 qa2와 qa2b를 함께 쓴다. 필요한 설정으로 스스로 바꾼다(up.sh mode).
// 메모리: 둘째 줄은 여유가 2GB 이상일 때만 시작한다. 함께 도는 중 5초 간격으로 두 번 이어 2GB 아래면 둘째 줄의 지금 시나리오를
// 끊고(판정 아님, runs.log에 적음) 첫째 줄이 끝난 뒤 처음부터 다시 돌린다. 끊는 것은 이 프로그램이 띄운 PID뿐이다.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../../../../..');
const HEADED = { QA_HEADED: '1' }, WK = (core) => ({ QA_BROWSER: 'webkit', QA_CORE: core });
const Q00_ABS = '절대 만료 계산'; // q00의 이 부분만 03의 몫이다(나머지는 06)
// [스크립트, 설정, 시간 상한(초), 환경 변수]
export const STAGES = {
  0: { name: '양성 대조(srv.sh base 상태에서)', lanes: [[['q01', 'N', 300, { QA_CONTROL: '1' }]]] },
  1: { name: '01·02 단독', lanes: [[['q01', 'N', 900, HEADED], ['q02', 'N', 1500, HEADED]]] },
  2: { name: '03 단독', lanes: [[['q03', 'E', 2400, HEADED]]] },
  3: { name: '04 단독', lanes: [[['q04', 'E', 1800, HEADED]]] },
  4: { name: '13·09·10 ‖ 06', lanes: [[['q13', 'N', 600], ['q09', 'N', 300], ['q10', 'N', 300]], [['q06', 'L', 1500]]] },
  5: { name: '기본값 확인(03·06)', lanes: [[['q00', 'D', 600]]] },
  6: { name: '03의 절대 만료 단독', lanes: [[['q03', 'E', 600, { ...HEADED, QA_ABS: '1', QA_TAG: 'abs' }]]] },
  7: { name: 'WebKit 핵심 경로 01·02·04', lanes: [[['q01', 'N', 900, WK('2,3')], ['q02', 'N', 900, WK('1,3')], ['q04', 'E', 900, WK('1·2·3')]]] },
  // 재검수(RUNBOOK §11, PM 승인 2026-12-28). 모두 qa2 하나로 차례로 돈다
  RP: { name: '재검수 먼저(PM 우선순위): 15의 7·8단계, 03 절대 만료', lanes: [[['q15y', 'N', 400], ['q15z', 'N', 400, { QA_SEQ: '1', QA_TAG: 'seq' }], ['q15z', 'N', 600], ['q03', 'E', 600, { ...HEADED, QA_ABS: '1', QA_TAG: 'abs' }]]] },
  R1: { name: '재검수: 01·02 전체, 단독', lanes: [[['q01', 'N', 900, HEADED], ['q02', 'N', 1500, HEADED]]] },
  R2: { name: '재검수: 03 전체와 유휴 만료 10회, 단독', lanes: [[['q03', 'E', 2400, HEADED], ['q03x', 'E', 600, HEADED], ['q00', 'D', 300, { QA_ONLY: Q00_ABS }]]] },
  R3: { name: '재검수: 04 핵심 경로, 단독', lanes: [[['q04', 'E', 900, { ...HEADED, QA_CORE: '1·2·3' }]]] },
  R4: { name: '재검수: 15 전체', lanes: [[['q15', 'N', 900], ['q15f', 'N', 400, { QA_TAG: 'r2' }], ['q15x', 'N', 600]]] },
  R5: { name: '재검수: 08의 바뀐 단계, 17 전체', lanes: [[['q08', 'N', 300, { QA_ONLY: '1(공백)' }], ['q17', 'N', 600]]] },
  RR: { name: '회귀: 바뀐 코드가 닿는 PASS 시나리오', lanes: [[['q09', 'N', 300], ['q11', 'N', 300], ['q12', 'N', 300], ['q13', 'N', 600], ['q14', 'N', 600], ['q16', 'N', 400, { QA_LISTS: '연동 요청' }], ['q05', 'E', 1200]]] },
  R6: { name: '재검수: WebKit 핵심 경로 01·02·04, 단독', lanes: [[['q01', 'N', 900, WK('2,3')], ['q02', 'N', 900, WK('1,3')], ['q04', 'E', 900, WK('1·2·3')]]] },
  // f67265a 다음 HEAD(PM 결정 2026-12-28): 15의 4·5·7·8단계와 새 기준 ②·③, 견적 두 입력 묶음, 동시 수정. 바뀐 파일에 따라 더할 확인은 RUNBOOK §12
  N1: { name: '다음 HEAD: 15의 4·5·7·8·9·10·11단계', lanes: [[['q15t', 'N', 300], ['q15w', 'N', 400], ['q15v', 'N', 600], ['q15l', 'N', 200], ['q15', 'N', 600, { QA_ONLY: '4,5,7', QA_TAG: 'n' }], ['q15y', 'N', 400], ['q15f', 'N', 400], ['q15z', 'N', 400, { QA_SEQ: '1', QA_TAG: 'seq' }], ['q15z', 'N', 600]]] },
  // 31092e0에서 바뀐 파일로 고른 것(RUNBOOK 12-2)과 PM 추가 두 가지. q11y는 다른 것이 모두 끝난 뒤
  N2: { name: '31092e0: 바뀐 파일로 더한 확인, 되돌림 4가지, 역할 변경 20회', lanes: [[['q15m', 'N', 300], ['q15', 'N', 900, { QA_TAG: 'full' }], ['q15x', 'N', 600], ['q15i', 'N', 400], ['q02', 'N', 1500, HEADED], ['q09', 'N', 300], ['q12', 'N', 300], ['q13', 'N', 600], ['q14', 'N', 600], ['q17', 'N', 600], ['q08', 'N', 300, { QA_ONLY: '1(공백)' }], ['q11', 'N', 300], ['q11y', 'N', 600]]] },
  // 1da030c 다음 HEAD(PM 2026-12-29): QA2-P7-14 수정과 단계 순서 바꾸기만
  N4: { name: 'QA2-P7-14 수정본: 고객사 주소 8가지, 단계 순서 바꾸기, 412 뒤 불러오기 폼 22가지와 목록·늦은 불러오기·역할 더함, 15 전체', lanes: [[['q15a', 'N', 600, { QA_ONLY: '12-주소 8가지', QA_TAG: 'n4' }], ['q15s', 'N', 300, { QA_TAG: 'n4' }], ['q15r', 'N', 1200, { QA_TAG: 'n4' }], ['q15', 'N', 900, { QA_TAG: 'n4-full' }], ['q15x', 'N', 600, { QA_TAG: 'n4' }], ['q15i', 'N', 400, { QA_TAG: 'n4' }]]] },
  // QA2-P7-13 수정본(보고서 S-8). q15r = 412 뒤 불러온 화면의 값(폼 22가지), q15v의 10-더 = 시험하지 못한 폼과 확인 창
  N3: { name: 'QA2-P7-13 수정본: 412 뒤 불러오기 폼 22가지, 되돌림 4가지, 폼·확인 창의 동시 수정, 14·17, 04 핵심', lanes: [[['q15r', 'N', 1200], ['q15m', 'N', 300], ['q15v', 'N', 1200, { QA_ONLY: '10-폼,10-더', QA_TAG: 'n3' }], ['q14', 'N', 600], ['q17', 'N', 600], ['q04', 'E', 900, { ...HEADED, QA_CORE: '1·2·3,7' }]]] }, // 04는 설정이 달라 마지막에 둔다
  8: { name: '12·11·14·15·17 ‖ 07·08·05·16', lanes: [[['q12', 'N', 600], ['q11', 'N', 300], ['q14', 'N', 900], ['q15', 'N', 900], ['q17', 'N', 600]], [['q07', 'L', 1200], ['q08', 'L', 600], ['q05', 'E', 1200], ['q16', 'N', 1500]]] },
};
const INST = ['qa2', 'qa2b'], PRE = { qa2: '.env.qa-', qa2b: '.env.qa2b-' }, GB = 2 ** 30, MIN = Number(process.env.QA_MIN_GB ?? 2) * GB; // QA_MIN_GB는 이 프로그램을 점검할 때만
const free = () => os.freemem(), gb = () => (free() / GB).toFixed(2), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wslPath = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`);
const EVID = process.env.QA_EVID ?? path.join(HERE, '..');
const note = (s) => { console.log(`[${new Date().toTimeString().slice(0, 8)}] ${s}`); appendFileSync(path.join(EVID, 'runs.log'), `${new Date().toISOString()} ${s}\n`); };
const setMode = (inst, m) => {
  const f = path.join(ROOT, `${PRE[inst]}mode`);
  if (!existsSync(f)) throw new Error(`${inst}가 떠 있지 않다: up.sh up`);
  if (readFileSync(f, 'utf8').trim() === m) return;
  execFileSync('wsl', ['-u', 'root', '--', 'env', `QA_INST=${inst}`, `QA_SRC=${wslPath(path.resolve(process.env.QA_SRC))}`, 'bash', wslPath(path.join(HERE, 'up.sh')), 'mode', m], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
};
const live = [null, null]; // 줄마다 지금 도는 것
const kill = (c) => { try { execFileSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 이미 끝남 */ } };
async function one(lane, [q, m, lim, env = {}], again) {
  setMode(INST[lane], m);
  const since = new Date(Date.now() - 1000).toISOString();
  const c = spawn(process.execPath, [path.join(HERE, `${q}.mjs`)], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, QA_INST: INST[lane], QA_BROWSER: 'chromium', ...env, ...(again ? { QA_TAG: [env.QA_TAG, 'r2'].filter(Boolean).join('-') } : {}) } });
  const me = (live[lane] = { pid: c.pid, q });
  const t = setTimeout(() => { note(`${q} inst=${INST[lane]} head=${process.env.QA_HEAD} => 시간 초과(${lim}s)`); kill(me); }, lim * 1000);
  await new Promise((ok) => c.on('exit', ok));
  clearTimeout(t);
  if (['q11', 'q12', 'q13'].includes(q)) for (const s of ['api', 'db']) { // 시작부터의 로그를 통째로 남긴다
    const f = path.join(EVID, `P7-QA-${q.slice(1)}`, `${s}.log`);
    try { writeFileSync(f, execFileSync('wsl', ['-u', 'root', '--', 'env', `QA_INST=${INST[lane]}`, `QA_SRC=${wslPath(path.resolve(process.env.QA_SRC))}`, 'bash', wslPath(path.join(HERE, 'up.sh')), 'logs', since, s], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, maxBuffer: 2 ** 29 })); } catch (e) { note(`${q} ${s} 로그를 저장하지 못함: ${e.message.slice(0, 200)}`); }
  }
  live[lane] = null;
  return !me.cut;
}
/** 시작 전 Docker 확인(읽기만). 1분 간격으로 5번까지 */
async function docker() {
  for (let i = 1; i <= 5; i++) {
    let r;
    try { r = `정상 ${execFileSync('wsl', ['-u', 'root', '--', 'env', 'DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock', 'docker', 'version', '--format', '{{.Server.Version}}'], { timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).toString().trim()}`; } catch (e) { r = `응답 없음: ${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 200)}`; }
    note(`Docker 확인 ${i}/5: ${r}`);
    if (r.startsWith('정상')) return;
    await sleep(60000);
  }
  throw new Error('Docker가 5번 응답하지 않았다 - PM에게 알리고 기다린다');
}
async function main(n, solo) {
  const st = STAGES[n];
  if (!process.env.QA_HEAD || !process.env.QA_SRC) throw new Error('QA_HEAD와 QA_SRC를 먼저 정한다');
  await docker();
  let single = solo || st.lanes.length === 1, low = 0, least = free(), aDone = false;
  if (!single && free() < MIN) { single = true; note(`단계 ${n}: 여유 메모리 ${gb()}GB, 하나씩 돌린다`); }
  note(`단계 ${n} ${st.name} 시작 · 여유 ${gb()}GB · ${single ? '하나씩' : '둘 함께'}`);
  const watch = setInterval(() => {
    least = Math.min(least, free());
    low = free() < MIN ? low + 1 : 0;
    if (low >= 2 && !single && live[0] && live[1]) {
      single = true;
      live[1].cut = true;
      note(`단계 ${n}: 여유 ${gb()}GB, ${live[1].q}(qa2b)를 끊고 하나로 줄인다 — 이 실행은 판정하지 않음`);
      kill(live[1]);
    }
  }, 5000);
  const a = (async () => { for (const x of st.lanes[0]) await one(0, x); })().finally(() => { aDone = true; });
  const b = (async () => {
    for (const x of st.lanes[1] ?? []) {
      if (!single && !aDone && free() < MIN) { single = true; note(`단계 ${n}: 여유 ${gb()}GB, 다음 ${x[0]}은 첫째 줄이 끝난 뒤에`); }
      if (single) await a.catch(() => {});
      if (!(await one(1, x))) { await a.catch(() => {}); await sleep(36000); await one(1, x, true); } // 36초: 끊긴 실행이 남긴 잠금이 풀리게
    }
  })();
  const res = await Promise.allSettled([a, b]);
  clearInterval(watch);
  note(`단계 ${n} 끝 · 가장 적었던 여유 ${(least / GB).toFixed(2)}GB`);
  for (const x of res) if (x.status === 'rejected') { console.error(x.reason); process.exitCode = 1; }
}
const [n, opt] = process.argv.slice(2);
if (!STAGES[n]) for (const [k, s] of Object.entries(STAGES)) console.log(`${k}  ${s.name}  ${s.lanes.map((l, i) => `${INST[i]}: ${l.map((x) => `${x[0]}(${x[1]})`).join(' → ')}`).join('  ‖  ')}`);
else await main(n, opt === '--solo');
