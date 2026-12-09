import { describe, expect, it } from 'vitest';
import { resolveOrganizationWorkspaceBoundary } from './app-context-contract';

describe('organization workspace boundary', () => {
  it('waits for tenant identity before allowing authenticated queries', () => {
    expect(
      resolveOrganizationWorkspaceBoundary({
        demoEnabled: false,
        hasAuthenticatedSession: true,
        activeOrganizationId: null,
        queryPending: true,
        queryHasData: false,
        queryError: null,
      })
    ).toEqual({ ready: false, error: null });
  });

  it('fails visibly when the account has no active membership', () => {
    const boundary = resolveOrganizationWorkspaceBoundary({
      demoEnabled: false,
      hasAuthenticatedSession: true,
      activeOrganizationId: null,
      queryPending: false,
      queryHasData: true,
      queryError: null,
    });

    expect(boundary.ready).toBe(true);
    expect(boundary.error?.message).toContain('active Haulspan workspace');
  });

  it('allows an offline server error only when a stored active org exists', () => {
    const transport = new Error('offline');
    expect(
      resolveOrganizationWorkspaceBoundary({
        demoEnabled: false,
        hasAuthenticatedSession: true,
        activeOrganizationId: null,
        queryPending: false,
        queryHasData: false,
        queryError: transport,
      })
    ).toEqual({ ready: true, error: transport });
    expect(
      resolveOrganizationWorkspaceBoundary({
        demoEnabled: false,
        hasAuthenticatedSession: true,
        activeOrganizationId: 'org-cached',
        queryPending: false,
        queryHasData: false,
        queryError: transport,
      })
    ).toEqual({ ready: true, error: null });
  });

  it('does not gate demo or signed-out sessions', () => {
    const input = {
      activeOrganizationId: null,
      queryPending: true,
      queryHasData: false,
      queryError: null,
    };
    expect(
      resolveOrganizationWorkspaceBoundary({
        ...input,
        demoEnabled: true,
        hasAuthenticatedSession: true,
      }).ready
    ).toBe(true);
    expect(
      resolveOrganizationWorkspaceBoundary({
        ...input,
        demoEnabled: false,
        hasAuthenticatedSession: false,
      }).ready
    ).toBe(true);
  });
});
