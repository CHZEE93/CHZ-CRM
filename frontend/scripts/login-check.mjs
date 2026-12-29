// FE-04 로그인·세션 만료 모달 확인 — devtools 모드로 따로 빌드해(운영 dist는 건드리지 않는다) 실제 브라우저(Playwright Chromium)로 연다.
// 백엔드 대신 Playwright route가 `/api/v1/auth/*`(scripts/mock-auth.mjs)를 답한다. 실제 백엔드 대조는 tests/live-backend.test.ts(ci.sh live).
//
// 사용: npm run login-check
// 결과: docs/login-check/summary.md · contrast.md, 스크린샷 docs/screenshots/login-*.png
//
// 확인하는 것
//  1. 라이트·다크 × 1440·390: 로그인 화면(미인증 /accounts → /login), 로그인 실패(401)·계정 잠금(429)·IP 제한(429) 안내, 세션 만료 모달(활동 기록 모달 위)
//     — 콘솔 오류·경고 0, 페이지 가로 스크롤 없음, 그려진 값 기준 대비 전수 검사(4.5:1, 승인 예외만 남는지)
//  2. 키보드만으로 로그인(이메일 초점 → 입력 → Tab → 비밀번호 → Enter) → 원래 가려던 경로로 복귀
//  3. 세션 만료: 입력 중이던 내용 유지, 초점이 비밀번호 칸, 키보드로 재로그인 → 모달 닫힘·입력 유지·초점 복귀, 원 요청 자동 재전송 없음
//     다른 사용자로 재로그인하면 이탈 확인 없이 이전 화면·입력이 내려가고(프레임마다 확인) 뒤로 가기로도 돌아가지 않는다
//     검색 확정(Enter) 직후 이동, 자동 검색 확정(입력 멈춤 약 300ms)과 겹친 이동, 영업기회 행 클릭 직후 이동(실제 키·마우스, CPU 1·10배) 뒤
//     다른 사용자가 뒤로 가기로 어디에 닿아도 이전 사용자의 검색어·레코드 id가 없고, 주소 직접 열기·새로 고침은 그대로 열리며,
//     전환 없는 탭의 뒤로 가기는 보던 화면으로 돌아간다(QA2-P6-04). 영업기회 응답은 opportunity-check와 같은 가짜 응답 계층
//  4. 로그인 화면(.p-app 밖)에도 대비 보정 규칙이 적용되는지(오류 글자·링크색)
//  5. 비밀번호 변경 화면(P4-C-FE): mustChangePassword 세션이 어느 주소로 들어와도 변경 화면으로, 업무 API 호출 0, 키보드 통과(현재→새→확인→변경),
//     422 다중 필드 안내·초점, 확인 칸 불일치, 성공 뒤 원래 경로 복귀 + 알림, 로그아웃. 스크린샷은 빈 칸 또는 가려진 상태만(가상 값)
// 실패(콘솔 오류·가로 스크롤·예외 아닌 대비 미달·초점·키보드 실패)가 하나라도 있으면 종료 코드 1.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, preview } from 'vite';
import { contrastInPage } from './contrast-in-page.mjs';
import { jsonResponse, mockAuth, problem } from './mock-auth.mjs';
import { hasOverflow } from './overflow-in-page.mjs';

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(FRONTEND_DIR, 'docs/screenshots');
const OUT = path.join(FRONTEND_DIR, 'docs/login-check');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(OUT, { recursive: true });

const WIDTHS = [1440, 390];
const THEMES = ['light', 'dark'];
const FORMS = '/dev/forms';
// 검사용 가짜 비밀번호(저장소·로그에 남겨도 되는 값이 아니라 이 스크립트 안에서만 쓰는 임의 문자열)
const PASSWORD = 'check-only-pw-1';

const failures = [];
const fail = (m) => failures.push(m);
const consoleMsgs = [];
const contrast = [];
const rows = [];

async function newPage(browser, theme, width, label, auth = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 860 }, colorScheme: theme });
  const state = await mockAuth(ctx, auth);
  const probe = { status: 401, calls: 0 };
  await ctx.route('**/api/v1/probe', (route) => {
    probe.calls += 1;
    return route.fulfill(jsonResponse(probe.status, problem(probe.status, 'SESSION_EXPIRED', '세션이 만료되었습니다.')));
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    // 모의 응답의 4xx는 브라우저가 자원 오류로 콘솔에 남긴다(의도한 401·429) — 앱 오류가 아니다
    if (/Failed to load resource: the server responded with a status of (401|422)/.test(m.text())) return;
    // 429는 로그인·비밀번호 변경 요청 주소에서만 기대한다
    if (/Failed to load resource: the server responded with a status of 429/.test(m.text()) && /\/api\/v1\/auth\/(login|password)$/.test(m.location().url)) return;
    if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(`${label} [${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleMsgs.push(`${label} [pageerror] ${e.message}`));
  return { ctx, page, state, probe };
}

const scan = async (page, theme, screen) => {
  const rs = await page.evaluate(contrastInPage);
  for (const r of rs) contrast.push({ theme, screen, ...r });
};
const shot = (page, name, width, theme) => page.screenshot({ path: path.join(SHOTS, `login-${name}-${width}-${theme}.png`) });
const noHScroll = async (page, label) => {
  if (await hasOverflow(page)) fail(`${label}: 페이지 가로 스크롤`);
};
const active = (page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    return a && a !== document.body ? { tag: a.tagName.toLowerCase(), type: a.getAttribute('type'), label: a.id ? document.querySelector(`label[for="${a.id}"]`)?.textContent ?? '' : a.textContent?.trim().slice(0, 20), inLayer: !!a.closest('.c-layer') } : { tag: 'body' };
  });
const row = (screen, theme, width, ok, note = '') => rows.push({ screen, theme, width, ok, note });

/**
 * QA2-P6-04: 화면이 그려지기 전에 다음 메뉴로 간 방문 기록도 다른 사용자에게 검색어·레코드 id를 보이지 않는다.
 * 이동은 모두 실제 입력으로 잇는다. 검색어는 이 점검의 가상 값이다.
 * kind: enter(검색 확정 직후) | debounce(자동 확정 시점과 겹침) | row(행 클릭 직후)
 */
const HISTORY_CASES = [
  { kind: 'enter', rate: 1, waits: [0, 0, 0, 0] },
  { kind: 'enter', rate: 10, waits: [100, 100, 100, 100] },
  { kind: 'debounce', rate: 1, waits: [270, 280, 290, 294, 297, 300, 303, 306, 310, 320, 330, 340] },
  { kind: 'row', rate: 1, waits: [0, 0, 20, 50] },
  { kind: 'row', rate: 10, waits: [0, 0, 100, 100] },
];
const WORD = 'QA6A';

async function loadOpportunityFake() {
  await build({
    root: FRONTEND_DIR,
    configFile: false,
    logLevel: 'warn',
    build: { ssr: 'src/dev/opportunity/fakeOpportunityServer.ts', outDir: '.compare-tmp/fake-login-opportunity', emptyOutDir: true, minify: false, rollupOptions: { output: { entryFileNames: 'fake.mjs', format: 'es' } } },
  });
  return import(pathToFileURL(path.join(FRONTEND_DIR, '.compare-tmp/fake-login-opportunity/fake.mjs')).href);
}

async function historyOwnerFlow(browser, base, fake, { kind, rate, waits }) {
  const lbl = `history/${kind}/${rate}x`;
  const { ctx, page, state } = await newPage(browser, 'light', 1440, lbl, {});
  const server = fake.createFakeOpportunityServer({ role: 'rep' });
  await ctx.route(/\/api\/v1\/(opportunities|pipeline-stages|accounts|contacts)(\/|\?|$)/, async (route) => {
    const req = route.request();
    const res = await server.fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postData() ?? undefined });
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.text() });
  });
  const address = () => page.evaluate(() => decodeURIComponent(location.pathname + location.search));
  /** 이전 사용자의 것: 주소의 검색어·영업기회 id, 검색 칸의 값, 링크에 남은 검색어 */
  const exposed = () =>
    page.evaluate((w) => {
      const url = decodeURIComponent(location.pathname + location.search);
      return (
        url.includes(w) ||
        /^\/opportunities\/./.test(url) ||
        [...document.querySelectorAll('input')].some((i) => i.value.includes(w)) ||
        [...document.querySelectorAll('a')].some((a) => decodeURIComponent(a.getAttribute('href') ?? '').includes(w))
      );
    }, WORD);
  const menu = (name) => page.locator('nav[aria-label="주 메뉴"]').getByRole('link', { name, exact: true }).first();
  await page.goto(`${base}/opportunities`, { waitUntil: 'networkidle' });
  const at = {};
  for (const n of ['Lead', '대시보드', '영업기회']) {
    const b = await menu(n).boundingBox();
    at[n] = [b.x + b.width / 2, b.y + b.height / 2];
  }
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  for (const [i, wait] of waits.entries()) {
    await page.mouse.click(...at['영업기회']);
    await page.waitForTimeout(400 + 150 * rate);
    if (kind === 'row') {
      const cell = await page.locator('tr[data-row-id]').first().boundingBox();
      await page.mouse.click(cell.x + 20, cell.y + cell.height / 2);
      if (wait) await page.waitForTimeout(wait);
      await page.mouse.click(...at['대시보드']);
    } else {
      await page.getByLabel('영업기회 검색').click();
      await page.keyboard.insertText(`${WORD} ${i}`);
      if (kind === 'enter') await page.keyboard.press('Enter');
      if (wait) await page.waitForTimeout(wait);
      await page.mouse.click(...at.Lead);
      if (kind === 'enter' && wait) await page.waitForTimeout(wait);
      await page.mouse.click(...at['대시보드']);
    }
    await page.waitForTimeout(500 + 150 * rate);
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  // 전환 전: 같은 사용자의 뒤로 가기는 표시 때문에 홈으로 튕기지 않는다
  await page.evaluate(() => history.back());
  await page.waitForTimeout(500);
  const own = await address();
  if (own === '/') fail(`${lbl} 전환 없는 탭의 뒤로 가기가 첫 화면으로 감`);
  await page.evaluate(() => history.forward());
  await page.waitForTimeout(500);

  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await page.waitForSelector('[data-slot="login-form"]');
  state.role = 'SALES_MANAGER';
  await page.getByLabel('이메일').fill('manager@example.invalid');
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForSelector('nav[aria-label="주 메뉴"]');
  await page.waitForTimeout(500);

  const top = await page.evaluate(() => navigation.currentEntry.index);
  const hot = await page.evaluate((w) => navigation.entries().filter((e) => decodeURIComponent(e.url).includes(w) || /\/opportunities\/./.test(e.url)).length, WORD);
  if (!hot) fail(`${lbl} 검색어·id가 든 방문 기록이 만들어지지 않아 점검이 성립하지 않음`);
  const leaks = [];
  for (let k = 1; k <= top; k += 1) {
    await page.evaluate((x) => history.go(-x), k);
    await page.waitForTimeout(300);
    if (await exposed()) leaks.push(`-${k} ${await address()}`);
    const now = await page.evaluate(() => navigation.currentEntry.index);
    if (now !== top) {
      await page.evaluate((x) => history.go(x), top - now);
      await page.waitForTimeout(200);
    }
  }
  if (leaks.length) fail(`${lbl} 다른 사용자의 뒤로 가기에 이전 사용자의 검색어·id가 보임 ${leaks.length}곳: ${leaks.slice(0, 3).join(', ')}`);
  row(`이동이 겹친 뒤 다른 사용자 뒤로 가기(${kind})에 검색어·id 없음`, 'light', 1440, !leaks.length, `CPU ${rate}배 · 시도 ${waits.length} · 검색어·id가 든 기록 ${hot} · 뒤로 ${top}곳 · 노출 ${leaks.length}`);

  if (kind === 'enter') {
    // 주소 직접 열기·새로 고침은 지금 사용자의 것
    await page.goto(`${base}/opportunities?q=own`, { waitUntil: 'networkidle' });
    await page.reload({ waitUntil: 'networkidle' });
    const direct = await address();
    if (direct !== '/opportunities?q=own') fail(`${lbl} 주소 직접 열기·새로 고침이 그대로 열리지 않음: ${direct}`);
    // 표시 없는 항목에 다른 문서에서 뒤로 가기(back_forward) → 첫 화면
    await page.evaluate((w) => History.prototype.replaceState.call(history, { usr: null, key: 'raw', idx: 0 }, '', `/opportunities?q=${w}`), WORD);
    await page.goto(`${base}/leads`, { waitUntil: 'networkidle' });
    await page.goBack({ waitUntil: 'networkidle' });
    const back = await address();
    if (back.includes(WORD)) fail(`${lbl} 표시 없는 항목으로 새 문서 뒤로 가기에 검색어가 남음: ${back}`);
    row('주소 직접 열기·새로 고침 유지, 표시 없는 항목 뒤로 가기는 첫 화면', 'light', 1440, direct === '/opportunities?q=own' && !back.includes(WORD), `CPU ${rate}배 · ${direct} · ${back}`);
  }
  await ctx.close();
}

async function main() {
  const outDir = path.join(FRONTEND_DIR, '.compare-tmp/dist-login');
  await build({ root: FRONTEND_DIR, mode: 'devtools', logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const server = await preview({ root: FRONTEND_DIR, build: { outDir }, preview: { port: 4796, strictPort: false, open: false }, logLevel: 'silent' });
  const base = server.resolvedUrls.local[0].replace(/\/$/, '');
  const browser = await chromium.launch();
  try {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const label = `${theme}/${width}`;

        // ---------------------------------------------- 1·2. 로그인 화면, 실패 안내, 키보드 로그인
        {
          const { ctx, page, state } = await newPage(browser, theme, width, label, {});
          state.authenticated = false;
          await page.goto(`${base}/accounts?x=1`, { waitUntil: 'networkidle' });
          await page.waitForSelector('[data-slot="login-form"]');
          if (new URL(page.url()).pathname !== '/login') fail(`${label} 미인증 /accounts가 /login으로 가지 않음: ${page.url()}`);
          await noHScroll(page, `${label} 로그인`);
          await scan(page, theme, `로그인 ${width}`);
          await shot(page, 'page', width, theme);
          // FE-05: 로그인 전에도 화면 테마 3선택지(ThemeSetting) — 바꾸면 저장되고, 바꾼 테마에서 다시 대비를 잰다
          {
            const grp = page.getByRole('radiogroup', { name: '화면 테마' });
            const names = await grp.locator('[role=radio]').allInnerTexts();
            if (JSON.stringify(names) !== JSON.stringify(['시스템 설정 따름', '라이트', '다크'])) fail(`${label} 로그인 화면 테마 선택지: ${names}`);
            const other = theme === 'dark' ? '라이트' : '다크';
            await grp.getByRole('radio', { name: other, exact: true }).click();
            const got = await page.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('chz-crm-theme')]);
            if (got[0] !== (theme === 'dark' ? 'light' : 'dark') || got[1] !== (theme === 'dark' ? 'light' : 'dark')) fail(`${label} 로그인 화면 테마 전환/저장: ${got}`);
            await noHScroll(page, `${label} 로그인(테마 전환 뒤)`);
            await scan(page, got[0], `로그인 ${width} (화면에서 ${other}로 전환)`);
            await grp.getByRole('radio', { name: '시스템 설정 따름', exact: true }).click();
            await page.getByLabel('이메일').focus();
          }
          const a0 = await active(page);
          if (!(a0.tag === 'input' && a0.type === 'email')) fail(`${label} 로그인 화면 첫 초점이 이메일 칸이 아님: ${JSON.stringify(a0)}`);
          const btn = page.getByRole('button', { name: '로그인', exact: true });
          if (!(await btn.isDisabled())) fail(`${label} 빈 입력인데 로그인 버튼이 비활성이 아님`);

          // 실패 3종: 이메일은 남고 비밀번호는 비워지며 안내가 보인다
          const modes = [
            ['bad', '이메일 또는 비밀번호가 올바르지 않습니다.', 'fail-401'],
            ['lock', '로그인 시도가 많아 잠시 잠겼습니다.', 'fail-lock'],
            ['ip', '요청이 많습니다. 잠시 후 다시 시도하세요.', 'fail-ip'],
          ];
          for (const [mode, text, shotName] of modes) {
            state.loginMode = mode;
            const email = page.getByLabel('이메일');
            await email.fill('rep@example.invalid');
            await page.getByLabel('비밀번호').fill(PASSWORD);
            await page.keyboard.press('Enter');
            await page.waitForSelector('[data-slot="form-banner"]');
            const banner = (await page.locator('[data-slot="form-banner"]').innerText()).replace(/\s+/g, ' ');
            if (!banner.includes(text)) fail(`${label} ${mode}: 안내 문구가 다름 — ${banner}`);
            if (mode !== 'bad' && !(await page.locator('[data-slot="login-retry"]').innerText()).includes('45초')) fail(`${label} ${mode}: 남은 시간 표시 없음`);
            if (/(5|10|15|20)회|(?<!\d)(1|5|15)분/.test(banner)) fail(`${label} ${mode}: 문구에 수치 고정`);
            if ((await page.getByLabel('비밀번호').inputValue()) !== '') fail(`${label} ${mode}: 실패 뒤 비밀번호가 비워지지 않음`);
            if ((await page.getByLabel('이메일').inputValue()) !== 'rep@example.invalid') fail(`${label} ${mode}: 이메일이 유지되지 않음`);
            const f = await active(page);
            if (!(await page.evaluate(() => document.activeElement?.getAttribute('data-slot') === 'form-banner'))) fail(`${label} ${mode}: 오류 뒤 초점이 안내 배너가 아님 — ${JSON.stringify(f)}`);
            await noHScroll(page, `${label} ${mode}`);
            await scan(page, theme, `로그인 실패(${mode}) ${width}`);
            await shot(page, shotName, width, theme);
            row(`로그인 ${mode}`, theme, width, true, banner.slice(0, 60));
          }

          // 키보드만으로 로그인: 이메일에서 시작 → Tab → 비밀번호 → Enter
          state.loginMode = 'ok';
          await page.getByLabel('이메일').focus();
          await page.keyboard.press('Control+A');
          await page.keyboard.type('rep@example.invalid');
          await page.keyboard.press('Tab');
          const a1 = await active(page);
          if (!(a1.tag === 'input' && a1.type === 'password')) fail(`${label} Tab 뒤 초점이 비밀번호 칸이 아님: ${JSON.stringify(a1)}`);
          await page.keyboard.type(PASSWORD);
          await page.keyboard.press('Enter');
          await page.waitForSelector('nav[aria-label="주 메뉴"]');
          const after = new URL(page.url());
          if (after.pathname + after.search !== '/accounts?x=1') fail(`${label} 로그인 뒤 원래 경로로 돌아오지 않음: ${after.pathname}${after.search}`);
          row('키보드만으로 로그인 → 원래 경로 복귀', theme, width, after.pathname + after.search === '/accounts?x=1', after.pathname + after.search);
          await ctx.close();
        }

        // ---------------------------------------------- 3. 세션 만료 모달 (활동 기록 모달 위, 입력 유지)
        {
          const { ctx, page, probe } = await newPage(browser, theme, width, `${label}/expired`, {});
          await page.goto(base + FORMS, { waitUntil: 'networkidle' });
          await page.waitForSelector('[data-dev-forms]', { timeout: 15000 });
          await page.getByRole('button', { name: '활동 기록', exact: true }).click();
          await page.waitForSelector('.p-modal');
          const title = page.getByLabel('제목', { exact: true });
          await title.fill('요구 사양 확인');
          await page.evaluate(() => window.__chzDevApi.get('/probe').catch(() => {}));
          const dialog = page.getByRole('dialog', { name: '로그인이 필요합니다. 다시 로그인해주세요.' });
          await dialog.waitFor();
          await page.mouse.move(2, 2);
          const f1 = await active(page);
          if (!(f1.tag === 'input' && f1.type === 'password' && f1.inLayer)) fail(`${label} 만료 모달 첫 초점이 비밀번호 칸이 아님: ${JSON.stringify(f1)}`);
          if ((await dialog.getByLabel('이메일').inputValue()) !== 'sales_rep@example.invalid') fail(`${label} 만료 모달에 이메일이 채워지지 않음`);
          if (new URL(page.url()).pathname !== FORMS) fail(`${label} 만료 뒤 경로가 바뀜: ${page.url()}`);
          if ((await title.inputValue()) !== '요구 사양 확인') fail(`${label} 만료 모달이 뜬 뒤 입력이 사라짐`);
          // 모달이 화면 안, 본문 가로 넘침 없음
          const box = await dialog.boundingBox();
          const vw = await page.evaluate(() => window.innerWidth);
          if (!box || box.x < -0.5 || box.x + box.width > vw + 0.5) fail(`${label} 만료 모달이 화면을 벗어남: ${JSON.stringify(box)}`);
          await noHScroll(page, `${label} 만료 모달`);
          if ((await dialog.getByRole('radiogroup', { name: '화면 테마' }).count()) !== 0) fail(`${label} 세션 만료 모달에 테마 선택이 있음`);
          await scan(page, theme, `세션 만료 모달 ${width}`);
          await shot(page, 'expired', width, theme);
          // Esc로 닫히지 않는다
          await page.keyboard.press('Escape');
          if (!(await dialog.isVisible())) fail(`${label} Esc로 만료 모달이 닫힘`);
          // 키보드로 재로그인
          await page.keyboard.type(PASSWORD);
          await page.keyboard.press('Enter');
          await dialog.waitFor({ state: 'detached' });
          if ((await title.inputValue()) !== '요구 사양 확인') fail(`${label} 재로그인 뒤 입력이 사라짐`);
          const f2 = await active(page);
          if (!(f2.tag === 'input' && f2.label.startsWith('제목'))) fail(`${label} 재로그인 뒤 초점이 열기 전 칸(제목)으로 돌아오지 않음: ${JSON.stringify(f2)}`);
          if (probe.calls !== 1) fail(`${label} 원 요청이 자동 재전송됨(호출 ${probe.calls}회)`);
          row('세션 만료 → 모달 → 키보드 재로그인 → 입력·초점 유지', theme, width, true, `probe ${probe.calls}회`);
          await ctx.close();
        }

        // ---------------------------------------------- 3-2. 만료 모달에서 다른 사용자로 로그인 → 이전 화면·입력이 남지 않는다
        {
          const lbl = `${label}/switch`;
          const { ctx, page, state } = await newPage(browser, theme, width, lbl, {});
          await page.goto(base + FORMS, { waitUntil: 'networkidle' });
          await page.waitForSelector('[data-dev-forms]', { timeout: 15000 });
          await page.getByRole('button', { name: '활동 기록', exact: true }).click();
          await page.waitForSelector('.p-modal');
          await page.getByLabel('제목', { exact: true }).fill('이전 사용자의 입력');
          await page.evaluate(() => window.__chzDevApi.get('/probe').catch(() => {}));
          const dialog = page.getByRole('dialog', { name: '로그인이 필요합니다. 다시 로그인해주세요.' });
          await dialog.waitFor();
          state.role = 'SALES_MANAGER'; // 로그인 응답의 사용자 id가 달라진다
          await page.keyboard.type(PASSWORD);
          // 만료 창이 내려간 뒤의 모든 프레임에서 이전 사용자의 입력이 그려졌는지 본다
          await page.evaluate(() => {
            window.__switch = { frames: 0, leaked: 0 };
            const look = () => {
              if (!document.querySelector('[data-slot="session-expired-form"]')) {
                window.__switch.frames += 1;
                if ([...document.querySelectorAll('input,textarea')].some((i) => i.value.includes('이전 사용자의 입력'))) window.__switch.leaked += 1;
              }
              if (window.__switch.frames < 60) requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
          });
          await page.keyboard.press('Enter');
          await dialog.waitFor({ state: 'detached' });
          await page.waitForFunction(() => window.__switch.frames >= 60);
          const seen = await page.evaluate(() => window.__switch);
          const at = new URL(page.url()).pathname;
          const modals = await page.locator('.p-modal').count();
          if (seen.leaked) fail(`${lbl} 다른 사용자에게 이전 입력이 ${seen.leaked}프레임 보임`);
          if (at !== '/') fail(`${lbl} 다른 사용자 로그인 뒤 경로가 /가 아님: ${at}`);
          if (modals) fail(`${lbl} 다른 사용자 로그인 뒤 창이 남음(${modals}개)`);
          await page.goBack();
          await page.waitForFunction(() => location.pathname === '/', null, { timeout: 5000 }).catch(() => fail(`${lbl} 뒤로 가기로 이전 사용자의 주소에 머묾: ${page.url()}`));
          row('세션 만료 → 다른 사용자 로그인 → 이전 화면·입력 없음, 뒤로 가기 차단', theme, width, !seen.leaked && at === '/' && !modals, `${seen.frames}프레임 중 노출 ${seen.leaked}`);
          await ctx.close();
        }

        // ---------------------------------------------- 5. 비밀번호 변경 강제 화면 (P4-C-FE)
        {
          const lbl = `${label}/pwchange`;
          const { ctx, page, state } = await newPage(browser, theme, width, lbl, { role: 'SALES_REP' });
          state.mustChange = true;
          const businessCalls = [];
          page.on('request', (r) => {
            const p = new URL(r.url()).pathname;
            if (p.startsWith('/api/v1/') && !p.startsWith('/api/v1/auth/')) businessCalls.push(`${r.method()} ${p}`);
          });
          await page.goto(`${base}/accounts?x=1`, { waitUntil: 'networkidle' });
          await page.waitForSelector('[data-slot="password-change-form"]');
          if (new URL(page.url()).pathname !== '/password-change') fail(`${lbl} mustChange 세션이 변경 화면으로 가지 않음: ${page.url()}`);
          if ((await page.locator('nav[aria-label="주 메뉴"]').count()) !== 0) fail(`${lbl} 변경 화면에 셸 메뉴가 보임`);
          // 직접 주소(새로 고침)도 같다
          await page.reload({ waitUntil: 'networkidle' });
          await page.waitForSelector('[data-slot="password-change-form"]');
          if (businessCalls.length) fail(`${lbl} 변경 화면 진입 중 업무 API 호출: ${businessCalls.join(', ')}`);
          const f0 = await active(page);
          if (!(f0.tag === 'input' && f0.type === 'password' && f0.label.startsWith('현재 비밀번호'))) fail(`${lbl} 첫 초점이 현재 비밀번호 칸이 아님: ${JSON.stringify(f0)}`);
          const types = await page.evaluate(() => [...document.querySelectorAll('[data-slot="password-change-form"] input')].map((i) => `${i.type}/${i.autocomplete}`));
          if (JSON.stringify(types) !== JSON.stringify(['password/current-password', 'password/new-password', 'password/new-password'])) fail(`${lbl} 입력 종류·autocomplete: ${types}`);
          await noHScroll(page, `${lbl} 변경 화면`);
          await scan(page, theme, `비밀번호 변경 ${width}`);
          await shot(page, 'pwchange-page', width, theme); // 빈 칸

          // 422 다중 필드: 입력(가려진 값) 유지, 첫 오류 칸으로 초점
          state.passwordMode = 'invalid';
          await page.keyboard.type(PASSWORD);
          await page.keyboard.press('Tab');
          await page.keyboard.type(`${PASSWORD}-new`);
          await page.keyboard.press('Tab');
          await page.keyboard.type(`${PASSWORD}-new`);
          await page.keyboard.press('Enter');
          await page.waitForSelector('[data-field="currentPassword"] .p-hint.err');
          if (!(await page.locator('[data-field="newPassword"] .p-hint.err').count())) fail(`${lbl} 422 새 비밀번호 필드 오류가 한 번에 안 보임`);
          const f1 = await active(page);
          if (!(f1.tag === 'input' && f1.label.startsWith('현재 비밀번호'))) fail(`${lbl} 422 뒤 초점이 첫 오류 칸이 아님: ${JSON.stringify(f1)}`);
          if ((await page.getByLabel('현재 비밀번호').inputValue()) !== PASSWORD) fail(`${lbl} 422 뒤 입력이 유지되지 않음`);
          await noHScroll(page, `${lbl} 422`);
          await scan(page, theme, `비밀번호 변경 422 ${width}`);
          await shot(page, 'pwchange-fail-422', width, theme); // 값은 가려진 점

          // 429 ACCOUNT_LOCKED: 그 자리에서 변경 잠금 안내 하나(전역 문구·로그인 잠금 문구 없음) + 남은 시간, 입력 비움, 초점은 배너, 로그아웃 가능
          state.passwordMode = 'lock';
          await page.getByLabel('현재 비밀번호').fill(PASSWORD);
          await page.getByLabel('새 비밀번호', { exact: true }).fill(`${PASSWORD}-new`);
          await page.getByLabel('새 비밀번호 확인').fill(`${PASSWORD}-new`);
          await page.keyboard.press('Enter');
          await page.waitForSelector('[data-slot="form-banner"]');
          const lockBanner = (await page.locator('[data-slot="form-banner"]').innerText()).replace(/\s+/g, ' ');
          if (!lockBanner.includes('비밀번호를 변경할 수 없습니다')) fail(`${lbl} 429 안내 문구가 다름 — ${lockBanner}`);
          if (/로그인|요청이 많습니다|(5|10|15|20)회|(?<!\d)(1|5|15)분/.test(lockBanner)) fail(`${lbl} 429 안내에 로그인·전역 문구·수치가 섞임 — ${lockBanner}`);
          if ((await page.locator('[data-slot="form-banner"]').count()) !== 1) fail(`${lbl} 429 안내가 둘 이상`);
          if (!(await page.locator('[data-slot="login-retry"]').innerText()).includes('45초')) fail(`${lbl} 429 남은 시간 표시 없음`);
          if (new URL(page.url()).pathname !== '/password-change') fail(`${lbl} 429 뒤 화면이 바뀜: ${page.url()}`);
          if (!(await page.evaluate(() => document.activeElement?.getAttribute('data-slot') === 'form-banner'))) fail(`${lbl} 429 뒤 초점이 안내 배너가 아님`);
          for (const n of ['현재 비밀번호', '새 비밀번호 확인']) if ((await page.getByLabel(n).inputValue()) !== '') fail(`${lbl} 429 뒤 ${n} 칸이 비워지지 않음`);
          if (await page.getByRole('button', { name: '로그아웃', exact: true }).isDisabled()) fail(`${lbl} 429 뒤 로그아웃이 막힘`);
          await noHScroll(page, `${lbl} 429`);
          await scan(page, theme, `비밀번호 변경 429 ${width}`);
          await shot(page, 'pwchange-fail-429', width, theme); // 빈 칸
          // 잠금이 풀린 뒤(서버 응답 바뀜) 다시 제출하면 이전 시나리오로 이어진다: 422 상태를 복원
          state.passwordMode = 'invalid';
          await page.getByLabel('현재 비밀번호').fill(PASSWORD);
          await page.getByLabel('새 비밀번호', { exact: true }).fill(`${PASSWORD}-new`);
          await page.getByLabel('새 비밀번호 확인').fill(`${PASSWORD}-new`);
          await page.keyboard.press('Enter');
          await page.waitForSelector('[data-field="currentPassword"] .p-hint.err');

          // 확인 칸 불일치는 화면 검증(요청 없음)
          await page.getByLabel('새 비밀번호 확인').fill(`${PASSWORD}-x`);
          const before = state.calls.filter((c) => c.endsWith('/auth/password')).length;
          await page.keyboard.press('Enter');
          await page.waitForSelector('[data-field="confirmPassword"] .p-hint.err');
          if (state.calls.filter((c) => c.endsWith('/auth/password')).length !== before) fail(`${lbl} 확인 칸 불일치인데 요청이 나감`);

          // 성공: 확인 칸을 맞추고 제출 → 원래 경로 + 알림
          state.passwordMode = 'ok';
          await page.getByLabel('새 비밀번호 확인').fill(`${PASSWORD}-new`);
          await page.keyboard.press('Enter');
          await page.waitForSelector('nav[aria-label="주 메뉴"]');
          const back = new URL(page.url());
          if (back.pathname + back.search !== '/accounts?x=1') fail(`${lbl} 변경 뒤 원래 경로로 돌아오지 않음: ${back.pathname}${back.search}`);
          await page.getByText('비밀번호를 바꿨습니다.').waitFor();
          row('비밀번호 변경 강제: 진입 차단·422·불일치·성공 복귀', theme, width, true, `${back.pathname}${back.search}`);
          await ctx.close();
        }

        // 로그아웃 출구
        {
          const lbl = `${label}/pwchange-logout`;
          const { ctx, page, state } = await newPage(browser, theme, width, lbl, { role: 'SALES_REP' });
          state.mustChange = true;
          await page.goto(`${base}/`, { waitUntil: 'networkidle' });
          await page.waitForSelector('[data-slot="password-change-form"]');
          await page.getByRole('button', { name: '로그아웃', exact: true }).click();
          await page.waitForSelector('[data-slot="login-form"]');
          if (new URL(page.url()).pathname !== '/login') fail(`${lbl} 로그아웃 뒤 로그인 화면이 아님`);
          if (!state.calls.includes('POST /api/v1/auth/logout')) fail(`${lbl} 서버 세션 종료 요청 없음`);
          row('변경 화면 로그아웃 → 로그인', theme, width, true);
          await ctx.close();
        }
      }
    }
    const fake = await loadOpportunityFake();
    for (const c of HISTORY_CASES) await historyOwnerFlow(browser, base, fake, c);
  } finally {
    await browser.close();
    await server.close();
  }

  // 대비: 승인 예외(비활성 컨트롤·Primary 버튼 글자·placeholder 등)만 남아야 한다
  const bad = contrast.filter((r) => !r.exception && r.ratio !== null && r.ratio < r.need);
  for (const r of bad) fail(`대비 미달 ${r.theme}/${r.screen}: ${String(r.text).slice(0, 30)} ${r.fg} on ${r.bg} = ${r.ratio} (필요 ${r.need})`);
  for (const m of consoleMsgs) fail(`콘솔: ${m}`);

  const exceptions = new Map();
  for (const r of contrast.filter((x) => x.exception)) exceptions.set(r.exception, (exceptions.get(r.exception) ?? 0) + 1);
  const md = [
    '# FE-04 로그인·세션 만료 확인',
    '',
    `- 실행 ${new Date().toISOString()} · Chromium ${chromium.name()} · 라이트·다크 × 1440·390 · 모의 응답(scripts/mock-auth.mjs)`,
    `- 결과: ${failures.length ? `**실패 ${failures.length}건**` : '**통과**'} · 콘솔 오류·경고 ${consoleMsgs.length}건 · 대비 검사 ${contrast.length}개 텍스트 중 미달(예외 제외) ${bad.length}건`,
    '',
    '## 흐름',
    '',
    '| 화면 | 테마 | 폭 | 결과 | 비고 |',
    '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.screen} | ${r.theme} | ${r.width} | ${r.ok ? '통과' : '실패'} | ${r.note.replace(/\|/g, '/')} |`),
    '',
    '## 승인 예외(대비)',
    '',
    ...(exceptions.size ? [...exceptions].map(([k, n]) => `- ${k}: ${n}개`) : ['- 없음']),
    '',
    ...(failures.length ? ['## 실패', '', ...failures.map((f) => `- ${f}`)] : []),
  ].join('\n');
  writeFileSync(path.join(OUT, 'summary.md'), md + '\n');
  writeFileSync(
    path.join(OUT, 'contrast.md'),
    ['# 대비 전수 검사 (그려진 값 기준)', '', '| 테마 | 화면 | 글자 | 글자색 | 배경 | 비율 | 예외 |', '|---|---|---|---|---|---|---|', ...contrast.map((r) => `| ${r.theme} | ${r.screen} | ${String(r.text ?? '').slice(0, 24).replace(/\|/g, '/')} | ${r.fg} | ${r.bg} | ${r.ratio} | ${r.exception ?? ''} |`)].join('\n') + '\n',
  );
  if (failures.length) {
    console.error(`✗ login-check 실패 ${failures.length}건\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`✓ login-check 통과 — ${rows.length}개 흐름, 대비 ${contrast.length}개 텍스트, 콘솔 오류 0 (docs/login-check/summary.md)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
