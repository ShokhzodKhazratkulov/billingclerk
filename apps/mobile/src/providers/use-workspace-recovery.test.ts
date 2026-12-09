import { beforeEach, describe, expect, it, vi } from 'vitest';
import { beginWorkspaceIntent, bindWorkspaceSession, captureWorkspaceContinuation, useWorkspaceRecovery } from './use-workspace-recovery';
import { WorkspaceStateUnconfirmedError } from '@/lib/workspace-state';
import { resolveOrganizationWorkspaceBoundary } from './app-context-contract';

const state = vi.hoisted(() => ({
  cookie: '{}', values: [] as unknown[], refs: [] as { current: unknown }[], cursor: 0, refCursor: 0,
  updates: vi.fn(), effects: [] as (() => void)[], recover: vi.fn(), suspend: vi.fn(), bindActor: vi.fn(),
  cancelQueries: vi.fn(), removeQueries: vi.fn(), clearMutations: vi.fn(), setQueryData: vi.fn(),
  reloadSession: vi.fn(),
}));
vi.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => { state.effects.push(effect); },
  useRef: (initial: unknown) => { const index = state.refCursor++; return state.refs[index] ??= { current: initial }; },
  useState: (initial: unknown) => {
    const index = state.cursor++;
    if (!(index in state.values)) state.values[index] = initial;
    return [state.values[index], (value: unknown) => { state.updates(value); state.values[index] = value; }];
  },
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({
  cancelQueries: state.cancelQueries, removeQueries: state.removeQueries,
  getMutationCache: () => ({ clear: state.clearMutations }), setQueryData: state.setQueryData,
}) }));
vi.mock('@/lib/mobile-workspace-notifications', () => ({ recoverMobileOrganizationWithDeviceFence: state.recover }));
vi.mock('@/lib/mobile-device-client', () => ({ suspendMobileDeviceRegistration: state.suspend }));
vi.mock('@/lib/actor-scope', () => ({ bindActorScope: state.bindActor }));
vi.mock('@better-auth/expo/client', () => ({ storageAdapter: (storage: unknown) => storage }));
vi.mock('expo-secure-store', () => ({ getItem: () => state.cookie }));

function WorkspaceRecoveryHarness(userId: string, error: Error | null) {
  state.cursor = 0; state.refCursor = 0;
  return useWorkspaceRecovery(userId, error, state.reloadSession);
}
function signIn(userId: string) {
  state.cookie = JSON.stringify({ 'better-auth.session_token': { value: userId } });
  bindWorkspaceSession(userId, `session-${userId}`);
}

beforeEach(() => {
  vi.resetAllMocks(); state.values = []; state.refs = []; state.effects = [];
  signIn('A');
});

describe('workspace recovery account continuation', () => {
  it.each(['resolve', 'reject'] as const)('does not touch B cache/error state when A recovery later %ss', async (completion) => {
    let finish!: (value: unknown) => void;
    let fail!: (reason: Error) => void;
    state.recover.mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    const old = WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError());
    const operation = old.recover();
    await vi.waitFor(() => expect(state.recover).toHaveBeenCalledOnce());
    signIn('B');
    expect(WorkspaceRecoveryHarness('B', null).error).toBeNull();
    state.updates.mockClear();
    if (completion === 'resolve') finish({ activeOrgId: 'A-org', organizations: [] });
    else fail(new Error('A request failed'));
    await operation;
    expect(state.removeQueries).not.toHaveBeenCalled();
    expect(state.clearMutations).not.toHaveBeenCalled();
    expect(state.setQueryData).not.toHaveBeenCalled();
    expect(state.updates).not.toHaveBeenCalled();
  });

  it('checks the session again after asynchronous query cancellation', async () => {
    let finish!: () => void;
    state.cancelQueries.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const operation = WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    state.updates.mockClear();
    signIn('B'); finish(); await operation;
    expect(state.recover).not.toHaveBeenCalled();
    expect(state.updates).not.toHaveBeenCalled();
  });

  it('retires reads before query cancellation yields and keeps admission closed through cache replacement', async () => {
    const oldRead = captureWorkspaceContinuation('A');
    let finish!: () => void;
    state.cancelQueries.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    state.recover.mockResolvedValue({ activeOrgId: 'new-org', organizations: [] });
    state.setQueryData.mockImplementation(() => {
      expect(() => captureWorkspaceContinuation('A')).toThrow();
    });
    const operation = WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    expect(oldRead.isCurrent()).toBe(false);
    expect(() => captureWorkspaceContinuation('A')).toThrow();
    finish();
    await operation;
    expect(state.setQueryData).toHaveBeenCalledOnce();
    expect(captureWorkspaceContinuation('A').isCurrent()).toBe(true);
  });

  it('does not run an old error effect after a new account binds', () => {
    WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError());
    signIn('B');
    for (const effect of state.effects) effect();
    expect(state.bindActor).not.toHaveBeenCalled();
    expect(state.suspend).not.toHaveBeenCalled();
  });

  it('keeps an unconfirmed raw query error visible with cached active-org data', () => {
    const rawError = new WorkspaceStateUnconfirmedError();
    const boundary = resolveOrganizationWorkspaceBoundary({
      demoEnabled: false, hasAuthenticatedSession: true, activeOrganizationId: 'old-org',
      queryHasData: true, queryPending: false, queryError: rawError,
    });
    expect(boundary.error).toBeNull();
    expect(WorkspaceRecoveryHarness('A', rawError).error).toBe(rawError);
  });

  it('keeps a proven failed-write error visible for A with damaged auth, then drops it for B', () => {
    const continuation = captureWorkspaceContinuation('A');
    const hook = WorkspaceRecoveryHarness('A', null);
    state.cookie = '';
    const error = new WorkspaceStateUnconfirmedError(() => state.cookie === '');
    hook.capture(error, continuation);
    expect(WorkspaceRecoveryHarness('A', null).error).toBe(error);
    signIn('B');
    expect(WorkspaceRecoveryHarness('B', null).error).toBeNull();
  });

  it('preserves a damaged-auth recovery failure and suspends its actor without a healthy cookie', async () => {
    const failure = new WorkspaceStateUnconfirmedError(() => state.cookie === '');
    state.recover.mockImplementation(async () => { state.cookie = ''; throw failure; });
    await WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    expect(WorkspaceRecoveryHarness('A', null).error).toBe(failure);
    state.effects.at(-1)?.();
    expect(state.bindActor).toHaveBeenCalledWith(null);
    expect(state.suspend).toHaveBeenCalledOnce();
  });

  it('refreshes session authority when damaged auth prevents workspace recovery', async () => {
    state.cookie = '';
    await WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    expect(state.reloadSession).toHaveBeenCalledOnce();
    expect(state.recover).not.toHaveBeenCalled();
  });

  it('does not refresh authentication when another workspace operation owns the session', async () => {
    const intent = beginWorkspaceIntent('A');
    try {
      await WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
      expect(state.reloadSession).not.toHaveBeenCalled();
      expect(state.recover).not.toHaveBeenCalled();
      expect(intent.isCurrent()).toBe(true);
    } finally { intent.release(); }
  });

  it('does not expose an old session-refresh error after B signs in', async () => {
    state.cookie = '';
    let fail!: (error: Error) => void;
    state.reloadSession.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const old = WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    state.updates.mockClear();
    signIn('B'); fail(new Error('Old refresh failed')); await old;
    expect(state.updates).not.toHaveBeenCalled();
  });

  it('keeps a local-only failure visible throughout a retry cancellation and authority request', async () => {
    state.recover.mockRejectedValueOnce(new Error('Synthetic network failure'));
    await WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    const failed = WorkspaceRecoveryHarness('A', null);
    expect(failed.error).toBeInstanceOf(WorkspaceStateUnconfirmedError);
    let finishCancellation!: () => void;
    let finishRecovery!: (value: unknown) => void;
    state.cancelQueries.mockImplementation(() => new Promise<void>((resolve) => { finishCancellation = resolve; }));
    state.recover.mockImplementation(() => new Promise((resolve) => { finishRecovery = resolve; }));
    const retry = failed.recover();
    expect(WorkspaceRecoveryHarness('A', null).error).toBe(failed.error);
    finishCancellation();
    await vi.waitFor(() => expect(state.recover).toHaveBeenCalledTimes(2));
    expect(WorkspaceRecoveryHarness('A', null).error).toBe(failed.error);
    finishRecovery({ activeOrgId: 'A-org', organizations: [] });
    await retry;
    expect(WorkspaceRecoveryHarness('A', null).error).toBeNull();
  });

  it('keeps damaged-auth local failure visible during session refresh and never transfers it to B', async () => {
    const failure = new WorkspaceStateUnconfirmedError(() => state.cookie === '');
    const hook = WorkspaceRecoveryHarness('A', null);
    const continuation = captureWorkspaceContinuation('A');
    state.cookie = ''; hook.capture(failure, continuation);
    let finishRefresh!: () => void;
    state.reloadSession.mockImplementation(() => new Promise<void>((resolve) => { finishRefresh = resolve; }));
    const retry = WorkspaceRecoveryHarness('A', null).recover();
    expect(WorkspaceRecoveryHarness('A', null).error).toBe(failure);
    expect(state.reloadSession).toHaveBeenCalledOnce();
    signIn('B');
    expect(WorkspaceRecoveryHarness('B', null).error).toBeNull();
    state.updates.mockClear(); finishRefresh(); await retry;
    expect(state.updates).not.toHaveBeenCalled();
  });

  it('allows B to recover while an old A request is still pending', async () => {
    let finishA!: (value: unknown) => void;
    state.recover.mockImplementationOnce(() => new Promise((resolve) => { finishA = resolve; }));
    const old = WorkspaceRecoveryHarness('A', new WorkspaceStateUnconfirmedError()).recover();
    await vi.waitFor(() => expect(state.recover).toHaveBeenCalledOnce());
    signIn('B');
    const listed = { activeOrgId: 'B-org', organizations: [] };
    state.recover.mockResolvedValueOnce(listed);
    await WorkspaceRecoveryHarness('B', new WorkspaceStateUnconfirmedError()).recover();
    expect(state.setQueryData).toHaveBeenCalledWith(['mobile-organizations', 'B'], listed);
    finishA({ activeOrgId: 'A-org', organizations: [] }); await old;
    expect(state.setQueryData).toHaveBeenCalledTimes(1);
  });
});
