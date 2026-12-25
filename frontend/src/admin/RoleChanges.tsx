/** 권한 변경의 표시 — 저장 전 요약·넓힘 확인·기본값 복원이 같은 표현을 쓴다 (P6 FE-A2). 새로 켜는 권한의 `notice`는 요약에 함께 */
import { permissionLabel } from './permissionLabels';
import { names } from './roleText';
import { grantsText, noticeOf, scopeLabel, type Cascade, type Changes, type PermissionRow } from './roles';

export function changeText(row: PermissionRow, changes: Changes): string {
  const name = permissionLabel(row.permission);
  const after = changes[row.permission]!;
  if (after === '') return `${name}: 제거 (${grantsText(row)})`;
  if (row.grants.length === 0) return `${name}: 추가 (${scopeLabel(after)})`;
  return `${name}: 범위 변경 (${grantsText(row)} → ${scopeLabel(after)})`;
}

export function ChangeList({ rows, changes, cascaded }: { rows: readonly PermissionRow[]; changes: Changes; cascaded?: Readonly<Record<string, Cascade>> }) {
  return (
    <ul className="c-banner-list">
      {rows.map((r) => (
        <li key={r.permission} data-change={r.permission}>
          {changeText(r, changes)}
          {cascaded?.[r.permission] && ` — ${names(cascaded[r.permission]!.by)} 때문`}
          {r.grants.length === 0 && changes[r.permission] !== '' && noticeOf(r) && (
            <div className="p-hint" data-slot="change-notice">
              {noticeOf(r)}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 넓힘 확인의 본문 */
export function WidenedNotice({ name, count, rows, changes }: { name: string; count: number; rows: readonly PermissionRow[]; changes: Changes }) {
  return (
    <>
      <p>
        '{name}' 역할을 가진 구성원 {count}명에게 다음 권한의 범위가 넓어집니다.
      </p>
      <ul className="c-banner-list" data-slot="widened">
        {rows.map((r) => (
          <li key={r.permission}>{changeText(r, changes)}</li>
        ))}
      </ul>
    </>
  );
}
