/* global document */
// P6-FE-b 홈·ERP 매핑 점검 브라우저 확인 — 개발 모드(devtools)로 빌드해 실제 브라우저(Playwright Chromium)로 연다.
// 백엔드는 없다: `/auth/me`는 mock-auth, 홈 요약은 고정 데이터, 매핑은 가짜 응답 계층(scripts/mapping-fake.mjs). 실서버 대조 아님.
//
// 사용: npm run home-mapping-check            결과: docs/home-mapping-check/summary.md, 스크린샷 docs/screenshots/{home,mapping}-*.png
//
// 확인: 라이트·다크 × 1440·719·390 — 홈 / 매핑 목록 / 매핑 창: 넘침(문서·본문) 0, 콘솔 오류·경고 0, 그려진 값 대비 4.5:1.
//       키보드만으로(라이트 1440): 홈 항목 링크 → Enter로 이동, 매핑 행 버튼 → Enter → 입력·저장 → 초점이 그 행으로, Esc 닫기 → 초점 복귀.
// 실패가 하나라도 있으면 종료 코드 1.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { contrastInPage } from './contrast-in-page.mjs';
import { createMappingFake } from './mapping-fake.mjs';
import { mockAuth } from './mock-auth.mjs';
import { hasOverflow } from './overflow-in-page.mjs';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(FRONTEND_DIR, 'docs/screenshots');
const OUT = path.join(FRONTEND_DIR, 'docs/home-mapping-check');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(OUT, { recursive: true });

const WIDTHS = [1440, 719, 390];
const THEMES = ['light', 'dark'];
const failures = [];
const fail = (m) => failures.push(m);
const rows = [];
const steps = [];
const FIXED_NOW = new Date('2026-12-25T03:00:00.000Z');

const task = (id, title, extra = {}) => ({ id, title, dueAt: '2026-12-25T15:00:00.000Z', dueDate: '2026-12-25', dueDateOnly: true, target: null, ...extra });
const SUMMARY = {
  asOf: FIXED_NOW.toISOString(),
  asOfDate: '2026-12-25',
  timezone: 'Asia/Seoul',
  limit: 5,
  today: {
    available: true,
    count: 12,
    items: [
      task('t-1', '한빛정밀 견적 회신 확인', { target: { type: 'OPPORTUNITY', id: 'o-1', label: '설비 교체 건' } }),
      task('t-2', '긴 제목의 할 일 — 납품 일정 조율 회의 준비 자료를 고객 담당자에게 보내고 참석자 확인', { target: { type: 'ACCOUNT', id: 'a-1', label: '서해중공업 울산 2공장 설비 보전팀' } }),
    ],
  },
  overdue: { available: true, count: 1, items: [task('t-3', '자료 보내기', { dueDate: '2026-12-20' })] },
  pendingApproval: { available: true, count: 2, items: [1, 2].map((n) => ({ id: `q-${n}`, quoteNumber: `Q-000${n}`, accountId: 'a-1', accountName: '한빛정밀', submittedAt: '2026-12-24T02:00:00.000Z', expiresAt: '2027-01-31T04:00:00.000Z' })) },
  actionRequired: { available: true, count: 8, items: [{ id: 'ir-1', quoteNumber: 'Q-0003', customerName: '서해중공업', actionCode: 'UNMAPPED_CUSTOMER', updatedAt: '2026-12-23T12:00:00.000Z' }] },
};

async function newPage(browser, theme, width, msgs, label, role, fake) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'ko-KR' });
  await ctx.clock.setFixedTime(FIXED_NOW);
  await mockAuth(ctx, { role });
  // mock-auth의 빈 응답 위에 고정 데이터를 얹는다(나중에 등록한 route가 먼저 받는다)
  await ctx.route(/\/api\/v1\/home\/summary(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SUMMARY) }));
  await ctx.route(/\/api\/v1\/integration\/mappings/, async (route) => {
    const req = route.request();
    const res = fake.handle({ method: req.method(), url: req.url(), headers: req.headers(), body: req.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.status >= 400 ? 'application/problem+json' : 'application/json', headers: res.headers, body: res.body });
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') msgs.push(`${label} [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => msgs.push(`${label} [pageerror] ${e.message}`));
  return { ctx, page };
}

async function scan(page, label) {
  const rs = await page.evaluate(contrastInPage);
  for (const b of rs.filter((r) => r.ratio !== null && r.ratio < r.need && !r.exception)) fail(`대비 미달 ${label}: "${b.text}" ${b.fg} on ${b.bg} = ${b.ratio} (< ${b.need})`);
  return rs.length;
}

async function look(page, label, shot) {
  await page.mouse.move(2, 2);
  if (await hasOverflow(page)) fail(`가로 넘침 ${label}`);
  const n = await scan(page, label);
  await page.screenshot({ path: path.join(SHOTS, `${shot}.png`), fullPage: true });
  return n;
}

const homeReady = (page) => page.waitForSelector('[data-area="actionRequired"]');
const listReady = (page) => page.waitForFunction(() => document.querySelector('[data-state-region="mapping-list"]')?.getAttribute('data-state') == null && !!document.querySelector('tr[data-row-id]'));

async function tabTo(page, predicate, arg) {
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(predicate, arg)) return true;
  }
  return false;
}

async function main() {
  const outDir = path.join(FRONTEND_DIR, '.compare-tmp/dist-home-mapping');
  await build({ root: FRONTEND_DIR, mode: 'devtools', logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const server = await preview({ root: FRONTEND_DIR, build: { outDir }, preview: { port: 4823, strictPort: false, open: false }, logLevel: 'silent' });
  const base = `http://localhost:${server.config.preview.port}`;
  const browser = await chromium.launch();
  const msgs = [];
  try {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const label = `${theme}/${width}`;
        let { ctx, page } = await newPage(browser, theme, width, msgs, `${label} 홈`, 'SALES_MANAGER', createMappingFake());
        await page.goto(`${base}/`, { waitUntil: 'networkidle' });
        await homeReady(page);
        const n1 = await look(page, `${label} 홈`, `home-${theme}-${width}`);
        const areas = await page.locator('[data-area]').count();
        if (areas !== 4) fail(`홈 영역이 4개가 아님 ${label}: ${areas}`);
        await ctx.close();

        ({ ctx, page } = await newPage(browser, theme, width, msgs, `${label} 매핑`, 'INTEGRATION_OPERATOR', createMappingFake()));
        await page.goto(`${base}/admin/erp-mapping`, { waitUntil: 'networkidle' });
        await listReady(page);
        const n2 = await look(page, `${label} 매핑 목록`, `mapping-${theme}-${width}`);
        await page.locator('tr[data-row-id="p-1"] [data-row-link]').click();
        await page.waitForSelector('.c-layer input');
        const n3 = await look(page, `${label} 매핑 창`, `mapping-dialog-${theme}-${width}`);
        await ctx.close();
        rows.push(`| ${theme} | ${width} | ${n1}/${n2}/${n3} |`);
      }
    }

    // ---------------------------------------------------------------- 키보드 흐름 (라이트 1440)
    {
      const fake = createMappingFake();
      const { ctx, page } = await newPage(browser, 'light', 1440, msgs, 'keyboard', 'INTEGRATION_OPERATOR', fake);
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      await homeReady(page);
      const reachedItem = await tabTo(page, () => document.activeElement?.getAttribute('href') === '/admin/integrations?request=ir-1');
      steps.push(`홈: Tab으로 조치 필요 항목 링크 도달: ${reachedItem}`);
      if (!reachedItem) fail('키보드: 홈 항목 링크에 닿지 못함');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/admin\/integrations\?request=ir-1$/);
      steps.push(`홈: Enter → ${new URL(page.url()).pathname}${new URL(page.url()).search}`);

      await page.goto(`${base}/admin/erp-mapping`, { waitUntil: 'networkidle' });
      await listReady(page);
      const reachedRow = await tabTo(page, () => document.activeElement?.getAttribute('data-focus-key') === 'row-p-2');
      steps.push(`매핑: Tab으로 p-2 행 버튼 도달: ${reachedRow}`);
      if (!reachedRow) fail('키보드: 매핑 행 버튼에 닿지 못함');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.c-layer input');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.c-layer'));
      const back = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key'));
      steps.push(`매핑: Esc → 초점 ${back}`);
      if (back !== 'row-p-2') fail(`Esc 뒤 초점이 연 행이 아님: ${back}`);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.c-layer input');
      await page.keyboard.type('ERP-I-EA-0002');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !document.querySelector('.c-layer'));
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-focus-key') === 'row-p-2');
      const put = fake.log.filter((r) => r.method === 'PUT').at(-1);
      steps.push(`매핑: 저장 PUT ${put?.path} If-Match ${put?.headers['if-match']} 멱등 키 ${put?.headers['idempotency-key'] ? '있음' : '없음'} → 초점 그 행`);
      if (put?.headers['if-match'] !== '"0"' || !put?.headers['idempotency-key']) fail(`매핑 PUT 헤더 불일치: ${JSON.stringify(put?.headers)}`);
      await ctx.close();
    }

    writeFileSync(
      path.join(OUT, 'summary.md'),
      ['# 홈·ERP 매핑 점검 브라우저 확인 (P6-FE-b)', '', `실행 ${new Date().toISOString()}`, '', '가짜 응답(계약 기준 고정 데이터·고정 시각) — 실서버 대조 아님.', '', '| 테마 | 폭 | 대비 검사 항목 수(홈/목록/창) |', '|---|---|---|', ...rows, '', '## 키보드 흐름', '', ...steps.map((s) => `- ${s}`), '', `## 콘솔 오류·경고: ${msgs.length}건`, ...msgs.map((m) => `- ${m}`), '', `## 실패: ${failures.length + msgs.length}건`, ...failures.map((f) => `- ${f}`), ''].join('\n'),
    );
    for (const m of msgs) fail(`콘솔: ${m}`);
  } finally {
    await browser.close();
    server.httpServer.close();
  }
  if (failures.length) {
    console.error(`[home-mapping-check] 실패 ${failures.length}건\n` + failures.map((f) => ' - ' + f).join('\n'));
    process.exit(1);
  }
  console.log(`[home-mapping-check] 통과 — ${rows.length}개 조합, 결과 docs/home-mapping-check/summary.md`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
