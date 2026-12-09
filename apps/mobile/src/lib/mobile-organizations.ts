import { getSetCookie, storageAdapter } from '@better-auth/expo/client';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';
import { apiRequestWithDeadline } from './api';
import { WorkspaceStateUnconfirmedError } from './workspace-state';
import { beginWorkspaceIntent, captureWorkspaceContinuation, type WorkspaceContinuation, type WorkspaceIntent } from './workspace-session';
import { persistWorkspaceCookiePair } from './workspace-cookie-transaction';
export { isWorkspaceStateUnconfirmed, WorkspaceStateUnconfirmedError } from './workspace-state';

const organizationIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/);

export const mobileOrganizationsResponseSchema = z
  .object({
    activeOrgId: organizationIdSchema.nullable(),
    organizations: z.array(
      z
        .object({
          id: organizationIdSchema,
          name: z.string().min(1),
          role: z.string().min(1),
        })
        .strict()
    ),
  })
  .strict();

const mobileOrganizationSelectionResponseSchema = z
  .object({
    ok: z.literal(true),
    activeOrgId: organizationIdSchema,
  })
  .strict();

export type MobileOrganization = z.infer<
  typeof mobileOrganizationsResponseSchema
>['organizations'][number];

const ACTIVE_ORGANIZATION_COOKIE = 'bc_active_org';
const AUTH_COOKIE_STORAGE_KEY = 'billingclerk_cookie';
const WORKSPACE_SELECTION_STORAGE_KEY = 'billingclerk_active_workspace_v1';
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const cookieStorage = storageAdapter(SecureStore);

export function activeOrganizationFromCookie(
  cookieHeader: string
): string | null {
  for (const part of cookieHeader.split(';')) {
    const [rawName, ...rawValue] = part.trim().split('=');
    if (rawName !== ACTIVE_ORGANIZATION_COOKIE) continue;
    const value = rawValue.join('=');
    return organizationIdSchema.safeParse(value).success ? value : null;
  }
  return null;
}

export function mobileWorkspaceCacheScope(
  selectedOrganizationId: string | null
): string {
  return selectedOrganizationId ?? 'server-default';
}

function cookieHeaderFromStoredJar(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return '';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return '';
  }
  return Object.entries(parsed as Record<string, unknown>)
    .flatMap(([name, entry]) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return [];
      }
      const value = (entry as { value?: unknown }).value;
      return typeof value === 'string' ? [`${name}=${value}`] : [];
    })
    .join('; ');
}

export function storedActiveMobileOrganization(
  userId: string | null
): string | null {
  if (!userId) return null;
  const rawSelection = cookieStorage.getItem(WORKSPACE_SELECTION_STORAGE_KEY);
  if (!rawSelection) return null;
  try {
    const parsed = JSON.parse(rawSelection) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('userId' in parsed) ||
      parsed.userId !== userId ||
      !('organizationId' in parsed) ||
      typeof parsed.organizationId !== 'string'
    ) {
      return null;
    }
    return organizationIdSchema.safeParse(parsed.organizationId).success
      ? parsed.organizationId
      : null;
  } catch {
    return null;
  }
}

function storedCookieOrganization(): string | null {
  return activeOrganizationFromCookie(
    cookieHeaderFromStoredJar(
      cookieStorage.getItem(AUTH_COOKIE_STORAGE_KEY) ?? '{}'
    )
  );
}

async function persistActiveOrganizationCookie(
  userId: string, orgId: string, continuation: WorkspaceContinuation
): Promise<void> {
  continuation.assertCurrent();
  let previous: string | null;
  try { previous = cookieStorage.getItem(AUTH_COOKIE_STORAGE_KEY); }
  catch { throw new WorkspaceStateUnconfirmedError(); }
  const next = getSetCookie(
    `${ACTIVE_ORGANIZATION_COOKIE}=${orgId}; Max-Age=${ONE_YEAR_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Lax`,
    previous ?? '{}'
  );
  await persistWorkspaceCookiePair(continuation, next, JSON.stringify({ userId, organizationId: orgId }));
}

export async function listMobileOrganizations(
  userId: string, continuation: WorkspaceContinuation = captureWorkspaceContinuation(userId)
) {
  continuation.assertCurrent();
  const listed = await apiRequestWithDeadline(
    '/api/organizations',
    mobileOrganizationsResponseSchema,
    { cache: 'no-store' }
  );
  continuation.assertCurrent();
  if (
    listed.activeOrgId &&
    (storedActiveMobileOrganization(userId) !== listed.activeOrgId ||
      storedCookieOrganization() !== listed.activeOrgId)
  ) {
    // The raw API boundary intentionally owns its Cookie header, so it does not
    // run Better Auth's Set-Cookie plugin. Persist the server-confirmed fallback
    // here; otherwise a first install could never reopen its snapshot offline.
    await persistActiveOrganizationCookie(userId, listed.activeOrgId, continuation);
  }
  return listed;
}

/**
 * Select one membership and persist the server-validated result in the native
 * credential jar. The server still revalidates this cookie on every request;
 * the local value chooses a tenant but never grants one.
 */
export async function selectMobileOrganization(
  userId: string,
  orgId: string,
  provided?: WorkspaceIntent
): Promise<string> {
  const continuation = provided ?? beginWorkspaceIntent(userId);
  try {
    continuation.assertCurrent();
    const parsedOrgId = organizationIdSchema.parse(orgId);
    const selected = await apiRequestWithDeadline(
      '/api/organizations',
      mobileOrganizationSelectionResponseSchema,
      {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId: parsedOrgId }),
      }
    );
    continuation.assertCurrent();
    if (selected.activeOrgId !== parsedOrgId) {
      throw new Error('The server selected a different workspace. Try again.');
    }

    await persistActiveOrganizationCookie(userId, parsedOrgId, continuation);
    return selected.activeOrgId;
  } finally { if (!provided) continuation.release(); }
}

export async function clearStoredMobileOrganization(): Promise<void> {
  await cookieStorage.setItem(WORKSPACE_SELECTION_STORAGE_KEY, '{}');
}
