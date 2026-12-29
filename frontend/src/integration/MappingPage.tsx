/**
 * ERP 매핑 점검 (P6, screen-spec §9.4) — `/admin/erp-mapping`, 영역 이름 `mapping-list`.
 *
 * 조건은 URL이 원천이다: `target`(품목 기본 | 고객) · `status`(마스터 상태) · `mapping`(매핑 여부) · `q` · `sort` · `page`.
 * 행(이름 칸 버튼)을 누르면 매핑 등록·정정 창 — 연동 요청 서랍과 같은 `MappingForm`. 매핑 해제는 없다.
 * 화면 접근은 `integration.read`, 등록·정정은 `integration.mapping.manage`(목록 항목에는 availableActions가 없어 권한으로 판단). 없으면 읽기 전용.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { stampIn } from '../activity/time';
import { buildListParams } from '../api/list';
import { describeError } from '../api/errorCatalog';
import { useCompanySettings, useCurrentUser } from '../auth/UserContext';
import { PERM, canAny } from '../auth/user';
import { useModalFlow } from '../forms';
import { DataGrid, type GridColumn } from '../list/DataGrid';
import { FilterBar, ListHead, Pager, RefreshButton, SearchInput, SegmentFilter } from '../list/ListParts';
import { useListView } from '../list/useListView';
import type { ListPage } from '../list/useListQuery';
import { LiveAnnouncer } from '../ui/states';
import { useToast } from '../ui/toast';
import { DASH, INTEGRATION_RESOURCE, INTEGRATION_TEXT, useApi } from './api';
import {
  MAPPING_OPTIONS,
  MASTER_MAPPING_RESOURCE,
  TARGETS,
  TARGET_OPTIONS,
  mappingList,
  prepareMasterMapping,
  statusFor,
  statusOptions,
  type MappingDetail,
  type MappingItem,
  type TargetType,
} from './mappingApi';
import { MappingForm } from './MappingForm';

export const REGION_MAPPING = 'mapping-list';

const textsFor = (noun: string) => ({
  loadingText: `${noun} 매핑을 불러오는 중입니다.`,
  emptyTitle: `등록된 ${noun}이 없습니다.`,
  noResultsTitle: `조건에 맞는 ${noun}이 없습니다.`,
  unmappedEmptyTitle: `미매핑 ${noun}이 없습니다.`,
});

export function mappingColumns(target: TargetType, tz: string | undefined): GridColumn<MappingItem>[] {
  const t = TARGETS[target];
  return [
    { id: 'number', header: t.number, sortable: true, cell: (m, ctx) => ctx.link(m.number) },
    {
      id: 'name',
      header: t.name,
      sortable: true,
      cell: (m) => (
        <>
          {m.name}
          {m.status === t.off.value && (
            <>
              {' '}
              <span className="p-chip gray">{t.off.label}</span>
            </>
          )}
        </>
      ),
    },
    { id: 'erpId', header: t.erpId, sortable: true, cell: (m) => m.erpId ?? DASH },
    ...(target === 'PRODUCT' ? [{ id: 'erpUom', header: '대상 단위', hideSm: true, cell: (m: MappingItem) => m.erpUom ?? DASH }] : []),
    {
      id: 'state',
      header: '상태',
      cell: (m) =>
        m.mappingStatus === 'UNMAPPED' ? (
          <span className="p-chip request" data-chip="unmapped">
            <span aria-hidden="true">⚠</span> 미매핑
          </span>
        ) : (
          <span className="p-chip line" data-chip="mapped">
            정상
          </span>
        ),
    },
    {
      id: 'mappingUpdatedAt',
      header: '최근 변경',
      sortable: true,
      descFirst: true,
      hideSm: true,
      cell: (m) => (m.mappingUpdatedAt ? [stampIn(m.mappingUpdatedAt, tz), m.mappingUpdatedBy?.name].filter(Boolean).join(' · ') : DASH),
    },
  ];
}

export function MappingPage() {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const user = useCurrentUser();
  const tz = useCompanySettings()?.timezone;
  const canManage = canAny(user, [PERM.integrationMappingManage]);

  const v = useListView(mappingList, api, textsFor('대상'));
  const target = v.state.filters.target as TargetType;
  const texts = textsFor(TARGETS[target].noun);
  const status = statusFor(target, v.state.filters.status);
  const mapping = v.state.filters.mapping;
  const columns = useMemo(() => mappingColumns(target, tz), [target, tz]);

  // 빈 상태 구분: 미매핑 0건 · 검색·필터 결과 없음 · 마스터 없음. 대상 전환은 조건이 아니다
  const searched = !!v.state.q || !!status || mapping === 'MAPPED';
  const isEmpty = v.status === 'empty' || v.status === 'no-results';
  const gridStatus = isEmpty ? (searched ? 'no-results' : 'empty') : v.status;
  const emptyTitle = mapping === 'UNMAPPED' ? texts.unmappedEmptyTitle : texts.emptyTitle;
  const announce = v.status === 'loading' || v.status === 'refetching' ? texts.loadingText : isEmpty ? (searched ? texts.noResultsTitle : emptyTitle) : v.announce;
  const clearConditions = () => v.update({ filters: { status: '', mapping: '' }, q: '' });

  const flow = useModalFlow<'edit'>();
  const [editing, setEditing] = useState<MappingItem | null>(null);
  const edit = (m: MappingItem) => {
    setEditing(m);
    flow.open('edit');
  };

  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: [MASTER_MAPPING_RESOURCE] }),
      // 연동 요청 서랍의 품목 매핑 표도 같은 매핑을 보여 준다
      qc.invalidateQueries({ queryKey: [INTEGRATION_RESOURCE] }),
    ]);

  /** 412 `최신 내용 불러오기`: 단건 조회가 없어 번호로 목록을 다시 읽어 그 대상을 찾는다 */
  const reload = async () => {
    const current = editing;
    if (!current) return;
    try {
      const res = await api.get<ListPage<MappingItem>>(`/${MASTER_MAPPING_RESOURCE}`, {
        query: buildListParams({ q: current.number, pageSize: 200, filters: { targetType: current.targetType } }),
      });
      const latest = res.data.items.find((m) => m.id === current.id);
      await invalidate();
      if (latest) setEditing(latest);
      return latest && { erpId: latest.erpId ?? '', erpUom: latest.erpUom ?? '' };
    } catch (e) {
      toast(describeError(e).message, { tone: 'error' });
    }
  };

  const saved = async () => {
    await invalidate();
    flow.close();
    toast(INTEGRATION_TEXT.mappingSaved);
  };

  return (
    <div className="c-page c-fill">
      <section className="p-card c-gridcard" aria-labelledby="mapTitle" data-screen="erp-mapping" data-focus-region="">
        <ListHead title="ERP 매핑 점검" titleId="mapTitle" count={v.total} busy={v.status === 'refetching'} />
        <FilterBar>
          <SegmentFilter name="target" label="대상" options={TARGET_OPTIONS} value={target} onChange={(x) => v.update({ filters: { target: x, status: '' } })} />
          <SearchInput value={v.state.q} onCommit={v.setQ} label="매핑 검색" placeholder="번호·이름·ERP ID로 검색" />
          <SegmentFilter name="mapping" label="매핑 여부" options={MAPPING_OPTIONS} value={mapping} onChange={(x) => v.setFilter('mapping', x)} />
          <SegmentFilter name="status" label={`${TARGETS[target].noun} 상태`} options={statusOptions(target)} value={status} onChange={(x) => v.setFilter('status', x)} />
          {!canManage && (
            <span className="p-hint" data-slot="read-only">
              조회 전용 · 매핑 등록·정정 권한이 없습니다.
            </span>
          )}
          <span className="c-spacer" />
          <RefreshButton onRefresh={v.refresh} />
        </FilterBar>
        <DataGrid
          region={REGION_MAPPING}
          labelledBy="mapTitle"
          describedBy="pagerText"
          columns={columns}
          rows={v.items}
          getRowId={mappingList.getId}
          onRowActivate={canManage ? edit : undefined}
          rowActionLabel={(m) => `${m.number} ${m.name} 매핑 ${m.mappingStatus === 'MAPPED' ? '정정' : '등록'}`}
          sort={v.state.sort}
          onSortChange={v.setSort}
          status={gridStatus}
          error={v.error}
          selectedId={flow.key ? editing?.id : null}
          containerRef={v.containerRef}
          views={{
            loadingText: texts.loadingText,
            empty: { title: emptyTitle },
            noResults: { title: texts.noResultsTitle, onReset: clearConditions },
            onRetry: v.refresh,
          }}
        />
        <Pager total={v.total} page={v.state.page} pageSize={v.pageSize} onPage={v.setPage} textId="pagerText" />
        <LiveAnnouncer text={announce} />
      </section>
      {flow.key === 'edit' && editing && (
        <MappingForm<MappingDetail>
          key={editing.id}
          customer={editing.targetType === 'CUSTOMER'}
          subject={`'${editing.number} ${editing.name}' ${TARGETS[editing.targetType].noun}`}
          registered={editing.mappingStatus === 'MAPPED'}
          current={{ erpId: editing.erpId ?? '', erpUom: editing.erpUom ?? '' }}
          uomRequired={false}
          prepare={(x) =>
            prepareMasterMapping(api, editing, editing.targetType === 'CUSTOMER' || !x.erpUom ? { erpId: x.erpId } : { erpId: x.erpId, erpUom: x.erpUom })
          }
          mapField={(path) => (path === 'erpId' ? (editing.targetType === 'CUSTOMER' ? 'erpCustomerId' : 'erpItemId') : path === 'erpUom' ? 'erpUom' : null)}
          onDone={saved}
          onReload={reload}
          onClose={flow.close}
          returnFocus={flow.returnFocus}
        />
      )}
    </div>
  );
}
