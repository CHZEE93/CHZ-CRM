// 사용자 매뉴얼 PPT 생성 — 원본(docs/manual/content/manual.yaml) + 캡처(docs/manual/screenshots) → docs/manual/CHZ-CRM-사용자매뉴얼.pptx
//
//   cd frontend && npm ci            (개발 전용 의존성 pptxgenjs·yaml 포함)
//   node scripts/build-manual.mjs [--out <경로>] [--no-text-check]     (저장소 루트에서)
//
// 동작: ① 원본이 참조하는 스크린샷(.png)·사이드카(.json)가 하나라도 없으면 **실패**(빈 그림으로 넘기지 않는다)
//       ② 원본의 「화면 문구」가 해당 슬라이드 스크린샷에 실제로 보인 글자와 같은지 대조 — 불일치 목록을 출력하고 실패
//       ③ 슬라이드 생성: 표지 · 목차 · 장 표지 · 장별 슬라이드 · 다음 버전 · 버전 정보
// 눌러야 할 곳의 번호 표시는 캡처가 남긴 좌표(.json의 marks)로 그린다. 손으로 그린 그림 파일은 없다.
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFrontend = createRequire(path.join(ROOT, 'frontend', 'package.json')); // 의존성은 frontend의 개발 전용 의존성
const PptxGenJS = requireFrontend('pptxgenjs');
const YAML = requireFrontend('yaml');

const MANUAL_DIR = path.join(ROOT, 'docs', 'manual');
const CONTENT = path.join(MANUAL_DIR, 'content', 'manual.yaml');
const SHOTS = path.join(MANUAL_DIR, 'screenshots');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(MANUAL_DIR, 'CHZ-CRM-사용자매뉴얼.pptx');
const TEXT_CHECK = !args.includes('--no-text-check');

// ------------------------------------------------------------------ 디자인 토큰(Web_Design_Pallet — frontend/src/styles/vendor/web-design-pallet/pallet.css)
const C = {
  canvas: 'E6EDF5', // --p-canvas
  surface: 'FFFFFF', // --p-surface
  sub: 'F3F6FB', // --p-surface-sub
  box: 'F7F8FA', // --p-surface-box
  line: 'E5E8EE', // --p-line
  text: '2B2F36', // --p-text (흰 바탕 대비 13.6)
  text2: '6B7280', // --p-text-2 (흰 바탕 대비 4.8 — 흰 바탕 위에서만 쓴다)
  accent: '256BCB', // --p-focus (흰 글자 대비 5.4)
  tint: 'DAE9FF', // --p-info-bg
  tintInk: '1B4F9C', // tint 위 글자 대비 6 이상
  mark: 'C2410C', // 번호 표시(흰 글자 대비 5.2)
  warnBg: 'FDF1E7',
};
const FONT = '맑은 고딕';
const W = 13.333;
const H = 7.5;
const ROLE_NAMES = ['영업 담당자', '영업 관리자', '운영 관리자', '연동 운영자', '모든 사용자'];
const MENU_ROLES = [
  ['rep', '영업 담당자'],
  ['manager', '영업 관리자'],
  ['operator', '연동 운영자'],
  ['admin', '운영 관리자'],
];

const errors = [];
const warns = [];
const fail = (m) => errors.push(m);

// ------------------------------------------------------------------ 원본 읽기·검증
if (!existsSync(CONTENT)) {
  console.error(`원본이 없다: ${path.relative(ROOT, CONTENT)}`);
  process.exit(1);
}
const doc = YAML.parse(readFileSync(CONTENT, 'utf8'));
const chapters = doc.chapters ?? [];
const slideCount = chapters.reduce((n, ch) => n + (ch.slides?.length ?? 0), 0);

const sidecars = new Map();
function sidecar(name, where) {
  if (sidecars.has(name)) return sidecars.get(name);
  const png = path.join(SHOTS, `${name}.png`);
  const json = path.join(SHOTS, `${name}.json`);
  if (!existsSync(png) || !existsSync(json)) {
    fail(`${where}: 스크린샷 '${name}'이(가) 없다(${path.relative(ROOT, png)} · .json) — 캡처를 다시 돌린다`);
    sidecars.set(name, null);
    return null;
  }
  const data = JSON.parse(readFileSync(json, 'utf8'));
  sidecars.set(name, data);
  return data;
}

/** 표시 대상 상자를 자르는 영역 안으로 맞춘다(영역과 전혀 겹치지 않으면 null) */
function clampBox(b, crop) {
  const x1 = Math.max(b.x, crop.x);
  const y1 = Math.max(b.y, crop.y);
  const x2 = Math.min(b.x + b.w, crop.x + crop.w);
  const y2 = Math.min(b.y + b.h, crop.y + crop.h);
  return x2 - x1 > 4 && y2 - y1 > 4 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
}

const squash = (s) => s.replace(/[＋+▶▷⚠⋯…·\s]/g, '').normalize('NFC');
const PHRASE = /「([^」]+)」/g;
const phrasesOf = (s) => [...String(s).matchAll(PHRASE)].map((m) => m[1]);
const mismatches = [];

for (const ch of chapters) {
  for (const sl of ch.slides ?? []) {
    const where = `${ch.no}장 '${sl.id}'`;
    if (!sl.title) fail(`${where}: title 없음`);
    for (const r of sl.roles ?? []) if (!ROLE_NAMES.includes(r)) fail(`${where}: 알 수 없는 역할 '${r}' (허용: ${ROLE_NAMES.join('·')})`);
    const type = sl.type ?? 'screen';
    const shotNames = [];
    if (type === 'screen') {
      if (!sl.screenshot) fail(`${where}: screenshot 없음`);
      else shotNames.push(sl.screenshot);
    }
    for (const x of sl.textFrom ?? []) shotNames.push(x);
    const cards = shotNames.map((n) => sidecar(n, where));
    if (type === 'menus' && !existsSync(path.join(SHOTS, 'menus.json'))) fail(`${where}: screenshots/menus.json 없음`);
    const main = sl.screenshot ? sidecars.get(sl.screenshot) : null;
    if (main && sl.crop) {
      const { x, y, w, h } = sl.crop;
      if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || x + w > main.width + 1 || w <= 0 || h <= 0) fail(`${where}: crop ${JSON.stringify(sl.crop)}이(가) 화면(폭 ${main.width}) 밖`);
    }
    if (main) {
      const crop = sl.crop ?? { x: 0, y: 0, w: main.width, h: main.height };
      for (const mk of sl.marks ?? []) {
        const b = main.marks?.[mk.key];
        if (!b) fail(`${where}: 표시 대상 '${mk.key}'가 캡처(.json marks)에 없다`);
        else if (!clampBox(b, crop)) fail(`${where}: 표시 대상 '${mk.key}'가 자르는 영역(crop) 밖에 있다`);
        if (!Number.isInteger(mk.step) || mk.step < 1 || mk.step > (sl.steps?.length ?? 0)) fail(`${where}: marks.step ${mk.step}이(가) 단계 번호가 아니다`);
      }
    }
    if (TEXT_CHECK) {
      const texts = cards.filter(Boolean).flatMap((c) => c.texts);
      const hay = squash(texts.join('\n'));
      const phrases = [sl.title, ...(sl.steps ?? []), ...(sl.tips ?? []), ...(sl.notes ?? []), ...(sl.bullets ?? [])].flatMap(phrasesOf);
      if (phrases.length && !cards.filter(Boolean).length) mismatches.push(`${where}: 「화면 문구」가 있는데 대조할 스크린샷이 없다(screenshot·textFrom)`);
      for (const p of phrases) if (cards.filter(Boolean).length && !hay.includes(squash(p))) mismatches.push(`${where}: 「${p}」 — 캡처(${shotNames.join(', ')})의 화면 글자에 없다`);
    }
  }
}

if (mismatches.length) {
  console.error(`[build-manual] 문구 불일치 ${mismatches.length}건`);
  for (const m of mismatches) console.error(' - ' + m);
} else if (TEXT_CHECK) console.log(`[build-manual] 문구 점검: 불일치 0건 (슬라이드 ${slideCount}장)`);
if (errors.length || mismatches.length) {
  for (const e of errors) console.error(' - ' + e);
  console.error(`[build-manual] 실패 — pptx를 만들지 않았다(오류 ${errors.length}건, 문구 불일치 ${mismatches.length}건)`);
  process.exit(1);
}

// ------------------------------------------------------------------ 생성
const pptx = new PptxGenJS();
pptx.layout = 'LAYOUT_WIDE'; // 13.333 x 7.5 (16:9)
pptx.title = doc.meta.title;
pptx.subject = `${doc.meta.title} ${doc.meta.version}`;
pptx.author = 'CHZ CRM';
pptx.company = 'CHZ CRM';

/** 「…」를 굵게 — 본문 글자는 그대로 둔다 */
function runs(text, base) {
  const out = [];
  let last = 0;
  for (const m of String(text).matchAll(PHRASE)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), options: { ...base } });
    out.push({ text: `「${m[1]}」`, options: { ...base, bold: true, color: C.accent } });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), options: { ...base } });
  return out;
}

const cpl = (wIn, pt) => Math.max(8, Math.floor((wIn * 72) / (pt * 1.02))); // 한 줄 글자 수(한글 전각 기준, 보수적으로)
function fit(label, items, wIn, hIn, pt, gap = 0.07) {
  const lines = items.reduce((n, t) => n + Math.max(1, Math.ceil(String(t).length / cpl(wIn, pt))), 0);
  const need = lines * ((pt * 1.3) / 72) + items.length * gap;
  if (need > hIn + 0.02) warns.push(`${label}: 글이 상자를 넘칠 수 있다(필요 약 ${need.toFixed(2)}in > ${hIn.toFixed(2)}in) — 문장을 줄이거나 슬라이드를 나눈다`);
}

const defaultSlideBg = { color: C.canvas };

function frame(slide, title, roles, pageLabel) {
  slide.background = defaultSlideBg;
  slide.addShape('rect', { x: 0, y: 0, w: 0.18, h: H, fill: { color: C.accent }, line: { color: C.accent, width: 0 } });
  slide.addText(title, { x: 0.5, y: 0.25, w: roles?.length ? 9.4 : 12.3, h: 0.8, fontFace: FONT, fontSize: 26, bold: true, color: C.text, valign: 'middle', margin: 0, fit: 'shrink' });
  if (roles?.length) {
    slide.addText(`대상: ${roles.join(' · ')}`, { x: 9.95, y: 0.35, w: 2.95, h: 0.6, fontFace: FONT, fontSize: 14, bold: true, color: C.tintInk, fill: { color: C.tint }, align: 'center', valign: 'middle', margin: 4, fit: 'shrink' });
  }
  if (pageLabel) slide.addText(pageLabel, { x: 0.5, y: 7.08, w: 9, h: 0.3, fontFace: FONT, fontSize: 12, color: C.text2, margin: 0 });
}

function card(slide, x, y, w, h, fill = C.surface) {
  slide.addShape('roundRect', { x, y, w, h, rectRadius: 0.06, fill: { color: fill }, line: { color: C.line, width: 1 } });
}

function addScreenshot(slide, sl, box) {
  const png = path.join(SHOTS, `${sl.screenshot}.png`);
  const meta = sidecars.get(sl.screenshot);
  const crop = sl.crop ?? { x: 0, y: 0, w: meta.width, h: meta.height };
  const scale = Math.min(box.w / crop.w, box.h / crop.h); // 인치 / CSS px
  const dw = crop.w * scale;
  const dh = crop.h * scale;
  const x0 = box.x + (box.w - dw) / 2;
  const y0 = box.y;
  slide.addShape('rect', { x: x0 - 0.03, y: y0 - 0.03, w: dw + 0.06, h: dh + 0.06, fill: { color: C.surface }, line: { color: C.line, width: 1 } });
  slide.addImage({
    path: png,
    x: x0,
    y: y0,
    w: meta.width * scale,
    h: meta.height * scale,
    sizing: { type: 'crop', x: crop.x * scale, y: crop.y * scale, w: dw, h: dh },
    altText: `${sl.title} 화면`,
  });
  for (const mk of sl.marks ?? []) {
    const b = clampBox(meta.marks[mk.key], crop);
    const bx = x0 + (b.x - crop.x) * scale;
    const by = y0 + (b.y - crop.y) * scale;
    slide.addShape('rect', { x: bx - 0.03, y: by - 0.03, w: b.w * scale + 0.06, h: b.h * scale + 0.06, fill: { color: C.mark, transparency: 100 }, line: { color: C.mark, width: 2 } });
    const r = 0.17;
    if (mk.badge === false) continue; // 같은 단계의 번호표는 하나만 두고 나머지는 테두리만
    // badge: [x, y] = 번호표 중심(캡처 CSS px). 버튼 글자를 가릴 때만 지정한다.
    const cx = mk.badge ? x0 + (mk.badge[0] - crop.x) * scale - r : Math.max(x0 + 0.02, bx - r * 1.1);
    const cy = mk.badge ? y0 + (mk.badge[1] - crop.y) * scale - r : Math.max(y0 + 0.02, by - r * 1.1);
    slide.addShape('ellipse', { x: cx, y: cy, w: r * 2, h: r * 2, fill: { color: C.mark }, line: { color: C.surface, width: 1.5 } });
    slide.addText(String(mk.step), { x: cx, y: cy, w: r * 2, h: r * 2, fontFace: FONT, fontSize: 14, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle', margin: 0 });
  }
}

function stepsText(slide, steps, box, pt, label) {
  slide.addText('따라하기', { x: box.x, y: box.y, w: box.w, h: 0.38, fontFace: FONT, fontSize: 16, bold: true, color: C.accent, margin: 0 });
  const body = [];
  steps.forEach((s, i) => {
    const rs = runs(s, { fontFace: FONT, fontSize: pt, color: C.text });
    if (s.startsWith('「')) rs.unshift({ text: '​', options: { fontFace: FONT, fontSize: pt, color: C.text } }); // 번호 모양이 첫 글 조각을 따라가므로 보통 글씨 조각을 앞에 둔다
    rs[0].options = { ...rs[0].options, bullet: { type: 'number', numberStartAt: i + 1 } }; // 문단 속성은 첫 글 조각에만(나머지는 postProcess가 정리)
    rs[rs.length - 1].options = { ...rs[rs.length - 1].options, breakLine: true };
    body.push(...rs);
  });
  slide.addText(body, { x: box.x, y: box.y + 0.42, w: box.w, h: box.h - 0.42, valign: 'top', margin: 0, paraSpaceAfter: 5 });
  fit(label, steps, box.w - 0.3, box.h - 0.42, pt);
}

function noteBoxes(slide, sl, y, h, label) {
  const notes = sl.notes ?? [];
  const tips = sl.tips ?? [];
  const both = notes.length && tips.length;
  const w = both ? 6.05 : 12.35;
  let x = 0.5;
  const draw = (head, items, fill, ink) => {
    card(slide, x, y, w, h, fill);
    const body = [{ text: head, options: { bold: true, color: ink, fontFace: FONT, fontSize: 14, breakLine: true } }];
    items.forEach((t, i) => {
      const rs = runs(t, { fontFace: FONT, fontSize: 14, color: C.text });
      if (i < items.length - 1) rs[rs.length - 1].options.breakLine = true;
      body.push(...rs);
    });
    slide.addText(body, { x: x + 0.15, y: y + 0.05, w: w - 0.3, h: h - 0.1, valign: 'top', margin: 0, paraSpaceAfter: 2 });
    fit(`${label} ${head}`, items, w - 0.3, h - 0.1 - 0.3, 14, 0.02);
    x += w + 0.25;
  };
  if (notes.length) draw('주의', notes, C.warnBg, '9A3412');
  if (tips.length) draw('팁', tips, C.sub, C.tintInk);
}

let pageNo = 0;
const slideIndex = []; // 목차 링크용 { chapter no → slide number }

// 표지
{
  const s = pptx.addSlide();
  pageNo += 1;
  s.background = { color: C.accent };
  s.addText(doc.meta.title, { x: 0.9, y: 2.2, w: 11.5, h: 1.2, fontFace: FONT, fontSize: 44, bold: true, color: 'FFFFFF', margin: 0 });
  s.addText(doc.meta.subtitle ?? '', { x: 0.9, y: 3.5, w: 11.5, h: 0.7, fontFace: FONT, fontSize: 22, color: 'FFFFFF', margin: 0 });
  s.addText(`버전 ${doc.meta.version} · ${doc.meta.baselineLabel} · ${doc.meta.date}`, { x: 0.9, y: 5.6, w: 11.5, h: 0.5, fontFace: FONT, fontSize: 16, color: 'FFFFFF', margin: 0 });
}
// 목차(슬라이드 번호는 생성 뒤 채우는 대신 장 이름만 — 번호는 장 표지 순서와 같다)
const tocSlide = pptx.addSlide();
pageNo += 1;
const chapterSlideNo = new Map();
{
  // 장 표지 슬라이드 번호 계산: 표지 1 + 목차 1 + (장 표지 1 + 장 슬라이드 n)…
  let n = 2;
  for (const ch of chapters) {
    n += 1;
    chapterSlideNo.set(ch.no, n);
    n += ch.slides?.length ?? 0;
  }
  slideIndex.push(n);
}
{
  frame(tocSlide, '목차', null, null);
  card(tocSlide, 0.5, 1.2, 12.35, 5.7);
  const half = Math.floor(chapters.length / 2) + 1; // 왼쪽 열이 하나 더 많다(0~5 / 6~10)
  [chapters.slice(0, half), chapters.slice(half)].forEach((col, ci) => {
    const body = [];
    col.forEach((ch) => {
      const planned = !(ch.slides?.length);
      body.push({ text: `${ch.no}  ${ch.title}`, options: { fontFace: FONT, fontSize: 18, bold: true, color: planned ? C.text2 : C.text, hyperlink: { slide: chapterSlideNo.get(ch.no), tooltip: `${ch.title} 장으로 이동` }, breakLine: true } });
      body.push({ text: planned ? '다음 버전에서 추가합니다' : (ch.summary ?? ''), options: { fontFace: FONT, fontSize: 14, color: C.text2, breakLine: true } });
    });
    tocSlide.addText(body, { x: 0.8 + ci * 6.1, y: 1.35, w: 5.8, h: 5.4, valign: 'top', margin: 0, paraSpaceAfter: 3 });
  });
}

// 장
for (const ch of chapters) {
  const divider = pptx.addSlide();
  pageNo += 1;
  divider.background = { color: C.surface };
  divider.addShape('rect', { x: 0, y: 0, w: 0.4, h: H, fill: { color: C.accent }, line: { color: C.accent, width: 0 } });
  divider.addText(`${ch.no}`, { x: 1.0, y: 1.6, w: 3, h: 1.6, fontFace: FONT, fontSize: 80, bold: true, color: C.accent, margin: 0 });
  divider.addText(ch.title, { x: 1.0, y: 3.3, w: 11.3, h: 0.9, fontFace: FONT, fontSize: 36, bold: true, color: C.text, margin: 0 });
  divider.addText(ch.summary ?? '', { x: 1.0, y: 4.3, w: 11.3, h: 1.2, fontFace: FONT, fontSize: 18, color: C.text, margin: 0, valign: 'top' });
  if (ch.roles?.length) divider.addText(`주로 쓰는 역할: ${ch.roles.join(' · ')}`, { x: 1.0, y: 5.7, w: 11.3, h: 0.5, fontFace: FONT, fontSize: 16, color: C.tintInk, margin: 0 });
  if (!ch.slides?.length) divider.addText('이 장은 다음 버전에서 추가합니다.', { x: 1.0, y: 6.3, w: 11.3, h: 0.5, fontFace: FONT, fontSize: 16, color: C.text2, margin: 0 });

  for (const sl of ch.slides ?? []) {
    const s = pptx.addSlide();
    pageNo += 1;
    const type = sl.type ?? 'screen';
    const label = `${ch.no}장 '${sl.id}'`;
    frame(s, sl.title, sl.roles, `${ch.no}. ${ch.title}`);
    if (type === 'screen') {
      addScreenshot(s, sl, { x: 0.5, y: 1.25, w: 6.9, h: 4.55 });
      card(s, 7.65, 1.2, 5.2, 4.65);
      stepsText(s, sl.steps ?? [], { x: 7.85, y: 1.3, w: 4.85, h: 4.45 }, sl.stepsPt ?? 14, label);
      noteBoxes(s, sl, 5.97, 1.07, label);
    } else if (type === 'text') {
      card(s, 0.5, 1.2, 12.35, 4.7);
      const items = sl.steps?.length ? sl.steps : sl.bullets ?? [];
      const body = [];
      items.forEach((t) => {
        const rs = runs(t, { fontFace: FONT, fontSize: 16, color: C.text });
        if (t.startsWith('「')) rs.unshift({ text: '​', options: { fontFace: FONT, fontSize: 16, color: C.text } });
        rs[0].options = { ...rs[0].options, bullet: sl.steps?.length ? { type: 'number' } : true };
        rs[rs.length - 1].options = { ...rs[rs.length - 1].options, breakLine: true };
        body.push(...rs);
      });
      s.addText(body, { x: 0.8, y: 1.4, w: 11.8, h: 4.3, valign: 'top', margin: 0, paraSpaceAfter: 8 });
      fit(label, items, 11.5, 4.3, 16, 0.11);
      noteBoxes(s, sl, 5.97, 1.07, label);
    } else if (type === 'menus') {
      const menus = JSON.parse(readFileSync(path.join(SHOTS, 'menus.json'), 'utf8'));
      const order = [];
      for (const [key] of MENU_ROLES) {
        let prev = -1;
        for (const it of menus[key] ?? []) {
          let at = order.findIndex((o) => o.label === it.label);
          if (at < 0) {
            order.splice(prev + 1, 0, { label: it.label, group: it.group });
            at = prev + 1;
          }
          prev = at;
        }
      }
      const has = (key, label) => (menus[key] ?? []).some((x) => x.label === label);
      const rows = [[{ text: '메뉴', options: { bold: true, color: C.text, fill: { color: C.sub } } }, ...MENU_ROLES.map(([, n]) => ({ text: n, options: { bold: true, color: C.text, fill: { color: C.sub }, align: 'center' } }))]];
      for (const o of order) rows.push([{ text: o.group ? o.label : `   ${o.label}`, options: { bold: o.group, color: C.text } }, ...MENU_ROLES.map(([k]) => ({ text: has(k, o.label) ? '●' : '', options: { align: 'center', color: C.accent, bold: true } }))]);
      const pt = 14;
      const rowH = 0.27;
      const perCol = Math.ceil(rows.length / (rows.length > 18 ? 2 : 1));
      const tables = perCol < rows.length ? [rows.slice(0, perCol), [rows[0], ...rows.slice(perCol)]] : [rows];
      const colW = tables.length === 2 ? 6.1 : 12.35;
      card(s, 0.5, 1.2, 12.35, 4.7);
      tables.forEach((t, i) => {
        s.addTable(t, { x: 0.65 + i * 6.2, y: 1.3, w: colW - 0.25, colW: tables.length === 2 ? [1.5, 1.1, 1.1, 1.1, 1.1] : [4.0, 2.0, 2.0, 2.0, 2.0], rowH, fontFace: FONT, fontSize: pt - 2 < 12 ? 12 : pt - 2, border: { type: 'solid', pt: 0.5, color: C.line }, margin: [0, 0.06, 0, 0.06], valign: 'middle' });
      });
      if (perCol * 0.27 > 4.6) warns.push(`${label}: 메뉴 표가 길다`);
      noteBoxes(s, sl, 5.97, 1.07, label);
    }
    if (sl.speaker) s.addNotes(sl.speaker);
  }
}

// 다음 버전
{
  const s = pptx.addSlide();
  pageNo += 1;
  frame(s, '다음 버전에서 다루는 내용', null, null);
  card(s, 0.5, 1.2, 12.35, 5.7);
  const body = (doc.nextVersion ?? []).map((t) => ({ text: t, options: { fontFace: FONT, fontSize: 16, color: C.text, bullet: true, breakLine: true } }));
  s.addText(body, { x: 0.8, y: 1.4, w: 11.8, h: 5.3, valign: 'top', margin: 0, paraSpaceAfter: 8 });
  fit('다음 버전', doc.nextVersion ?? [], 11.4, 5.3, 16, 0.11);
}
// 버전 정보(맨 끝)
{
  const s = pptx.addSlide();
  pageNo += 1;
  frame(s, '버전 정보', null, null);
  card(s, 0.5, 1.2, 12.35, 5.7);
  const head = ['버전', '기준', '날짜', '내용'].map((t) => ({ text: t, options: { bold: true, color: C.text, fill: { color: C.sub } } }));
  const rows = [head, ...(doc.meta.history ?? []).map((h) => [h.version, h.baseline, h.date, h.note].map((t) => ({ text: String(t), options: { color: C.text } })))];
  s.addTable(rows, { x: 0.7, y: 1.4, w: 11.95, colW: [1.3, 3.2, 1.8, 5.65], fontFace: FONT, fontSize: 14, border: { type: 'solid', pt: 0.5, color: C.line }, margin: [0.04, 0.08, 0.04, 0.08], valign: 'middle' });
  s.addText([{ text: '이 매뉴얼은 저장소의 docs/manual 원본과 실제 화면 캡처로 만든 것이며, Phase가 끝날 때마다 다시 만듭니다.', options: { fontFace: FONT, fontSize: 14, color: C.text } }], { x: 0.7, y: 5.4, w: 11.95, h: 0.9, valign: 'top', margin: 0 });
}

for (const w of warns) console.warn('[build-manual] 경고: ' + w);
/**
 * pptxgenjs는 한 문단에 글 조각이 여럿이면 둘째 조각부터 `<a:pPr>`를 문단 한가운데에 또 쓴다(규격 위반 — PowerPoint가 복구를 요청할 수 있고,
 * LibreOffice는 뒤의 것(글머리표 없음)을 따른다). 문단마다 첫 `<a:pPr>`만 남긴다.
 */
async function postProcess(buffer) {
  const JSZip = requireFrontend('jszip');
  const zip = await JSZip.loadAsync(buffer);
  const PPR = /<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/g;
  for (const name of Object.keys(zip.files)) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    const xml = await zip.file(name).async('string');
    const fixed = xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (_m, inner) => {
      let n = 0;
      return `<a:p>${inner.replace(PPR, (x) => (n++ === 0 ? x : ''))}</a:p>`;
    });
    zip.file(name, fixed);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const raw = await pptx.write({ outputType: 'nodebuffer' });
writeFileSync(OUT, await postProcess(raw));
console.log(`[build-manual] 생성 ${path.relative(ROOT, OUT)} — 슬라이드 ${pageNo}장(장 ${chapters.length}개, 내용 슬라이드 ${slideCount}장), 경고 ${warns.length}건`);

// ------------------------------------------------------------------ 생성물 검증: 만든 pptx를 다시 열어 슬라이드 수·그림 수·빈 자리표시자를 확인한다
{
  const JSZip = requireFrontend('jszip');
  const zip = await JSZip.loadAsync(readFileSync(OUT));
  const names = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  const expectPics = [0, 0]; // 표지, 목차
  for (const ch of chapters) {
    expectPics.push(0); // 장 표지
    for (const sl of ch.slides ?? []) expectPics.push((sl.type ?? 'screen') === 'screen' ? 1 : 0);
  }
  expectPics.push(0, 0); // 다음 버전, 버전 정보
  const problems = [];
  if (names.length !== expectPics.length) problems.push(`슬라이드 ${names.length}장 (기대 ${expectPics.length}장)`);
  let pics = 0;
  for (let i = 0; i < names.length; i += 1) {
    const xml = await zip.file(names[i]).async('string');
    const n = (xml.match(/<p:pic>/g) ?? []).length;
    pics += n;
    if (n !== expectPics[i]) problems.push(`슬라이드 ${i + 1}: 그림 ${n}개 (기대 ${expectPics[i]}개)`);
    if (/<p:ph\b/.test(xml)) problems.push(`슬라이드 ${i + 1}: 자리표시자(<p:ph>)가 있다`);
    if (xml.includes('<a:t></a:t>')) problems.push(`슬라이드 ${i + 1}: 빈 글 조각이 있다`);
  }
  if (problems.length) {
    console.error('[build-manual] pptx 검증 실패\n - ' + problems.join('\n - '));
    process.exit(1);
  }
  console.log(`[build-manual] pptx 검증: 다시 열어 슬라이드 ${names.length}장 · 그림 ${pics}개 · 자리표시자 0 · 빈 글 상자 0`);
}
