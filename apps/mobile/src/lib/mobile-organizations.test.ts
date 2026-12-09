import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindWorkspaceSession } from './workspace-session';

const state = vi.hoisted(() => ({
  api: vi.fn(),
  cookieJar: '{}',
  workspaceSelection: null as string | null,
  failWrites: false,
}));

vi.mock('./api', () => ({
  apiRequestWithDeadline: (...args: unknown[]) => state.api(...args),
}));

vi.mock('@better-auth/expo/client', () => ({
  storageAdapter: (storage: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  }) => storage,
  getSetCookie: (header: string, rawJar: string) => {
    const jar = JSON.parse(rawJar) as Record<string, { value: string }>;
    const pair = header.split(';', 1)[0] ?? '';
    const separator = pair.indexOf('=');
    jar[pair.slice(0, separator)] = { value: pair.slice(separator + 1) };
    return JSON.stringify(jar);
  },
}));

vi.mock('expo-secure-store', () => ({
  getItem: (key: string) =>
    key === 'billingclerk_cookie'
      ? state.cookieJar
      : key === 'billingclerk_active_workspace_v1' ? state.workspaceSelection : null,
  setItem: (key: string, value: string) => {
    if (state.failWrites) return;
    if (key === 'billingclerk_cookie') state.cookieJar = value;
    else state.workspaceSelection = value;
  },
  deleteItemAsync: async (key: string) => {
    if (key === 'billingclerk_active_workspace_v1') state.workspaceSelection = null;
  },
}));

// Vitest hoists the mocks above this static import.
// eslint-disable-next-line import/first
import {
  activeOrganizationFromCookie,
  listMobileOrganizations,
  mobileWorkspaceCacheScope,
  selectMobileOrganization,
  storedActiveMobileOrganization,
} from './mobile-organizations';

beforeEach(() => {
  vi.clearAllMocks();
  state.cookieJar = JSON.stringify({
    'better-auth.session_token': { value: 'session-1', expires: null },
  });
  state.workspaceSelection = null;
  state.failWrites = false;
  bindWorkspaceSession('user-1', 'session-1');
});

describe('mobile organization selection', () => {
  it('parses only a valid exact active-organization cookie', () => {
    expect(
      activeOrganizationFromCookie(
        'better-auth.session_token=session-1; bc_active_org=org_trip_pilot'
      )
    ).toBe('org_trip_pilot');
    expect(activeOrganizationFromCookie('bc_active_org=../other')).toBeNull();
    expect(activeOrganizationFromCookie('not_bc_active_org=org_1')).toBeNull();
    expect(mobileWorkspaceCacheScope(null)).toBe('server-default');
    expect(mobileWorkspaceCacheScope('org_1')).toBe('org_1');
    expect(storedActiveMobileOrganization('user-1')).toBeNull();
  });

  it('reads the current workspace from the reviewed auth cookie jar', () => {
    state.cookieJar = JSON.stringify({
      bc_active_org: { value: 'org_trip_pilot', expires: null },
    });
    state.workspaceSelection = JSON.stringify({
      userId: 'user-1',
      organizationId: 'org_trip_pilot',
    });
    expect(storedActiveMobileOrganization('user-1')).toBe('org_trip_pilot');
    expect(storedActiveMobileOrganization('other-user')).toBeNull();
    state.workspaceSelection = '{broken';
    expect(storedActiveMobileOrganization('user-1')).toBeNull();
  });

  it('lists memberships without permitting a cached authority result', async () => {
    state.api.mockResolvedValueOnce({ activeOrgId: 'org_1', organizations: [] });

    await expect(listMobileOrganizations('user-1')).resolves.toEqual({
      activeOrgId: 'org_1',
      organizations: [],
    });
    expect(state.api).toHaveBeenCalledWith(
      '/api/organizations',
      expect.anything(),
      { cache: 'no-store' }
    );
    expect(storedActiveMobileOrganization('user-1')).toBe('org_1');
    expect(storedActiveMobileOrganization('other-user')).toBeNull();
  });

  it('persists only the exact organization the server validated', async () => {
    state.api.mockResolvedValueOnce({ ok: true, activeOrgId: 'org_trip_pilot' });

    await expect(
      selectMobileOrganization('user-1', 'org_trip_pilot')
    ).resolves.toBe(
      'org_trip_pilot'
    );
    const persisted = JSON.parse(state.cookieJar) as Record<
      string,
      { value: string }
    >;
    expect(persisted['better-auth.session_token']?.value).toBe('session-1');
    expect(persisted.bc_active_org?.value).toBe('org_trip_pilot');
    expect(state.api).toHaveBeenCalledWith(
      '/api/organizations',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        body: JSON.stringify({ orgId: 'org_trip_pilot' }),
      })
    );
  });

  it('does not persist a mismatched server selection', async () => {
    state.api.mockResolvedValueOnce({ ok: true, activeOrgId: 'org_other' });
    const before = state.cookieJar;

    await expect(
      selectMobileOrganization('user-1', 'org_trip_pilot')
    ).rejects.toThrow('different workspace');
    expect(state.cookieJar).toBe(before);
  });

  it('fails closed and restores the previous jar when persistence cannot land', async () => {
    state.api.mockResolvedValueOnce({ ok: true, activeOrgId: 'org_trip_pilot' });
    state.failWrites = true;
    const before = state.cookieJar;

    await expect(
      selectMobileOrganization('user-1', 'org_trip_pilot')
    ).rejects.toThrow('could not save the workspace safely');
    expect(state.cookieJar).toBe(before);
  });
});
