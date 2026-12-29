/**
 * 사용자 등록·이름 수정·역할 변경 모달 (V9-FE, screen-spec §9.6 `등록·수정 모달`).
 *
 *   create  POST(새 멱등 키). 이메일*·표시명*·초기 비밀번호*(12자 이상)·역할*. 중복 이메일은 409 EMAIL_ALREADY_REGISTERED →
 *           이메일 칸 아래 서버 문구(모달은 그대로, 입력 유지). 비밀번호는 보낼 때 폼 값에서 즉시 비운다.
 *   rename  PATCH(If-Match). 표시명만 — 상태·역할은 PATCH로 바꾸지 않는다.
 *   roles   PUT(전체 교체). 성공하면 대상 사용자의 세션이 폐기된다 — 모달 안내에 알린다.
 *
 * 비밀번호: `type=password` · `autocomplete=new-password`, 콘솔·URL·저장소에 남기지 않는다.
 */
import { isApiError } from '../api/problem';
import { Countdown, errorId } from '../auth/loginForm';
import { describeError } from '../api/errorCatalog';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { ApiClient } from '../api/client';
import { FieldShell, ModalForm, TextField, useAppForm, useField, type AppForm } from '../forms';
import type { FocusTarget } from '../ui/focus';
import { ErrorContent } from '../ui/states';
import { MIN_PASSWORD_LENGTH, ROLES_RESOURCE, listRoles, prepareAssignRoles, prepareCreateUser, prepareRenameUser, roleName, type AdminUser, type AdminUserDetail, type RoleChoice } from './users';

export function useRoleChoices(api: ApiClient, options?: { fresh?: boolean }) {
  return useQuery<RoleChoice[]>({
    queryKey: [ROLES_RESOURCE, 'choices'],
    queryFn: ({ signal }) => listRoles(api, signal),
    staleTime: 5 * 60_000,
    // 선택 창은 열 때마다 다시 읽는다(그사이 역할이 켜지거나 꺼졌을 수 있다)
    ...(options?.fresh ? { refetchOnMount: 'always' as const } : {}),
  });
}

/** 보낼 역할: 서버가 꺼졌다고 한 역할은 뺀다(서버가 422로 거부한다). 목록을 모르면 그대로 */
function sendableRoles(selected: readonly string[], choices: readonly RoleChoice[] | undefined): string[] {
  return selected.filter((code) => choices?.find((c) => c.code === code)?.isActive !== false);
}

const sameSet = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

/** 서버가 `roles`를 거부하면(422 — 그사이 꺼진 역할 등) 선택지를 다시 읽는다. 입력은 그대로 */
function useRefetchRolesOnReject<V extends { roles: string[] }>(form: AppForm<V>, refetch: () => unknown) {
  const rejected = !!form.problem?.display.fieldMessages.some((m) => m.field === 'roles');
  useEffect(() => {
    if (rejected) void refetch();
  }, [rejected, form.problem, refetch]);
}

/** 역할 선택(체크 묶음) — 서버 `/admin/roles`의 켜진 역할. 불러오는 중·실패(다시 시도)·없음 */
function RolePicker({ api, name, disabled }: { api: ApiClient; name: string; disabled?: boolean }) {
  const q = useRoleChoices(api);
  const choices = q.data?.filter((r) => r.isActive);
  const f = useField({ name, label: '역할', required: true, disabled });
  const value = (f.value as string[] | undefined) ?? [];
  const toggle = (code: string, on: boolean) => f.onChange(on ? [...value.filter((c) => c !== code), code] : value.filter((c) => c !== code));
  return (
    <FieldShell id={f.id} label="역할" required hint="한 가지 이상 선택해주세요." hintId={f.hintId} error={f.error} errId={f.errId} name={name} group>
      <div role="group" aria-labelledby={`${f.id}-label`} aria-describedby={f.describedBy} data-region="role-picker" data-state={q.isError && !choices ? 'error' : q.isPending ? 'loading' : choices?.length === 0 ? 'empty' : undefined}>
        {q.isPending && <span className="p-hint">역할 목록을 불러오고 있습니다…</span>}
        {choices?.length === 0 && <span className="p-hint">ⓘ 배정할 수 있는 역할이 없습니다.</span>}
        {q.isError && !choices && <ErrorContent error={q.error} title="역할 목록을 불러오지 못했습니다." onRetry={() => void q.refetch()} />}
        {choices?.map((r) => (
          <label key={r.code} className="c-cbx" data-role={r.code}>
            <input type="checkbox" checked={value.includes(r.code)} disabled={disabled} onChange={(e) => toggle(r.code, e.target.checked)} />
            <span>{r.name}</span>
          </label>
        ))}
      </div>
    </FieldShell>
  );
}

interface CommonProps {
  api: ApiClient;
  onClose: () => void;
  returnFocus?: FocusTarget | null;
  /** 저장 성공 — 호출부가 토스트·재조회·모달 닫기 */
  onSaved: (saved: AdminUserDetail) => void;
}

const NO_ACTIVE_ROLE = '역할을 한 가지 이상 선택해주세요.';

// ---------------------------------------------------------------- 등록

interface CreateValues {
  email: string;
  displayName: string;
  password: string;
  roles: string[];
}

/** 거절 한도(429 `RATE_LIMITED`)는 서버 문구를 쓴다(P7 §4) — 횟수·시간은 화면에 적지 않고, 남은 시간은 `Retry-After`로 */
function describeCreateError(e: unknown) {
  const d = describeError(e);
  return isApiError(e) && d.code === 'RATE_LIMITED' ? { ...d, message: e.problem.detail || d.message } : d;
}

export function UserCreateModal({ api, onClose, returnFocus, onSaved }: CommonProps) {
  const choices = useRoleChoices(api, { fresh: true });
  const clearPassword = useRef<() => void>(() => {});
  const form = useAppForm<CreateValues, AdminUserDetail>({
    defaultValues: { email: '', displayName: '', password: '', roles: [] },
    prepare: (v) => {
      const sub = prepareCreateUser(api, { email: v.email.trim(), displayName: v.displayName.trim(), password: v.password, roles: sendableRoles(v.roles, choices.data) });
      // 본문은 Submission에 고정됐다 — 폼에 남은 비밀번호는 제출 즉시 비운다(오류가 나도 다시 입력받는다)
      clearPassword.current();
      return sub;
    },
    onSuccess: (res) => onSaved(res.data),
    fieldForCode: { EMAIL_ALREADY_REGISTERED: 'email' },
    describe: describeCreateError,
  });
  useLayoutEffect(() => {
    clearPassword.current = () => form.methods.setValue('password', '', { shouldDirty: false });
  });
  useRefetchRolesOnReject(form, choices.refetch);
  const picked = form.methods.watch('roles') ?? [];
  const error = form.problem?.error;
  const retryAfter = isApiError(error) && error.problem.kind === 'rateLimited' ? error.problem.retryAfterSeconds : null;
  return (
    <ModalForm
      form={form}
      title="사용자를 등록합니다."
      submitLabel="등록"
      pendingLabel="등록 중…"
      onClose={onClose}
      returnFocus={returnFocus}
      // 고른 역할이 그사이 모두 꺼졌으면 보낼 것이 없다
      blockedReason={picked.length > 0 && sendableRoles(picked, choices.data).length === 0 ? NO_ACTIVE_ROLE : null}
    >
      <TextField name="email" label="이메일" required type="email" inputMode="email" maxLength={254} autoFocus hint="로그인에 쓰는 주소입니다. 등록 후에는 바꿀 수 없습니다." />
      <TextField name="displayName" label="표시명" required maxLength={100} />
      <TextField
        name="password"
        label="초기 비밀번호"
        required
        type="password"
        autoComplete="new-password"
        maxLength={128}
        hint={`${MIN_PASSWORD_LENGTH}자 이상. 사용자에게 직접 전달해주세요. 화면과 기록에 남지 않습니다.`}
        validate={(v) => (typeof v === 'string' && v.length < MIN_PASSWORD_LENGTH ? `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.` : null)}
      />
      <RolePicker api={api} name="roles" />
      {retryAfter !== null && (
        <p className="p-hint">
          <Countdown key={errorId(error)} seconds={retryAfter} />
        </p>
      )}
    </ModalForm>
  );
}

// ---------------------------------------------------------------- 이름 수정

export function UserRenameModal({ api, user, reload, onClose, returnFocus, onSaved }: CommonProps & { user: AdminUser; reload: () => Promise<AdminUser | undefined> }) {
  const latest = useRef<AdminUser>(user);
  const form = useAppForm<{ displayName: string }, AdminUserDetail>({
    defaultValues: { displayName: user.displayName },
    prepare: (v) => prepareRenameUser(api, latest.current, v.displayName.trim()),
    onSuccess: (res) => onSaved(res.data),
    onReload: async () => {
      const fresh = await reload();
      if (!fresh) return;
      latest.current = fresh;
      return { displayName: fresh.displayName };
    },
  });
  return (
    <ModalForm form={form} title="사용자 이름을 수정합니다." submitLabel="저장" pendingLabel="저장 중…" onClose={onClose} returnFocus={returnFocus} blockedReason={!form.dirty ? '변경한 내용이 없습니다.' : null}>
      <TextField name="displayName" label="표시명" required maxLength={100} autoFocus />
    </ModalForm>
  );
}

// ---------------------------------------------------------------- 역할 변경

export function UserRolesModal({ api, user, reload, onClose, returnFocus, onSaved }: CommonProps & { user: AdminUser; reload: () => Promise<AdminUser | undefined> }) {
  const latest = useRef<AdminUser>(user);
  /** 지금 체크가 올라선 목록 — 연 때의 목록, 고치지 않고 다시 읽었으면 그 최신 목록 */
  const from = useRef<readonly string[]>(user.roles);
  const choices = useRoleChoices(api, { fresh: true });
  const form = useAppForm<{ roles: string[] }, AdminUserDetail>({
    defaultValues: { roles: [...user.roles] },
    prepare: (v) => prepareAssignRoles(api, latest.current, sendableRoles(v.roles, choices.data)),
    onSuccess: (res) => onSaved(res.data),
    onReload: async () => {
      // 선택지(꺼짐 여부·새 역할)도 함께 읽는다 — 옛 선택지로 거르면 체크 칸과 보내는 값이 갈린다. 하나라도 못 읽으면 아무것도 바꾸지 않는다
      const [fresh] = await Promise.all([reload(), choices.refetch({ throwOnError: true })]);
      if (!fresh) return;
      latest.current = fresh;
      return { roles: [...fresh.roles] };
    },
  });
  useRefetchRolesOnReject(form, choices.refetch);
  const known = choices.data ?? (choices.isError ? [] : undefined);
  const current = user.roles.map((c) => roleName(c, known)).join(', ');
  const watched = form.methods.watch('roles');
  const picked = useMemo(() => watched ?? [], [watched]);
  // 목록은 한 칸이고 집합으로 본다. 체크를 도로 돌려 놓았으면 고치지 않은 것이라 최신 목록을 보인다
  const base = form.baseline.roles;
  const { reset } = form.methods;
  useLayoutEffect(() => {
    if (sameSet(picked, base)) from.current = base;
    else if (sameSet(picked, from.current)) {
      from.current = base;
      reset({ roles: [...base] });
    }
  }, [picked, base, reset]);
  const sending = sendableRoles(picked, choices.data);
  // 배경에서 다시 읽힌 `user`가 아니라 비교 기준과 견준다 — 아무것도 안 고쳤는데 저장이 켜지지 않게
  const same = sameSet(sending, base);
  // 이 사용자가 가졌거나 창을 연 사이에 꺼진 역할 — 저장하면 빠진다(저장 전에 이름을 모두 알린다)
  const dropped = [...new Set([...user.roles, ...picked])].filter((c) => choices.data?.find((r) => r.code === c)?.isActive === false);
  return (
    <ModalForm
      form={form}
      title={`'${user.displayName}'의 역할을 변경합니다.`}
      icon
      submitLabel="역할 변경"
      pendingLabel="변경 중…"
      onClose={onClose}
      returnFocus={returnFocus}
      blockedReason={picked.length > 0 && sending.length === 0 ? NO_ACTIVE_ROLE : same ? '변경한 내용이 없습니다.' : null}
      intro={
        <>
          <span className="p-hint" data-slot="roles-session-notice">
            역할을 바꾸면 이 사용자의 로그인 세션이 모두 종료되어 다시 로그인해야 합니다.
          </span>
          <span className="p-hint">현재 역할: {current || '없음'}</span>
          {dropped.length > 0 && (
            <span className="p-hint" data-slot="inactive-roles-notice">
              ⚠ 비활성 역할({dropped.map((c) => roleName(c, known)).join(', ')})은 저장하면 빠집니다.
            </span>
          )}
        </>
      }
    >
      <RolePicker api={api} name="roles" />
    </ModalForm>
  );
}
