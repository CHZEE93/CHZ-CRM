/* global document, getComputedStyle */
// PHASE 5 마지막 표적 재확인(200edbf): P5-03 대시보드 담당자 표, P5-10 날짜 4번째 Tab + 다른 입력 종류 초점, P5-09 칩 대비, P5-08 글자 크기.
// frontend 폴더에서: node scripts/_p5l-check.mjs <outDir>   (P5_PASS, P5_ADMIN_PASS)
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:5623';
const OUT = process.argv[2];
const SH = path.join(OUT, 'shots');
mkdirSync(SH, { recursive: true });
mkdirSync(path.join(OUT, 'axe'), { recursive: true });
const browser = await chromium.launch();
const res = { chromium: browser.version(), p503: [], p510: [], p509: [], p508: [] };
const users = { rep: 'sales-rep@example.invalid', mgr: 'sales-manager@example.invalid', op: 'integration-operator@example.invalid', admin: 'admin@example.invalid' };
async function open(who, theme, width) {
  const ctx = await browser.newContext({ viewport: { width, height: width === 1440 ? 900 : 844 }, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('chz-crm-theme', t); } catch { /* */ } }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByLabel('이메일').fill(users[who]);
  await page.getByLabel('비밀번호').fill(who === 'admin' ? process.env.P5_ADMIN_PASS : process.env.P5_PASS);
  await page.getByRole('button', { name: '로그인' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { ctx, page };
}
const log = (k, o) => { console.log(k, JSON.stringify(o).slice(0, 900)); };

// ---------------- P5-03
const dashMeasure = () => {
  const de = document.documentElement; const m = document.querySelector('main.p-body');
  const t = document.querySelector('[data-slot="owners"]'); const w = t?.closest('.c-tablewrap');
  const ths = t ? [...t.querySelectorAll('thead th')] : [];
  const last = ths[ths.length - 1]; const lr = last?.getBoundingClientRect(); const wr = (w ?? t)?.getBoundingClientRect();
  const lastCells = t ? [...t.querySelectorAll('tbody tr')].map((r) => r.lastElementChild.getBoundingClientRect().right) : [];
  return { mainSW: m.scrollWidth, mainCW: m.clientWidth, docSW: de.scrollWidth, docCW: de.clientWidth, docSH: de.scrollHeight, docCH: de.clientHeight,
    wrap: w ? { sw: w.scrollWidth, cw: w.clientWidth, ox: getComputedStyle(w).overflowX } : null, rows: lastCells.length,
    lastHead: last?.textContent, lastHeadRight: lr && Math.round(lr.right), wrapRight: wr && Math.round(wr.right),
    lastColCut: lr && wr ? lr.right > wr.right + 1 || lastCells.some((x) => x > wr.right + 1) : null };
};
for (const big of (process.env.SKIP503 ? [] : [false, true])) {
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 719]) {
      const { ctx, page } = await open('mgr', theme, width);
      if (big) {
        await page.route('**/api/v1/reports/owner-performance**', async (route) => {
          const r = await route.fetch(); const j = await r.json();
          const base = j.owners?.[0];
          if (base) {
            j.owners = Array.from({ length: 30 }, (_, i) => ({ ...base, user: { ...base.user, id: `${base.user.id.slice(0, -4)}${String(1000 + i)}`, name: `초장문담당자이름검증용 글로벌영업본부 아시아태평양지역 수석매니저 ${i + 1}호 (개발용 · very-long-sales-representative-${i}@example.invalid)` }, wonCount: 999999 - i, openCount: 888888 + i, wonAmounts: (base.wonAmounts?.length ? base.wonAmounts : [{ currency: 'KRW', amount: '0' }]).map((a) => ({ ...a, amount: '999999999999' })) }));
          }
          await route.fulfill({ response: r, json: j });
        });
      }
      await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const m = await page.evaluate(dashMeasure);
      await page.evaluate(() => document.querySelector('[data-slot="owners"]')?.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(150);
      const shot = `p5-03-${big ? 'big' : 'real'}__${theme}__${width}.png`;
      await page.screenshot({ path: path.join(SH, shot) });
      const rec = { big, theme, width, ...m, shot, bad: m.mainSW > m.mainCW + 1 || m.docSW > m.docCW + 1 || m.docSH > m.docCH + 1 };
      res.p503.push(rec); log('P5-03', rec);
      await ctx.close();
    }
  }
}

// ---------------- P5-10 + 입력 종류 표본
const fi = () => {
  const el = document.activeElement; const cs = getComputedStyle(el);
  const name = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  return { tag: el.tagName.toLowerCase(), type: el.getAttribute('type') ?? el.getAttribute('role') ?? '', name, fv: el.matches(':focus-visible'), fw: el.matches(':focus-within'), outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`, shadow: cs.boxShadow, border: cs.borderColor };
};
const ring = (f) => (f.outline.startsWith('solid') && parseFloat(f.outline.split(' ')[1]) >= 2) || (f.shadow && f.shadow !== 'none');
for (const theme of ['light', 'dark']) {
  const { ctx, page } = await open('rep', theme, 1440);
  const opps = await (await page.request.get(`${BASE}/api/v1/opportunities?pageSize=50`)).json();
  let opp = null;
  for (const o of (opps.items ?? []).filter((x) => x.status === 'OPEN')) {
    const q = await (await page.request.get(`${BASE}/api/v1/quotations?pageSize=5&opportunityId=${o.id}`)).json();
    if ((q.items ?? []).length === 0) { opp = o; break; }
  }
  if (!opp) {
    opp = await page.evaluate(async () => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const h = { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken };
      const post = async (u, b) => (await fetch('/api/v1' + u, { method: 'POST', headers: { ...h, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(b) })).json();
      const a = await post('/accounts', { name: 'P5마지막 고객 ' + Date.now() });
      return post('/opportunities', { name: 'P5마지막 기회 ' + Date.now(), accountId: a.id });
    });
  }
  const rec = { theme, opp: opp?.id, stops: [], others: [] };
  try {
    await page.goto(`${BASE}/opportunities/${opp.id}`, { waitUntil: 'networkidle' });
    for (let i = 0; i < 60; i++) { await page.keyboard.press('Tab'); if ((await page.evaluate(fi)).name.includes('더보기')) break; }
    await page.keyboard.press('Enter'); await page.waitForTimeout(300);
    for (let i = 0; i < 8 && !(await page.evaluate(fi)).name.includes('견적 작성'); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor(); await page.waitForTimeout(300);
    const date = page.getByRole('dialog').locator('input[type="date"]');
    await page.getByRole('dialog').getByRole('button', { name: '닫기' }).focus();
    for (let i = 1; i <= 8; i++) {
      await page.keyboard.press('Tab'); await page.waitForTimeout(120);
      const f = await page.evaluate(fi); f.ring = ring(f); f.step = i;
      if (f.type === 'date') { const b = await date.boundingBox(); await page.screenshot({ path: path.join(SH, `p5-10__${theme}__stop${i}.png`), clip: { x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 } }); f.shot = `shots/p5-10__${theme}__stop${i}.png`; }
      else if (i <= 8) await page.screenshot({ path: path.join(SH, `p5-10-other__${theme}__stop${i}.png`) });
      rec.stops.push(f);
    }
    await page.keyboard.press('Escape');
    // 고객사 등록 모달: 텍스트·select·버튼
    await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '＋ 신규 고객사' }).first().click();
    await page.getByRole('dialog').waitFor(); await page.waitForTimeout(300);
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    for (let i = 0; i < 14; i++) { const f = await page.evaluate(fi); f.ring = ring(f); f.where = 'account-modal'; rec.others.push(f); await page.keyboard.press('Tab'); await page.waitForTimeout(60); }
    await page.screenshot({ path: path.join(SH, `p5-10-account-modal__${theme}.png`) });
    await page.keyboard.press('Escape');
    // 담당자 등록 모달: 콤보박스
    await page.goto(`${BASE}/contacts`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '＋ 신규 담당자' }).first().click();
    await page.getByRole('dialog').waitFor(); await page.waitForTimeout(300);
    const cb = page.getByRole('dialog').getByRole('combobox').first();
    await cb.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    { const f = await page.evaluate(fi); f.ring = ring(f); f.where = 'contact-combobox'; rec.others.push(f); }
    await page.screenshot({ path: path.join(SH, `p5-10-combobox__${theme}.png`) });
    await page.keyboard.press('Escape');
    // 견적 작성중: 숫자(수량) 입력 — 밑줄 표시 방식
    const qs = await (await page.request.get(`${BASE}/api/v1/quotations?pageSize=50&status=DRAFT`)).json();
    for (const q of qs.items ?? []) {
      await page.goto(`${BASE}/quotes/${q.id}`, { waitUntil: 'networkidle' });
      const qty = page.locator('input[aria-label$="수량"]').first();
      if (await qty.count()) {
        await page.locator('[data-slot="lines-edit"]').first().scrollIntoViewIfNeeded().catch(() => {});
        await qty.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
        const f = await page.evaluate(fi); f.ring = ring(f) || /rgb/.test(await page.evaluate(() => getComputedStyle(document.activeElement).borderBottomColor)); f.where = 'quote-qty'; f.borderBottom = await page.evaluate(() => { const c = getComputedStyle(document.activeElement); return `${c.borderBottomWidth} ${c.borderBottomStyle} ${c.borderBottomColor}`; }); rec.others.push(f);
        await page.screenshot({ path: path.join(SH, `p5-10-qty__${theme}.png`) });
        break;
      }
    }
    // 체크박스: 사용자 등록(관리자) — 별도 세션
  } catch (e) { rec.error = String(e).slice(0, 300); }
  res.p510.push(rec);
  log('P5-10', { theme, stops: rec.stops.map((s) => `${s.step}:${s.type}:${s.name}:fv=${s.fv}:fw=${s.fw}:ring=${s.ring}:${s.shadow}`), others: rec.others.map((s) => `${s.where}:${s.tag}/${s.type}:${s.name}:ring=${s.ring}`), err: rec.error });
  await ctx.close();
}
for (const theme of ['light', 'dark']) {
  const { ctx, page } = await open('admin', theme, 1440);
  const rec = { theme, where: 'user-form-checkbox' };
  try {
    await page.goto(`${BASE}/admin/users`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /신규 사용자|사용자 (등록|추가)|＋/ }).first().click();
    await page.getByRole('dialog').waitFor(); await page.waitForTimeout(300);
    const cbx = page.getByRole('dialog').locator('input[type="checkbox"]').first();
    await cbx.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    Object.assign(rec, await page.evaluate(fi)); rec.ring = ring(rec);
    await page.screenshot({ path: path.join(SH, `p5-10-checkbox__${theme}.png`) });
  } catch (e) { rec.error = String(e).slice(0, 200); }
  res.p510.push(rec); log('P5-10cbx', rec);
  await ctx.close();
}

// ---------------- P5-09 칩 대비(그려진 값)
const chipContrast = () => {
  const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; const a = b.match(/[\d.]+/g); if (a && (a.length < 4 || Number(a[3]) > 0.5)) return b; } return 'rgb(255,255,255)'; };
  return [...document.querySelectorAll('.p-chip.gray, .p-chip.request')].slice(0, 12).map((e) => { const fg = getComputedStyle(e).color; const bg = bgOf(e); const L1 = lum(fg), L2 = lum(bg); return { cls: e.className, text: e.textContent.trim(), fg, bg, ratio: Math.round(((Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)) * 100) / 100 }; });
};
for (const [who, p] of [['admin', 'ACCOUNT']]) {
  for (const theme of ['light', 'dark']) {
    const { ctx, page } = await open(who, theme, 1440);
    const a = await (await page.request.get(`${BASE}/api/v1/accounts?pageSize=50`)).json();
    for (const it of a.items ?? []) { await page.goto(`${BASE}/accounts/${it.id}`, { waitUntil: 'networkidle' }); await page.waitForTimeout(300); if (await page.locator('.p-chip.gray').count()) break; }
    await page.waitForTimeout(300);
    const chips = await page.evaluate(chipContrast);
    const uniq = [...new Map(chips.map((c) => [`${c.cls}|${c.fg}|${c.bg}`, c])).values()];
    res.p509.push({ path: p, theme, chips: uniq });
    log('P5-09', { p, theme, uniq });
    await page.screenshot({ path: path.join(SH, `p5-09${p.replace(/\//g, '-')}__${theme}.png`) });
    await ctx.close();
  }
}

// ---------------- P5-08 글자 크기
const fs = (sels) => sels.map(([label, sel]) => { const e = document.querySelector(sel); if (!e) return { label, sel, found: false }; const c = getComputedStyle(e); return { label, sel, text: e.textContent.trim().slice(0, 20), size: c.fontSize, weight: c.fontWeight }; });
const P8 = [
  ['mgr', '/accounts', [['목록 머리', '.c-listhead h1, .c-listhead h2']]],
  ['mgr', '/dashboard', [['대시보드 카드 제목', '.c-dash-head h2'], ['대시보드 소제목', '.c-dash-sub']]],
  ['rep', 'QUOTE', [['카드 제목(견적 조건)', '.p-card-h h2']]],
  ['op', 'DRAWER', [['서랍 제목', '.c-drawer-h h2'], ['섹션 제목', '.c-sec-h']]],
];
for (const width of [1440, 390]) {
  for (const [who, p, sels] of P8) {
    const { ctx, page } = await open(who, 'light', width).catch(async () => open(who, 'light', width));
    try {
      if (p === 'QUOTE') { const q = await (await page.request.get(`${BASE}/api/v1/quotations?pageSize=5`)).json(); await page.goto(`${BASE}/quotes/${q.items[0].id}`, { waitUntil: 'networkidle' }); }
      else if (p === 'DRAWER') { await page.goto(`${BASE}/admin/integrations`, { waitUntil: 'networkidle' }); await page.locator('tbody tr a, tbody tr button').first().click(); await page.waitForSelector('.c-drawer-h', { timeout: 8000 }); }
      else await page.goto(`${BASE}${p}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      const r = await page.evaluate(fs, sels);
      res.p508.push({ width, path: p, r });
      log('P5-08', { width, p, r });
      if (p === 'DRAWER') await page.screenshot({ path: path.join(SH, `p5-08-drawer__${width}.png`) });
    } catch (e) { res.p508.push({ width, path: p, error: String(e).slice(0, 200) }); log('P5-08 ERR', { width, p, e: String(e).slice(0, 200) }); }
    await ctx.close();
  }
}
writeFileSync(path.join(OUT, 'axe', 'last-check.json'), JSON.stringify(res, null, 2));
await browser.close();
