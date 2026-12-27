/**
 * 홈 (P6, screen-spec §2) — `/`. 네 영역: 오늘 할 일 · 지난 할 일 · 승인 대기 · 조치 필요.
 * 영역의 표시 여부는 서버의 `available`만 따른다(화면에 권한 규칙을 다시 만들지 않는다). 네 영역이 모두 없으면 빈 안내.
 * 카드·표는 대시보드(§9.1)의 틀을 그대로 쓴다.
 */
import { RESTRICTED_LINK } from '../ui/restricted';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { clockIn, dayKey, stampIn } from '../activity/time';
import { useCurrentUser } from '../auth/UserContext';
import { PERM, canAny, type CurrentUser } from '../auth/user';
import { useApi } from '../customer/api';
import { ACTION_CODE_LABEL, DASH, integrationRequestPath, type ActionCode } from '../integration/api';
import { formatCount, RefreshButton } from '../list/ListParts';
import { quotationHref } from '../quotation-flow/api';
import { DueChip } from '../task/chips';
import { formatDue } from '../task/tasks';
import { ErrorContent, LoadingBox, StateRegion } from '../ui/states';
import type { HomeSummary } from './api';
import { HOME_LINKS, taskHref, useHomeSummary } from './api';

export const HOME_TEXTS = {
  loading: '홈 요약을 불러오는 중입니다.',
  error: '홈 요약을 불러오지 못했습니다.',
  all: '전체 보기',
  noneTitle: '홈에 표시할 업무가 없습니다.',
  noneHint: '왼쪽 메뉴에서 업무 화면을 선택해주세요.',
  today: { title: '오늘 할 일', empty: '오늘 남은 할 일이 없습니다.' },
  overdue: { title: '지난 할 일', empty: '기한이 지난 할 일이 없습니다.' },
  pendingApproval: { title: '승인 대기', empty: '승인 대기 중인 견적이 없습니다.' },
  actionRequired: { title: '조치 필요', empty: '조치가 필요한 ERP 연동 요청이 없습니다.' },
} as const;

type AreaKey = 'today' | 'overdue' | 'pendingApproval' | 'actionRequired';
type TaskItems = NonNullable<HomeSummary['today']['items']>;

interface Column<T> {
  header: string;
  cell: (item: T) => ReactNode;
  hideSm?: boolean;
}

function HomeArea<T extends { id: string }>({ name, count, items, columns }: { name: AreaKey; count: number; items: readonly T[]; columns: readonly Column<T>[] }) {
  const t = HOME_TEXTS[name];
  const region = `home-${name}`;
  const titleId = `${region}-title`;
  return (
    <section className="p-card c-dash-card" aria-labelledby={titleId} data-area={name}>
      <header className="c-dash-head">
        <h2 id={titleId}>{t.title}</h2>
        <span className="c-dash-note" data-slot="count">
          {formatCount(count)}건
        </span>
        <span className="c-spacer" />
        {count > items.length && (
          <Link className="p-link" to={HOME_LINKS[name]} aria-label={`${t.title} ${HOME_TEXTS.all}`} data-action="view-all">
            {HOME_TEXTS.all}
          </Link>
        )}
      </header>
      <StateRegion kind={items.length === 0 ? 'empty' : 'success'} region={region} className="c-dash-body">
        {items.length === 0 ? (
          <p className="p-hint c-dash-msg">{t.empty}</p>
        ) : (
          <table className="p-table c-dash-table">
            <caption className="c-sr">{t.title}</caption>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.header} scope="col" className={c.hideSm ? 'c-hide-sm' : undefined}>
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-item={item.id}>
                  {columns.map((c) => (
                    <td key={c.header} className={c.hideSm ? 'c-hide-sm' : undefined}>
                      {c.cell(item)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </StateRegion>
    </section>
  );
}

const TARGET_PATH = { OPPORTUNITY: '/opportunities', LEAD: '/leads', ACCOUNT: '/accounts' } as const;
const TARGET_PERM = { OPPORTUNITY: PERM.opportunityRead, LEAD: PERM.leadRead, ACCOUNT: PERM.accountRead } as const;

function taskColumns(user: CurrentUser, tz: string, overdue: boolean): Column<TaskItems[number]>[] {
  return [
    {
      header: '제목',
      cell: (t) => (
        <Link className="p-link" to={taskHref(t.id)}>
          {t.title}
        </Link>
      ),
    },
    {
      header: '연결',
      hideSm: true,
      cell: (t) => {
        const x = t.target;
        if (!x) return DASH;
        if (x.restricted) return RESTRICTED_LINK;
        const type = x.type as keyof typeof TARGET_PATH;
        return canAny(user, [TARGET_PERM[type]]) ? (
          <Link className="p-link" to={`${TARGET_PATH[type]}/${encodeURIComponent(x.id)}`}>
            {x.label ?? '—'}
          </Link>
        ) : (
          (x.label ?? '—')
        );
      },
    },
    {
      header: '기한',
      cell: (t) => (
        <span className="c-due">
          {/* 지남·오늘은 영역(서버 구간)이 정한다 — 화면에서 시각을 다시 비교하지 않는다 */}
          {formatDue(t, tz)} <DueChip t={{ status: 'OPEN', isOverdue: overdue, dueBucket: overdue ? 'OVERDUE' : 'TODAY' }} />
        </span>
      ),
    },
  ];
}

const approvalColumns = (tz: string): Column<NonNullable<HomeSummary['pendingApproval']['items']>[number]>[] => [
  {
    header: '견적번호',
    cell: (q) => (
      <Link className="p-link" to={quotationHref(q.id)}>
        {q.quoteNumber}
      </Link>
    ),
  },
  { header: '고객사', cell: (q) => q.accountName ?? DASH },
  { header: '제출일', cell: (q) => (q.submittedAt ? (dayKey(q.submittedAt, tz) ?? DASH) : DASH) },
  { header: '유효기한', hideSm: true, cell: (q) => dayKey(q.expiresAt, tz) ?? DASH },
];

const actionColumns = (tz: string): Column<NonNullable<HomeSummary['actionRequired']['items']>[number]>[] => [
  {
    header: '견적번호',
    cell: (r) => (
      <Link className="p-link" to={integrationRequestPath(r.id)}>
        {r.quoteNumber}
      </Link>
    ),
  },
  { header: '고객사', cell: (r) => r.customerName },
  { header: '조치 사유', cell: (r) => (r.actionCode ? (ACTION_CODE_LABEL[r.actionCode as ActionCode] ?? r.actionCode) : DASH) },
  { header: '최근 변경', hideSm: true, cell: (r) => stampIn(r.updatedAt, tz) },
];

function Areas({ data }: { data: HomeSummary }) {
  const user = useCurrentUser();
  const tz = data.timezone;
  const { today, overdue, pendingApproval, actionRequired } = data;
  if (![today, overdue, pendingApproval, actionRequired].some((a) => a.available)) {
    return (
      <StateRegion as="section" className="p-card c-page-state c-home-none" kind="empty" region="home">
        <div className="p-empty">
          <b>{HOME_TEXTS.noneTitle}</b>
          <span>{HOME_TEXTS.noneHint}</span>
        </div>
      </StateRegion>
    );
  }
  return (
    <>
      {today.available && <HomeArea name="today" count={today.count ?? 0} items={today.items ?? []} columns={taskColumns(user, tz, false)} />}
      {overdue.available && <HomeArea name="overdue" count={overdue.count ?? 0} items={overdue.items ?? []} columns={taskColumns(user, tz, true)} />}
      {pendingApproval.available && <HomeArea name="pendingApproval" count={pendingApproval.count ?? 0} items={pendingApproval.items ?? []} columns={approvalColumns(tz)} />}
      {actionRequired.available && <HomeArea name="actionRequired" count={actionRequired.count ?? 0} items={actionRequired.items ?? []} columns={actionColumns(tz)} />}
    </>
  );
}

export function HomePage() {
  const api = useApi();
  const q = useHomeSummary(api);
  const data = q.data?.data;
  return (
    <div className="c-page c-dash" data-screen="home">
      <section className="p-card c-dash-filter" aria-label="홈 요약">
        <b>내 업무</b>
        {data && (
          <span className="c-dash-tz" data-slot="as-of">
            기준 {data.asOfDate} {clockIn(data.asOf, data.timezone)} ({data.timezone})
          </span>
        )}
        {q.isFetching && data !== undefined && <span className="c-spin" aria-hidden="true" />}
        <span className="c-spacer" />
        <RefreshButton onRefresh={() => void q.refetch()} />
      </section>
      {q.isError ? (
        <StateRegion as="section" className="p-card c-dash-card c-dash-body c-home-none" kind="error" region="home">
          <ErrorContent error={q.error} title={HOME_TEXTS.error} onRetry={() => void q.refetch()} />
        </StateRegion>
      ) : data === undefined ? (
        <StateRegion as="section" className="p-card c-dash-card c-home-none" kind="loading" region="home">
          <LoadingBox text={HOME_TEXTS.loading} />
        </StateRegion>
      ) : (
        <Areas data={data} />
      )}
    </div>
  );
}
