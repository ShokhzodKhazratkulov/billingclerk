import { describe, expect, it } from 'vitest';
import {
  shouldResumeAuthenticationCommands,
  shouldResumeBlockedRow,
  type AuthenticationBlockedRow,
} from './auth-resume';

function blocked(
  overrides: Partial<AuthenticationBlockedRow> = {}
): AuthenticationBlockedRow {
  return {
    status: 'blocked',
    errorCode: 'authentication_required',
    blockedAuthenticationKey: 'session-a:org-1',
    blockedUserId: 'driver-1',
    ...overrides,
  };
}

describe('authentication command resume gate', () => {
  it('resumes once for an authenticated runtime', () => {
    expect(
      shouldResumeAuthenticationCommands(null, 'session-a', null, 'driver-1')
    ).toBe(true);
    expect(
      shouldResumeAuthenticationCommands(
        'session-a',
        'session-a',
        'driver-1',
        'driver-1'
      )
    ).toBe(false);
  });

  it('resumes again only after the authenticated session changes', () => {
    expect(
      shouldResumeAuthenticationCommands(
        'session-a',
        null,
        'driver-1',
        'driver-1'
      )
    ).toBe(false);
    expect(
      shouldResumeAuthenticationCommands(
        'session-a',
        'session-b',
        'driver-1',
        'driver-1'
      )
    ).toBe(true);
  });

  it('does not run without an actor to attribute the sweep to', () => {
    expect(
      shouldResumeAuthenticationCommands(null, 'session-a', null, null)
    ).toBe(false);
  });

  it('re-arms for a NEW driver even if the key repeats', () => {
    // The sweep is the only thing that can refuse the previous driver's rows,
    // and it can only refuse them if it runs.
    expect(
      shouldResumeAuthenticationCommands(
        'session-a',
        'session-a',
        'driver-1',
        'driver-2'
      )
    ).toBe(true);
  });
});

describe('which blocked row a new session may revive', () => {
  it('revives a row parked by a PREVIOUS session of the same driver', () => {
    // The case this exists for: the cookie expired, the driver signed in again,
    // and their queued COD attestation must go.
    expect(shouldResumeBlockedRow(blocked(), 'session-b:org-1', 'driver-1')).toBe(
      true
    );
  });

  it('does not resume commands blocked under a DIFFERENT user', () => {
    // The whole defect. A second driver on the same phone would otherwise carry
    // the first driver's attestation to the server under their own cookie.
    expect(shouldResumeBlockedRow(blocked(), 'session-b:org-1', 'driver-2')).toBe(
      false
    );
  });

  it('does not resume under the key that just took the 401', () => {
    expect(shouldResumeBlockedRow(blocked(), 'session-a:org-1', 'driver-1')).toBe(
      false
    );
  });

  it('leaves a refusal that is not about authentication alone', () => {
    expect(
      shouldResumeBlockedRow(
        blocked({ errorCode: 'photo_cap' }),
        'session-b:org-1',
        'driver-1'
      )
    ).toBe(false);
    expect(
      shouldResumeBlockedRow(
        blocked({ status: 'needs_attention' }),
        'session-b:org-1',
        'driver-1'
      )
    ).toBe(false);
  });

  it('still revives a row written before the owner column existed', () => {
    // Refusing these would strand exactly the queued work this recovery is for.
    expect(
      shouldResumeBlockedRow(
        blocked({ blockedUserId: null }),
        'session-b:org-1',
        'driver-2'
      )
    ).toBe(true);
  });
});
