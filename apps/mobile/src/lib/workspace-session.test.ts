import { beforeEach, describe, expect, it, vi } from 'vitest';
import { beginWorkspaceIntent, bindWorkspaceSession, captureWorkspaceContinuation, captureWorkspaceSession } from './workspace-session';

const state = vi.hoisted(() => ({ cookie: '', readFails: false }));
vi.mock('@better-auth/expo/client', () => ({ storageAdapter: (storage: unknown) => storage }));
vi.mock('expo-secure-store', () => ({
  getItem: () => {
    if (state.readFails) throw new Error('Synthetic storage read failure');
    return state.cookie;
  },
}));

function cookie(session = 'synthetic-A', organization = 'old-org') {
  return JSON.stringify({
    'better-auth.session_token': { value: session },
    bc_active_org: { value: organization },
  });
}

beforeEach(() => {
  state.cookie = cookie();
  state.readFails = false;
  bindWorkspaceSession(null, null);
  bindWorkspaceSession('A', 'session-A');
});

describe('workspace session continuation', () => {
  it('invalidates old reads and refuses new reads until the owning intent releases', () => {
    const old = captureWorkspaceContinuation('A');
    const intent = beginWorkspaceIntent('A');
    expect(old.isCurrent()).toBe(false);
    expect(() => captureWorkspaceContinuation('A')).toThrow();
    expect(() => beginWorkspaceIntent('A')).toThrow();
    state.cookie = cookie('synthetic-A', 'new-org');
    expect(intent.isCurrent()).toBe(true);
    intent.release();
    expect(intent.isCurrent()).toBe(true);
    expect(captureWorkspaceContinuation('A').isCurrent()).toBe(true);
    expect(old.isCurrent()).toBe(false);
  });

  it('an old release cannot admit reads during a later intent or another session', () => {
    const first = beginWorkspaceIntent('A');
    first.release();
    const second = beginWorkspaceIntent('A');
    first.release();
    expect(() => captureWorkspaceContinuation('A')).toThrow();
    expect(first.isCurrent()).toBe(false);
    bindWorkspaceSession('B', 'session-B');
    state.cookie = cookie('synthetic-B', 'B-org');
    const third = beginWorkspaceIntent('B');
    second.release();
    expect(() => captureWorkspaceContinuation('B')).toThrow();
    third.release();
    expect(captureWorkspaceContinuation('B').isCurrent()).toBe(true);
  });

  it('invalidates old reads even when damaged authentication prevents intent capture', () => {
    const old = captureWorkspaceContinuation('A');
    state.cookie = '{}';
    expect(() => beginWorkspaceIntent('A')).toThrow('could not be confirmed');
    state.cookie = cookie();
    expect(old.isCurrent()).toBe(false);
    expect(captureWorkspaceContinuation('A').isCurrent()).toBe(true);
  });

  it('preserves a lease across renders of the same session and workspace-only cookie changes', () => {
    const lease = captureWorkspaceContinuation('A');
    bindWorkspaceSession('A', 'session-A');
    state.cookie = cookie('synthetic-A', 'new-org');
    expect(lease.isCurrent()).toBe(true);
    expect(() => lease.assertCurrent()).not.toThrow();
  });

  it('invalidates an old lease after sign-out even if the exact account and session return', () => {
    const lease = captureWorkspaceContinuation('A');
    bindWorkspaceSession(null, null);
    bindWorkspaceSession('A', 'session-A');
    expect(lease.isCurrent()).toBe(false);
    expect(lease.isSessionCurrent()).toBe(false);
    expect(() => lease.assertCurrent()).toThrow('Your account changed');
    expect(captureWorkspaceContinuation('A').isCurrent()).toBe(true);
  });

  it('invalidates the old lease when the same user signs in with a new session', () => {
    const lease = captureWorkspaceContinuation('A');
    bindWorkspaceSession('A', 'session-A-new');
    expect(lease.isCurrent()).toBe(false);
    expect(lease.isSessionCurrent()).toBe(false);
  });

  it('detects replacement authentication before the new account renders', () => {
    const lease = captureWorkspaceContinuation('A');
    state.cookie = cookie('synthetic-B');
    expect(lease.isSessionCurrent()).toBe(true);
    expect(lease.isCurrent()).toBe(false);
    expect(() => lease.assertCurrent()).toThrow('Your account changed');
  });

  it('allows a session-only error lease with unreadable auth without allowing persistence', () => {
    state.readFails = true;
    expect(captureWorkspaceSession('A').isCurrent()).toBe(true);
    expect(() => captureWorkspaceContinuation('A')).toThrow('could not be confirmed');
  });

  it('rejects a request made for another account before it can acquire a lease', () => {
    expect(() => captureWorkspaceContinuation('B')).toThrow('Your account changed');
    expect(() => captureWorkspaceSession('B')).toThrow('Your account changed');
  });
});
