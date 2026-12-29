/**
 * 역할·권한을 바꿔 저장한 뒤의 담당자 경고 (P7 §6, C-8, screen-spec §9.6). 막지 않고 알리기만 한다. 거래명은 응답에 없다.
 * 저장 직후 한 번만 보인다 — 닫거나 화면을 옮기면 다시 볼 곳이 없다.
 */
import type { OwnershipWarningOut } from '../api/generated';

export interface Warnings {
  list: OwnershipWarningOut[];
  total: number;
}

/** 저장 응답에서 경고를 꺼낸다. 없으면 null */
export function warningsOf(saved: unknown): Warnings | null {
  const s = saved as { ownershipWarnings?: OwnershipWarningOut[]; ownershipWarningsTotal?: number } | null;
  const list = s?.ownershipWarnings ?? [];
  return list.length ? { list, total: Math.max(s?.ownershipWarningsTotal ?? 0, list.length) } : null;
}

const GUIDE = '영업 관리자에게 알려 Lead·영업기회 화면에서 다른 담당자에게 넘기게 해 주세요.';

const counts = (w: OwnershipWarningOut) => [w.openLeads > 0 && `Lead ${w.openLeads}건`, w.openOpportunities > 0 && `영업기회 ${w.openOpportunities}건`].filter(Boolean).join(', ');

export function OwnershipWarningBanner({ warnings, onClose }: { warnings: Warnings; onClose: () => void }) {
  const one = warnings.total === 1 ? warnings.list[0]! : null;
  return (
    <div className="p-banner-err c-form-banner" role="alert" data-slot="ownership-warnings">
      <span className="c-ico-danger" aria-hidden="true">
        ⚠
      </span>
      <div className="c-err-text c-banner-body">
        {one ? (
          <span>
            저장했습니다. {one.displayName} 님이 담당한 {counts(one)}을 본인이 볼 수 없습니다. {GUIDE}
          </span>
        ) : (
          <>
            <span>저장했습니다. 다음 담당자는 담당한 거래를 본인이 볼 수 없습니다.</span>
            <ul className="c-banner-list">
              {warnings.list.map((w) => (
                <li key={w.userId}>
                  {w.displayName} 님: {counts(w)}
                </li>
              ))}
              {warnings.total > warnings.list.length && <li>외 {warnings.total - warnings.list.length}명</li>}
            </ul>
            <span>{GUIDE}</span>
          </>
        )}
      </div>
      <span className="p-spacer" />
      <button className="p-btn" type="button" onClick={onClose}>
        닫기
      </button>
    </div>
  );
}
