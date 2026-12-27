import { Fragment } from 'react';
import { DASH } from './format';
import { INACTIVE_ROLE_LABEL, roleName, type RoleChoice } from './users';

/** 사용자의 역할 이름들(서버 `name`). 꺼진 역할(`isActive: false`)은 이름 뒤에 상태 칩 */
export function RoleNames({ codes, choices }: { codes: readonly string[]; choices: readonly RoleChoice[] | undefined }) {
  if (codes.length === 0) return <>{DASH}</>;
  return (
    <>
      {codes.map((code, i) => (
        <Fragment key={code}>
          {i > 0 && ', '}
          {roleName(code, choices)}
          {choices?.find((c) => c.code === code)?.isActive === false && (
            <>
              {' '}
              <span className="p-chip gray" data-slot="inactive-role">
                {INACTIVE_ROLE_LABEL}
              </span>
            </>
          )}
        </Fragment>
      ))}
    </>
  );
}
