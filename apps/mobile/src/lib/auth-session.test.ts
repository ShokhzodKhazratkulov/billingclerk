import { describe, expect, it } from 'vitest';
import {
  getAuthSessionIdentity,
  resolveAuthSessionState,
} from './auth-session';

describe('auth session identity', () => {
  it.each([null, undefined, {}])(
    'rejects absent or empty session data (%s)',
    (data) => {
      expect(getAuthSessionIdentity(data)).toBeNull();
    }
  );

  it.each([
    { session: { id: 'session-1' }, user: {} },
    { session: {}, user: { id: 'user-1' } },
    { session: { id: 'session-1' } },
    { user: { id: 'user-1' } },
  ])('rejects missing nested IDs', (data) => {
    expect(getAuthSessionIdentity(data)).toBeNull();
  });

  it.each([
    { session: { id: 'session-1' }, user: { id: '' } },
    { session: { id: '' }, user: { id: 'user-1' } },
    { session: { id: 'session-1' }, user: { id: '   ' } },
    { session: { id: '\t' }, user: { id: 'user-1' } },
  ])('rejects empty or blank IDs', (data) => {
    expect(getAuthSessionIdentity(data)).toBeNull();
  });

  it.each([
    { session: { id: 'session-1' }, user: { id: 123 } },
    { session: { id: false }, user: { id: 'user-1' } },
    { session: { id: 'session-1' }, user: { id: null } },
    { session: { id: {} }, user: { id: 'user-1' } },
  ])('rejects mistyped IDs', (data) => {
    expect(getAuthSessionIdentity(data)).toBeNull();
  });

  it('returns both IDs for valid Better Auth session data', () => {
    expect(
      getAuthSessionIdentity({
        session: { expiresAt: new Date(), id: 'session-1' },
        user: { email: 'driver@example.com', id: 'user-1' },
      })
    ).toEqual({
      sessionId: 'session-1',
      userId: 'user-1',
    });
  });
});

describe('auth session state', () => {
  it('keeps an initial session request pending', () => {
    expect(resolveAuthSessionState(undefined, null, true)).toEqual({
      status: 'pending',
      identity: null,
      error: null,
    });
  });

  it('resolves an absent settled session as signed out', () => {
    expect(resolveAuthSessionState(null, null, false)).toEqual({
      status: 'signed-out',
      identity: null,
      error: null,
    });
  });

  it('resolves malformed settled data as signed out', () => {
    expect(resolveAuthSessionState({ session: {} }, null, false)).toEqual({
      status: 'signed-out',
      identity: null,
      error: null,
    });
  });

  it('preserves a session fetch error for the recovery UI', () => {
    const error = new Error('Session request failed');
    expect(resolveAuthSessionState(null, error, false)).toEqual({
      status: 'error',
      identity: null,
      error,
    });
  });

  it('normalizes a non-Error failure without treating it as signed out', () => {
    const state = resolveAuthSessionState(null, { status: 503 }, false);
    expect(state.status).toBe('error');
    expect(state.error?.message).toBe('Authentication check failed.');
  });

  it('keeps a validated cached identity during a background error', () => {
    expect(
      resolveAuthSessionState(
        {
          session: { id: 'session-1' },
          user: { id: 'user-1' },
        },
        new Error('Background refresh failed'),
        false
      )
    ).toEqual({
      status: 'authenticated',
      identity: {
        sessionId: 'session-1',
        userId: 'user-1',
      },
      error: null,
    });
  });
});
