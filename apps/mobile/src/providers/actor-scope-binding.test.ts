import { describe, expect, it } from 'vitest';
import { actorScopeForProfile } from './actor-scope-binding';

describe('which actor the durable stores belong to', () => {
  it('is the signed-in user and their active organization', () => {
    expect(
      actorScopeForProfile({ id: 'driver-1', organizationId: 'org-1' })
    ).toEqual({ userId: 'driver-1', orgId: 'org-1' });
  });

  it('is NOBODY for the signed-out fallback profile', () => {
    // `fallbackProfile()` renders before the bootstrap lands and after a
    // sign-out. Binding it would give every signed-out render one shared
    // "signed-out" document, which is a device-global store wearing a scope.
    expect(
      actorScopeForProfile({ id: 'signed-out', organizationId: '' })
    ).toBeNull();
  });

  it('is NOBODY while the organization is still unknown', () => {
    expect(
      actorScopeForProfile({ id: 'driver-1', organizationId: '' })
    ).toBeNull();
  });

  it('gives demo a STABLE actor across relaunch', () => {
    // `demoProfile(role)` returns compile-time constants, so a demo device's
    // key is identical on every launch and the C-48 mount purge still finds the
    // document it exists to clear.
    expect(
      actorScopeForProfile({
        id: 'demo-driver',
        organizationId: 'demo-signal-lane',
      })
    ).toEqual({ userId: 'demo-driver', orgId: 'demo-signal-lane' });
  });
});
