// 회귀 보강: 저장 404·403의 공통 처리(api/client·session, AuthProvider)가 관리·연동 화면에서도 입력을 말없이 버리지 않는가.
// ERP 매핑은 역할에서 권한을 빼 실제 서버의 403을 받는다. 관리 화면의 권한은 뺄 수 없는 고정 권한이고 역할을 바꾸면 세션이 끝나 401이 되므로, 저장의 403·404만 응답 흉내로 만든다. 기준은 15와 같다: 입력이 남고 오류가 보이거나, 사라졌으면 줄이 계속 보인다
import { D, go, grantsOf, inputsOf, pathOf, role, roleByCode, scenario, setGrants, sleep, textOf } from './lib.mjs';
import { S, TEXT, dialog, doAction } from './selectors.mjs';
process.env.QA_TAG = [process.env.QA_TAG, 'i'].filter(Boolean).join('-');
await scenario('P7-QA-15', '회귀 보강: 관리·연동 화면의 저장 403', ['N'], async (r) => {
  const A = await r.api('A-ADM1'), rows = [], tag = Date.now().toString(36), V = `QA7A 고침 ${tag}`;
  const W = {
    '기업 설정': ['A-ADM2', async (p) => { await go(p, '/admin/company'); await p.getByLabel('기업명').fill(V); }, (p) => p.locator(S.saveCompany).first().click(), V],
    '역할 권한': ['A-ADM2', async (p) => { await go(p, `/admin/roles?role=${D['role:Q15'].id}`); await p.locator(S.permSelect('lead.create')).selectOption(''); }, (p) => p.locator(S.savePerms).first().click(), null],
    '사용자 이름': ['A-ADM2', async (p) => { await go(p, `/admin/users?user=${D['u:A-REP2']}`); await doAction(p, 'update', '이름 수정'); await dialog(p).getByLabel('표시명').fill(V); }, (p) => dialog(p).locator('button[type="submit"]').first().click(), V],
    '파이프라인 단계': ['A-ADM2', async (p) => { await go(p, '/admin/pipeline'); await p.locator('tr[data-row-id] [data-action="update"]').first().click(); await dialog(p).getByLabel('표시명').fill(V); }, (p) => dialog(p).locator('button[type="submit"]').first().click(), V],
    'ERP 매핑': ['A-OPS2', async (p) => { await go(p, '/admin/erp-mapping?target=PRODUCT&q=QA7-SAME'); await p.locator('tbody tr').first().locator('button, a').first().click(); await dialog(p).getByLabel('대상 Item').fill(V); }, (p) => dialog(p).locator('button[type="submit"]').first().click(), V],
  };
  const run = async (code, label) => {
    const list = [], iop = (await roleByCode(A, 'INTEGRATION_OPERATOR')).id, full = grantsOf(await role(A, iop));
    for (const [name, [who, open, save, v]] of Object.entries(W)) { const p = await r.page(who); try { await open(p); list.push({ name, p, save, v, real: name === 'ERP 매핑' && code === 403 }); } catch (e) { r.blocked(name, e.message.split('\n')[0]); await r.shot(p, `${name}-막힘`); } }
    try {
      await setGrants(A, iop, Object.fromEntries(Object.entries(full).filter(([k]) => code !== 403 || k !== 'integration.mapping.manage')));
      for (const { name, p, save, v, real } of list) {
        if (!real) await p.route('**/api/v1/**', (q) => (q.request().method() === 'GET' ? q.fallback() : q.fulfill({ status: code, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'x', status: code, code: code === 403 ? 'FORBIDDEN' : 'NOT_FOUND', detail: code === 403 ? '권한이 없습니다.' : '대상을 찾을 수 없습니다.', traceId: '0'.repeat(32) }) })));
        const t = Date.now(), line = [], err = [];
        await save(p);
        while (Date.now() - t < 5000) { const s = await textOf(p), at = Date.now() - t; if (s.includes(TEXT.lost)) line.push(at); if (/권한이 없습니다|찾을 수 없습니다/.test(s)) err.push(at); await sleep(60); }
        const left = v ? (await inputsOf(p)).includes(v) : (await p.locator(S.permSelect('lead.create')).inputValue({ timeout: 800 }).catch(() => null)) === '';
        rows.push({ 화면: name, 실서버: real, 저장: p.seen.filter((x) => x.at >= t && x.m !== 'GET').map((x) => [x.m, x.s, x.code]), '다시 읽기': [...new Set(p.seen.filter((x) => x.at >= t && x.m === 'GET').map((x) => `${x.p.split('?')[0].replace(/[0-9a-f-]{36}/g, '{id}')} ${x.s}`))], '입력이 남음': left, '오류 ms': err.length ? [err[0], err.at(-1)] : null, '줄 ms': line.length ? [line[0], line.at(-1)] : null, 주소: pathOf(p) });
        const x = rows.at(-1);
        r.ok(x.저장.some((y) => y[1] === code) && x['오류 ms']?.[1] > 4400 && (left || x['줄 ms']?.[1] > 4400), `${name}(${real ? '실제 서버' : '응답 흉내'} ${code}): 오류가 보이고, 입력이 남거나 사라졌으면 줄이 계속 보임`, x);
        await r.shot(p, `${code}-${name.replace(/ /g, '')}`);
      }
    } finally { await setGrants(A, iop, full); await r.closePages(); }
    r.file('admin-refused.json', rows);
  };
  await r.part('403', () => run(403));
  await r.part('404', () => run(404));
});
