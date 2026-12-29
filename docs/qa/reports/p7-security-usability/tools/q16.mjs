// P7-QA-16 검색 직후 메뉴를 눌렀을 때의 주소. 목록 5 × 간격 6 × 5회 × 감속 2 = 300회(약 10분). QA_LISTS로 나눠 돌릴 수 있다
import { D, ENGINE, go, pathOf, scenario, sleep } from './lib.mjs';
import { openMenus } from './ui.mjs';
const WORD = 'QA7A주소';
const LISTS = {
  영업기회: { who: 'A-MGR', url: '/opportunities?sort=name&status=OPEN', path: '/opportunities', label: '영업기회 검색', keep: ['sort=name'], real: 'QA7A-엠' },
  Lead: { who: 'A-MGR', url: '/leads?sort=companyName&status=NEW', path: '/leads', label: 'Lead 검색', keep: ['sort=companyName'], real: 'QA7A-엠' },
  고객사: { who: 'A-MGR', url: '/accounts?sort=-updatedAt&status=ACTIVE', path: '/accounts', label: '고객사 검색', keep: ['sort=-updatedAt'], real: 'QA7A 엠' },
  활동: { who: 'A-MGR', url: '/activities?type=NOTE', path: '/activities', label: '활동 검색', keep: ['type=NOTE'], real: '통화' },
  '연동 요청': { who: 'A-OPS', url: '/admin/integrations?sort=createdAt', path: '/admin/integrations', label: '연동 요청 검색', keep: [], real: 'Q' },
};
await scenario('P7-QA-16', '검색 직후 메뉴를 눌렀을 때의 주소', ['N'], async (r) => {
  const rows = [], names = (process.env.QA_LISTS?.split(',') ?? Object.keys(LISTS));
  const pages = {};
  const slow = async (p, rate) => {
    if (ENGINE === 'chromium') { p.cdp ??= await p.context().newCDPSession(p); return p.cdp.send('Emulation.setCPUThrottlingRate', { rate }); }
    return p.evaluate((x) => { clearInterval(window.__busy); if (x > 1) window.__busy = setInterval(() => { const e = performance.now() + (50 * (x - 1)) / x; while (performance.now() < e); }, 50); }, rate); // 스레드 점유로 대신
  };
  const link = (p, href) => p.locator(`nav a[href="${href}"]`).first();
  const other = (who, i) => (who === 'A-OPS' ? ['/admin/erp-mapping', '/settings'] : ['/dashboard', '/settings', '/leads', '/opportunities', '/accounts'])[i];
  /** 도착 화면 판정: 주소·검색 칸·첫 조회 요청에 앞 화면의 조건이 없어야 한다 */
  const arrive = async (p, dest, t) => {
    await p.waitForURL((u) => u.pathname === dest, { timeout: 8000 }).catch(() => {});
    await sleep(450); // 늦은 확정(300ms)이 뒤따라 붙는지까지 본다
    const box = p.locator('[data-filter="q"] input, input[data-filter="q"]').first();
    const u = pathOf(p), v = (await box.count()) ? await box.inputValue() : '', q = p.sent.filter((x) => x.at >= t && decodeURIComponent(x.p).includes(WORD) && !x.p.startsWith('/' + (p.cur ?? '-'))).map((x) => x.p);
    return { 주소: u, 검색칸: v, 요청: q, ok: u.split('?')[0] === dest && !u.includes(WORD) && !/[?&](sort|status|type)=/.test(u) && v === '' && q.length === 0 };
  };
  for (const name of names) await r.part(name, async () => {
    const L = LISTS[name], p = pages[L.who] ?? (pages[L.who] = await r.page(L.who));
    p.cur = L.path.replace(/^\/admin\/integrations$/, 'integration/requests').replace(/^\//, '');
    const dests = [0, 1, 2, 3, 4].map((i) => other(L.who, i)).filter((x) => x && x !== L.path);
    await go(p, L.url);
    const navs = [];
    for (const d of dests) { if (!(await link(p, d).isVisible().catch(() => false))) await openMenus(p); if (await link(p, d).isVisible().catch(() => false)) navs.push(d); }
    r.ok(navs.length > 0, `${name}: 누를 메뉴`, navs);
    for (const rate of [1, 10]) {
      let n = 0;
      for (const ms of [0, 100, 250, 290, 310, 600]) for (let i = 0; i < 5; i++) {
        await slow(p, 1);
        await go(p, L.url);
        await openMenus(p);
        await slow(p, rate);
        const dest = navs[n++ % navs.length], b = await link(p, dest).boundingBox(), box = p.getByLabel(L.label);
        await box.click();
        const t = Date.now();
        await p.keyboard.insertText(WORD);
        if (ms) await sleep(ms);
        await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        rows.push({ 목록: name, 감속: rate, 간격: ms, 실제ms: Date.now() - t, 도착: dest, ...(await arrive(p, dest, t)) });
      }
      await slow(p, 1);
    }
    const mine = rows.filter((x) => x.목록 === name);
    r.ok(mine.every((x) => x.ok), `${name}: 1의 ${mine.length}회 모두 앞 화면의 조건 0건`, mine.filter((x) => !x.ok).slice(0, 3));
    // 2: Enter 직후
    const en = [];
    for (const dest of navs) { await go(p, L.url); await openMenus(p); await p.getByLabel(L.label).fill(WORD); const t = Date.now(); await p.keyboard.press('Enter'); await link(p, dest).click(); en.push(await arrive(p, dest, t)); }
    r.ok(en.every((x) => x.ok), `${name}: 2 Enter 직후`, en.filter((x) => !x.ok).slice(0, 3));
    // 3: 새로 고침, 뒤로, 확정된 검색어
    await p.reload();
    await p.waitForLoadState('networkidle');
    r.ok(!pathOf(p).includes(WORD), `${name}: 3 새로 고침 뒤에도 없음`, pathOf(p));
    await p.goBack();
    await sleep(900);
    r.ok(pathOf(p).startsWith(L.path) && L.keep.every((k) => pathOf(p).includes(k)), `${name}: 3 뒤로 가면 정렬·필터가 돌아옴`, pathOf(p));
    await go(p, L.url);
    await p.getByLabel(L.label).fill(L.real);
    await p.waitForURL((u) => u.searchParams.get('q') === L.real, { timeout: 5000 }).catch(() => {});
    const u0 = pathOf(p);
    r.ok(u0.includes(`q=`), `${name}: 4 머물면 검색이 확정됨`, u0);
    await sleep(900);
    const list0 = await p.locator('main').innerText();
    await link(p, navs[0]).click();
    await sleep(900);
    await p.goBack();
    await sleep(1500);
    r.ok(pathOf(p) === u0 && (await p.getByLabel(L.label).inputValue()) === L.real && (await p.locator('main').innerText()) === list0, `${name}: 3 확정된 검색어가 주소·검색 칸·결과에 돌아옴`, [pathOf(p), await p.getByLabel(L.label).inputValue()]);
    // 4: 치는 도중 정렬만 바꾼다
    await go(p, L.path);
    const t4 = Date.now();
    await p.getByLabel(L.label).fill(L.real);
    const sorter = p.locator('th button, th[aria-sort] button').first();
    if (await sorter.count()) {
      await sorter.click();
      await p.waitForURL((u) => u.searchParams.has('q'), { timeout: 5000 }).catch(() => {});
      await sleep(400);
      r.ok(/[?&]q=/.test(pathOf(p)) && /sort=/.test(pathOf(p)), `${name}: 4 정렬을 바꿔도 검색어와 새 정렬이 함께 남음`, { 주소: pathOf(p), ms: Date.now() - t4 });
    } else r.note(`${name}: 정렬 머리글이 없는 목록 — 4의 정렬은 해당 없음`);
  });
  r.file('address-table.json', rows);
  void D;
});
