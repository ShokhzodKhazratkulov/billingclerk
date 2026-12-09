import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope, currentActorScope } from './actor-scope';
import {
  recoverMobileOrganizationWithDeviceFence,
  selectMobileOrganizationWithDeviceFence,
} from './mobile-workspace-notifications';
import { WorkspaceStateUnconfirmedError } from './mobile-organizations';
import { bindWorkspaceSession } from './workspace-session';

const state = vi.hoisted(() => ({
  suspend: vi.fn(), revoke: vi.fn(), resume: vi.fn(), api: vi.fn(),
  register: vi.fn(),
  cookie: '', selection: null as string | null,
  writes: [] as [string, string][],
  fault: (_key: string, _value: string, _attempt: number): 'throw' | 'drop' | null => null,
}));
vi.mock('./mobile-device-client', () => ({
  suspendMobileDeviceRegistration: state.suspend,
  revokeMobileInstallation: state.revoke,
  resumeMobileDeviceRegistration: state.resume,
}));
vi.mock('./api', () => ({ apiRequestWithDeadline: state.api }));
vi.mock('./notification-registration', () => ({ registerCurrentNotificationState: state.register }));
vi.mock('@better-auth/expo/client', () => ({
  storageAdapter: (storage: unknown) => storage,
  getSetCookie: (header: string, previous: string) => {
    const jar = JSON.parse(previous);
    jar.bc_active_org = { value: header.split(';')[0].split('=')[1] };
    return JSON.stringify(jar);
  },
}));
vi.mock('expo-secure-store', () => ({
  getItem: (key: string) => key === 'billingclerk_cookie' ? state.cookie : key === 'billingclerk_active_workspace_v1' ? state.selection : null,
  setItem: (key: string, value: string) => {
    state.writes.push([key, value]);
    const fault = state.fault(key, value, state.writes.length);
    if (fault === 'throw') throw new Error('Synthetic storage failure');
    if (fault === 'drop') return;
    if (key === 'billingclerk_cookie') state.cookie = value;
    else state.selection = value;
  },
  deleteItemAsync: async (key: string) => {
    if (key === 'billingclerk_active_workspace_v1') state.selection = null;
  },
}));

const actor = { userId: 'operator', orgId: 'old-org' };
const oldCookie = JSON.stringify({
  'better-auth.session_token': { value: 'synthetic-session' },
  bc_active_org: { value: actor.orgId },
});
const oldSelection = JSON.stringify({ userId: actor.userId, organizationId: actor.orgId });

beforeEach(() => {
  vi.resetAllMocks();
  bindActorScope(actor);
  state.cookie = oldCookie;
  state.selection = oldSelection;
  state.writes = [];
  state.fault = () => null;
  state.api.mockResolvedValue({ ok: true, activeOrgId: 'new-org' });
  bindWorkspaceSession(actor.userId, 'session-A');
});

describe('workspace persistence and notification handoff', () => {
  it('confirms revocation before persisting the new pair, then resumes for its actor', async () => {
    const events: string[] = [];
    state.suspend.mockImplementation(async () => { events.push('suspend'); });
    state.revoke.mockImplementation(async () => { expect(currentActorScope()).toEqual(actor); events.push('revoke'); });
    state.api.mockImplementation(async () => { expect(currentActorScope()).toBeNull(); events.push('select'); return { ok: true, activeOrgId: 'new-org' }; });
    state.resume.mockImplementation(() => {
      expect(currentActorScope()).toEqual({ ...actor, orgId: 'new-org' });
      expect(JSON.parse(state.cookie).bc_active_org.value).toBe('new-org');
      expect(JSON.parse(state.selection ?? '{}').organizationId).toBe('new-org');
      events.push('resume');
    });
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).resolves.toBe('new-org');
    expect(events).toEqual(['suspend', 'revoke', 'select', 'resume']);
  });

  it('keeps the current workspace when revocation is uncertain', async () => {
    state.revoke.mockRejectedValue(new Error('Timeout'));
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).rejects.toThrow('Timeout');
    expect(state.api).not.toHaveBeenCalled();
    expect(currentActorScope()).toEqual(actor);
    expect(state.resume).toHaveBeenCalledOnce();
  });

  it('restores the old actor if the server refuses selection before storage changes', async () => {
    state.api.mockRejectedValue(new Error('Selection refused'));
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).rejects.toThrow('Selection refused');
    expect(currentActorScope()).toEqual(actor);
    expect(state.cookie).toBe(oldCookie);
    expect(state.resume).toHaveBeenCalledOnce();
  });

  it('restores BOTH previous values when the first write succeeds and the second throws', async () => {
    state.fault = (_key, _value, attempt) => attempt === 2 ? 'throw' : null;
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).rejects.toThrow('previous workspace remains selected');
    expect(state.cookie).toBe(oldCookie);
    expect(state.selection).toBe(oldSelection);
    expect(state.writes.slice(2)).toEqual([
      ['billingclerk_cookie', oldCookie], ['billingclerk_active_workspace_v1', oldSelection],
    ]);
    expect(currentActorScope()).toEqual(actor);
    expect(state.resume).toHaveBeenCalledOnce();
  });

  it('rolls back a silent write/readback mismatch', async () => {
    state.fault = (_key, _value, attempt) => attempt === 2 ? 'drop' : null;
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).rejects.toThrow('previous workspace remains selected');
    expect(state.cookie).toBe(oldCookie);
    expect(state.selection).toBe(oldSelection);
    expect(currentActorScope()).toEqual(actor);
    expect(state.resume).toHaveBeenCalledOnce();
  });

  it('keeps actor null and registration suspended when rollback cannot be verified', async () => {
    state.fault = (_key, _value, attempt) => attempt === 2 ? 'throw' : attempt === 3 ? 'drop' : null;
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).rejects.toMatchObject({ code: 'workspace_state_unconfirmed' });
    expect(state.writes).toHaveLength(4);
    expect(JSON.parse(state.cookie).bc_active_org.value).toBe('new-org');
    expect(state.selection).toBe(oldSelection);
    expect(currentActorScope()).toBeNull();
    expect(state.resume).not.toHaveBeenCalled();
  });

  it('resumes after explicit authoritative recovery verifies the complete pair', async () => {
    state.fault = (_key, _value, attempt) => attempt === 2 ? 'throw' : attempt === 3 ? 'drop' : null;
    await expect(selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org')).rejects.toBeInstanceOf(WorkspaceStateUnconfirmedError);
    state.fault = () => null;
    state.api.mockResolvedValue({ activeOrgId: 'new-org', organizations: [{ id: 'new-org', name: 'New company', role: 'driver' }] });
    await recoverMobileOrganizationWithDeviceFence(actor.userId);
    expect(state.api.mock.calls.at(-1)?.[2]).toEqual({ cache: 'no-store' });
    expect(currentActorScope()).toEqual({ ...actor, orgId: 'new-org' });
    expect(JSON.parse(state.cookie).bc_active_org.value).toBe('new-org');
    expect(JSON.parse(state.selection ?? '{}').organizationId).toBe('new-org');
    expect(state.resume).toHaveBeenCalledOnce();
  });

  it('keeps failed recovery isolated and permits a later explicit attempt', async () => {
    bindActorScope(null);
    state.api.mockRejectedValueOnce(new Error('Offline'));
    await expect(recoverMobileOrganizationWithDeviceFence(actor.userId)).rejects.toMatchObject({ code: 'workspace_state_unconfirmed' });
    expect(currentActorScope()).toBeNull();
    expect(state.resume).not.toHaveBeenCalled();
    state.api.mockResolvedValue({ activeOrgId: 'old-org', organizations: [{ id: 'old-org', name: 'Old company', role: 'driver' }] });
    await recoverMobileOrganizationWithDeviceFence(actor.userId);
    expect(currentActorScope()).toEqual(actor);
    expect(state.resume).toHaveBeenCalledOnce();
  });

  it.each(['resolve', 'reject'] as const)('ignores a stale recovery %s after a different account signs in', async (completion) => {
    let finish!: (value: unknown) => void;
    let fail!: (reason: Error) => void;
    state.api.mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    const recovery = recoverMobileOrganizationWithDeviceFence(actor.userId);
    await vi.waitFor(() => expect(state.api).toHaveBeenCalledOnce());
    const nextActor = { userId: 'account-B', orgId: 'B-org' };
    const nextCookie = JSON.stringify({ 'better-auth.session_token': { value: 'B-token' }, bc_active_org: { value: 'B-org' } });
    const nextSelection = JSON.stringify({ userId: 'account-B', organizationId: 'B-org' });
    bindWorkspaceSession('account-B', 'session-B');
    bindActorScope(nextActor);
    state.cookie = nextCookie;
    state.selection = nextSelection;
    if (completion === 'resolve') finish({ activeOrgId: 'new-org', organizations: [{ id: 'new-org', name: 'New', role: 'driver' }] });
    else fail(new Error('Old request failed'));
    await expect(recovery).rejects.toThrow();
    expect(state.writes).toEqual([]);
    expect(state.cookie).toBe(nextCookie);
    expect(state.selection).toBe(nextSelection);
    expect(currentActorScope()).toEqual(nextActor);
    expect(state.resume).not.toHaveBeenCalled();
  });

  it('rejects stale selection after sign-out without rebinding the old actor', async () => {
    let finish!: (value: unknown) => void;
    state.api.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const selection = selectMobileOrganizationWithDeviceFence(actor.userId, 'new-org');
    await vi.waitFor(() => expect(state.api).toHaveBeenCalledOnce());
    bindWorkspaceSession(null, null);
    bindActorScope(null);
    state.cookie = '{}';
    state.selection = null;
    finish({ ok: true, activeOrgId: 'new-org' });
    await expect(selection).rejects.toMatchObject({ code: 'workspace_session_changed' });
    expect(state.writes).toEqual([]);
    expect(currentActorScope()).toBeNull();
    expect(state.resume).not.toHaveBeenCalled();
  });
});
