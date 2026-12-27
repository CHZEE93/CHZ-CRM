import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles/crm-ext.css', import.meta.url), 'utf8');
const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
const pallet = readFileSync(new URL('../src/styles/vendor/web-design-pallet/pallet.css', import.meta.url), 'utf8');
const palletClasses = new Set(
  [...pallet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]!),
);

function block(selector: string): string {
  const escaped = selector.replace(/[[\]().*"]/g, '\\$&');
  const re = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(body.replace(/\r\n/g, '\n'))?.[1] ?? '';
}

// design-system-mapping §11.2: 글자색 변수는 모두 8개(P5-09 chip-gray 추가)
const TEXT_VARS = [
  '--c-text-link',
  '--c-text-selected',
  '--c-text-outline',
  '--c-text-error',
  '--c-text-danger-action',
  '--c-text-accent',
  '--c-text-tint',
  '--c-text-chip-gray',
];

describe('crm-ext.css — c- 확장 구조', () => {
  it('--p-* 를 재정의하지 않는다', () => {
    expect(body).not.toMatch(/(^|[\s;{])--p-[\w-]+\s*:/);
  });

  it('색 값(hex·rgb 등)은 --c-* 변수 정의 줄에만 쓴다(FE-05) — 사용하는 규칙은 var()만', () => {
    const withoutDefs = body.replace(/--c-[\w-]+\s*:[^;}]*;/g, '');
    expect(withoutDefs).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/i);
  });

  it('§11.2 글자색 변수 8개를 라이트(:root)·다크 두 벌로 정의하고, 값은 var(--p-*)만 가리킨다', () => {
    const light = block(':root');
    const dark = block(':root[data-theme="dark"]');
    expect(light).not.toBe('');
    expect(dark).not.toBe('');
    for (const v of TEXT_VARS) {
      expect(light).toMatch(new RegExp(`${v}:\\s*var\\(--p-[\\w-]+\\)`));
      expect(dark).toMatch(new RegExp(`${v}:\\s*var\\(--p-[\\w-]+\\)`));
    }
    const defined = [...body.matchAll(/(--c-text-[\w-]+)\s*:/g)].map((m) => m[1]!);
    expect([...new Set(defined)].sort()).toEqual([...TEXT_VARS].sort());
  });

  it('설계 표(design-system-mapping §11.2)의 값과 같다', () => {
    const light = block(':root');
    const dark = block(':root[data-theme="dark"]');
    const expectVar = (b: string, name: string, token: string) =>
      expect(b).toMatch(new RegExp(`${name}:\\s*var\\(${token}\\)`));
    expectVar(light, '--c-text-link', '--p-focus');
    expectVar(light, '--c-text-selected', '--p-focus');
    expectVar(light, '--c-text-outline', '--p-focus');
    expectVar(light, '--c-text-error', '--p-text');
    expectVar(light, '--c-text-danger-action', '--p-text');
    expectVar(light, '--c-text-accent', '--p-focus');
    expectVar(light, '--c-text-tint', '--p-text');
    expectVar(dark, '--c-text-link', '--p-link');
    expectVar(dark, '--c-text-selected', '--p-primary-strong');
    expectVar(dark, '--c-text-outline', '--p-primary-strong');
    expectVar(dark, '--c-text-error', '--p-danger');
    expectVar(dark, '--c-text-danger-action', '--p-danger');
    expectVar(dark, '--c-text-accent', '--p-primary-strong');
    expectVar(dark, '--c-text-tint', '--p-primary-strong');
  });

  it('글자색 변수 적용: 셸(활성 내비·아웃라인 버튼·링크, FE-03a) + 목록(메뉴 위험 항목·아웃라인 버튼, FE-03c) + 상세(위험 행위 버튼·링크, 오류 한 줄, FE-03d)만', () => {
    expect(body).toMatch(/\.p-app \.p-nav a\[aria-current="page"\]\s*\{\s*color:\s*var\(--c-text-selected\)/);
    expect(body).toMatch(/\.p-app \.p-link\s*\{\s*color:\s*var\(--c-text-link\)/);
    // FE-03c: 위험 메뉴 항목은 본문 색 글자 + 앞 빨강 ⚠(§11.2 C), 목록의 아웃라인 버튼(결과 없음 CTA)도 --c-text-outline
    expect(body).toMatch(/\.p-app \.p-pop \.p-menu-item\.danger\s*\{\s*color:\s*var\(--c-text-danger-action\)/);
    expect(body).toMatch(/\.p-app \.p-pop \.p-menu-item\.danger::before\s*\{[^}]*color:\s*var\(--p-danger\)/);
    expect(body).toMatch(/\.p-app \.p-btn\.outline\s*\{\s*color:\s*var\(--c-text-outline\)/);
    // FE-03d: 위험 행위 버튼·링크는 본문 색 + 빨강 테두리·앞 ⚠, 헤더 아래 오류 한 줄은 --c-text-error(라이트 본문 색 + 앞 빨강 ⚠)
    expect(body).toMatch(/\.p-app \.p-btn\.danger\s*\{\s*color:\s*var\(--c-text-danger-action\)/);
    expect(body).toMatch(/\.c-err-line\s*\{[^}]*color:\s*var\(--c-text-error\)/);
    const used = [...body.matchAll(/color:\s*var\((--c-text-[\w-]+)\)/g)].map((m) => m[1]!);
    expect([...new Set(used)].sort()).toEqual(['--c-text-chip-gray', '--c-text-danger-action', '--c-text-error', '--c-text-link', '--c-text-outline', '--c-text-selected']);
  });

  it('셸의 읽는 글자 대비 보정: 내비 하단 문구·빈 상태 보조 글·세그먼트 글자, 아바타 이니셜(라이트만)', () => {
    expect(body).toMatch(/\.p-app \.p-nav \.p-nav-foot\s*\{\s*color:\s*var\(--p-text-2\)/);
    expect(body).toMatch(/\.p-app \.p-empty span\s*\{\s*color:\s*var\(--p-text-2\)/);
    expect(body).toMatch(/\.p-app \.p-seg button\s*\{\s*color:\s*var\(--p-text\)/);
    expect(body).toMatch(/:root\[data-theme="light"\] \.p-app \.p-avatar\s*\{\s*color:\s*var\(--c-avatar-ink\)/);
  });

  it('내비 폭은 스킬 기본(≤1280 접힘)만 — 1281–1439 접힘 확장은 없다(FE-03a2, 2차 목업)', () => {
    expect(body).not.toMatch(/1439px/);
    expect(body).not.toMatch(/1440px/);
    // 그리드 열을 바꾸는 규칙은 `메뉴 접기`(c-nav-collapsed, 1281 이상) 하나뿐 — 폭 구간으로 내비를 접지 않는다
    const gridRules = [...body.matchAll(/([^{}]+)\{[^{}]*grid-template-columns[^{}]*\}/g)].map((m) => m[1]!.trim());
    // 셸(.p-app) 그리드를 바꾸는 규칙만 본다 — 본문 안 c-page·c-rec(FE-03c) 그리드는 내비와 무관
    expect(gridRules.filter((r) => r.includes('.p-app'))).toEqual(['.p-app.c-nav-collapsed']);
    expect(body).toMatch(/@media \(min-width: 1281px\)\s*\{\s*\.p-app\.c-nav-collapsed/);
  });

  it('스킬이 모르는 내비 요소의 이름 숨김은 721–1280에서만 — 720 이하 상단 가로 메뉴(pallet.css)를 덮지 않는다', () => {
    expect(body).toMatch(/@media \(min-width: 721px\) and \(max-width: 1280px\)\s*\{\s*\.c-nav-btn span, \.c-nav-btn \.c-chev \{ display: none; \}/);
  });

  it('브레드크럼(2차 목업 c-crumb/c-recnav): 링크는 .p-app 범위에서 --c-text-link, 현재 항목은 본문 글자색', () => {
    expect(body).toMatch(/\.p-app \.c-crumb a\s*\{\s*color:\s*var\(--c-text-link\)/);
    expect(block('.c-crumb [aria-current="page"]')).toMatch(/color:\s*var\(--p-text\)/);
    expect(block('.c-recnav .p-btn.icon')).toMatch(/width: 28px/);
  });

  it('테마 분기는 data-theme 하나뿐이다(prefers-color-scheme 없음)', () => {
    expect(body).not.toMatch(/prefers-color-scheme/);
  });

  it('새 클래스는 c- 접두사만 쓴다(스킬 클래스는 pallet.css에 있는 이름을 셀렉터로 참조만)', () => {
    const classes = [...body.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]!);
    expect(classes.filter((c) => !c.startsWith('c-') && !palletClasses.has(c))).toEqual([]);
  });
});

describe('crm-base.css — 브라우저 기본 여백 정리(FE-03a)', () => {
  const base = readFileSync(new URL('../src/styles/crm-base.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('margin만 0으로, 특이도 0(:where)으로 둔다', () => {
    const decls = [...base.matchAll(/([\w-]+)\s*:\s*([^;}]+)/g)].map((m) => `${m[1]}: ${m[2]!.trim()}`);
    expect(decls).toEqual(['margin: 0']);
    expect(base.trim()).toMatch(/^:where\(/);
  });
});

describe('crm-ext.css — P5 접근성 보정', () => {
  it('P5-04: 견적 품목 빈 안내(.p-placeholder-err)는 오류 안내문 글자색(--c-text-error) + 빨강 ⚠ — 스킬의 --p-danger 글자(3.91:1)를 쓰지 않는다', () => {
    expect(block('.p-app .p-placeholder-err')).toContain('color: var(--c-text-error)');
    expect(block('.p-app .p-placeholder-err::before')).toContain('content: "⚠"');
    expect(block('.p-app .p-placeholder-err::before')).toContain('color: var(--p-danger)');
  });

  it('P5-09: 회색 칩 글자는 --c-text-chip-gray(라이트 --p-text 4.5↑, 다크 원본 --p-text-2) — 배경은 건드리지 않는다', () => {
    expect(block('.p-app .p-chip.gray').trim()).toBe('color: var(--c-text-chip-gray);');
    expect(block(':root')).toContain('--c-text-chip-gray: var(--p-text);');
    expect(block(':root[data-theme="dark"]')).toContain('--c-text-chip-gray: var(--p-text-2);');
  });

  it('P5-09: 빨강 아웃라인 칩(.p-chip.request, 반려됨 등) 글자는 --c-text-error — 테두리는 벤더 그대로', () => {
    expect(block('.p-app .p-chip.request').trim()).toBe('color: var(--c-text-error);');
  });

  it('P5-03: 본문(.p-body)이 .c-sr(absolute)의 위치 기준 — 숨김 요소가 문서를 세로로 늘리지 않는다', () => {
    expect(block('.p-app .p-body')).toContain('position: relative');
    expect(block('.c-sr')).toContain('position: absolute');
  });

  it('P5-06: 본문 바로가기는 평소 화면 밖, 초점을 받으면 나타난다(색은 토큰만)', () => {
    expect(block('.c-skip')).toContain('transform: translateY(-200%)');
    expect(block('.c-skip:focus')).toContain('transform: none');
    expect(block('.c-skip')).toContain('color: var(--c-text-link)');
  });
});

describe('crm-ext.css — P5-08 글자 크기 체계(design-system-mapping §2.3: 18/14/13/12/11/20/28)', () => {
  it('화면 제목(.c-listhead h1·h2)은 좁은 폭에서도 18/700 — 16px 좁은 폭 재정의 없음', () => {
    expect(block('.c-listhead h1, .c-listhead h2')).toContain('font-size: 18px');
    expect(block('.c-listhead h1, .c-listhead h2')).toContain('font-weight: 700');
    expect(body).not.toMatch(/\.c-listhead h1, \.c-listhead h2 \{ font-size: 16px/);
  });

  it('서랍 제목은 18/700', () => {
    expect(block('.c-drawer-h h2')).toContain('font-size: 18px');
    expect(block('.c-drawer-h h2')).toContain('font-weight: 700');
  });

  it('섹션·카드 제목(.c-sec-h, .c-dash-head h2, .c-dash-sub)은 14/600', () => {
    for (const sel of ['.p-app .c-sec-h', '.p-app .c-dash-head h2', '.p-app .c-dash-sub']) {
      expect(block(sel), sel).toContain('font-size: 14px');
      expect(block(sel), sel).toContain('font-weight: 600');
    }
  });

  it('폼 안 소제목(.c-form-sub-h)은 섹션 제목 14/600, 활동 날짜 머리(.c-act-dayh)는 라벨·메타 12/500', () => {
    expect(block('.c-form-sub-h')).toContain('font-size: 14px');
    expect(block('.c-form-sub-h')).toContain('font-weight: 600');
    expect(block('.c-act-dayh')).toContain('font-size: 12px');
    expect(block('.c-act-dayh')).toContain('font-weight: 500');
  });

  it('확장 CSS의 font-size는 체계 값(11·12·13·14·18·20·28)만 쓴다', () => {
    const sizes = new Set([...body.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1])));
    expect([...sizes].filter((s) => ![11, 12, 13, 14, 18, 20, 28].includes(s))).toEqual([]);
  });
});

describe('crm-ext.css — 대시보드 표 행 머리', () => {
  it('긴 단계·상태 이름도 줄을 바꾼다(좁은 폭 본문 넘침 방지)', () => {
    expect(block('.p-app .c-dash-table tbody th')).toContain('overflow-wrap: anywhere');
  });
});

describe('crm-ext.css — 대시보드 표 셀', () => {
  it('셀 줄바꿈 허용(white-space: normal) — 벤더 .p-table의 nowrap이 큰 금액에서 390px 본문을 넘치게 하던 것을 막는다', () => {
    expect(block('.p-app .c-dash-table th, .p-app .c-dash-table td')).toContain('white-space: normal');
  });
});

describe('crm-ext.css — 역할 머리', () => {
  it('공백 없는 긴 역할 이름은 머리 안에서 접고, 상태·배정 수·버튼은 다음 줄로 넘긴다', () => {
    expect(block('.p-app [data-record="role"] > .p-card-h')).toContain('flex-wrap: wrap');
    expect(block('.p-app [data-record="role"] > .p-card-h h2')).toContain('overflow-wrap: anywhere');
  });
});

describe('crm-ext.css — 알림(토스트) 쌓임', () => {
  it('라이브 영역(fixed)이 벤더 토스트와 같은 z-index를 가진다 — 없으면 표의 고정 열·창 가림막 아래로 간다', () => {
    const z = (css_: string) => Number(/z-index:\s*(\d+)/.exec(css_)?.[1]);
    const toast = z(/\n\.p-toast \{([^}]*)\}/.exec(pallet)![1]!);
    const overlay = z(/\n\.p-overlay \{([^}]*)\}/.exec(pallet)![1]!);
    expect(z(block('.c-toast-live'))).toBe(toast);
    expect(toast).toBeGreaterThan(overlay);
  });
});
