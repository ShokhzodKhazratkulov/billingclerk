import { bindActorScope, currentActorScope } from './actor-scope';
import {
  isWorkspaceStateUnconfirmed, listMobileOrganizations, selectMobileOrganization,
  WorkspaceStateUnconfirmedError,
} from './mobile-organizations';
import {
  resumeMobileDeviceRegistration, revokeMobileInstallation, suspendMobileDeviceRegistration,
} from './mobile-device-client';
import { beginWorkspaceIntent, type WorkspaceIntent } from './workspace-session';
import { registerCurrentNotificationState } from './notification-registration';

/** Retire the old tenant's installation before changing the native auth cookie. */
export async function selectMobileOrganizationWithDeviceFence(
  userId: string, orgId: string, provided?: WorkspaceIntent
) {
  const continuation = provided ?? beginWorkspaceIntent(userId);
  try {
    continuation.assertCurrent();
    const departing = currentActorScope();
    if (departing && departing.userId !== userId) throw new Error('Your account changed. Refresh workspaces before continuing.');
    await suspendMobileDeviceRegistration();
    continuation.assertCurrent();
    let confirmed = true;
    let resumed = false;
    try {
      if (departing) await revokeMobileInstallation();
      continuation.assertCurrent();
      // Until the new cookie and actor agree, neither workspace may register.
      bindActorScope(null);
      const selected = await selectMobileOrganization(userId, orgId, continuation);
      continuation.assertCurrent();
      bindActorScope({ userId, orgId: selected });
      return selected;
    } catch (error) {
      // A replaced session owns its actor and registration state. Never restore
      // the departing account over a newer sign-in, including error completion.
      if (!continuation.isCurrent()) throw error;
      confirmed = !isWorkspaceStateUnconfirmed(error);
      bindActorScope(confirmed ? departing : null);
      if (confirmed) {
        resumeMobileDeviceRegistration();
        resumed = true;
        // A failed switch leaves the same profile mounted, so its registrar
        // effect will not rerun. Recheck permission/token; never reuse a token.
        if (departing) await registerCurrentNotificationState(undefined, departing, continuation.isCurrent);
      }
      throw error;
    } finally {
      if (!resumed && confirmed && continuation.isCurrent()) resumeMobileDeviceRegistration();
    }
  } finally { if (!provided) continuation.release(); }
}

/** A fresh authority request and verified persistence can recover an uncertain
 * workspace. Failure keeps both actor binding and registration suspended. */
export async function recoverMobileOrganizationWithDeviceFence(
  userId: string, provided?: WorkspaceIntent
) {
  const continuation = provided ?? beginWorkspaceIntent(userId);
  try {
    continuation.assertCurrent();
    await suspendMobileDeviceRegistration();
    continuation.assertCurrent();
    bindActorScope(null);
    try {
      const listed = await listMobileOrganizations(userId, continuation);
      continuation.assertCurrent();
      if (!listed.activeOrgId || !listed.organizations.some((org) => org.id === listed.activeOrgId)) {
        throw new WorkspaceStateUnconfirmedError();
      }
      bindActorScope({ userId, orgId: listed.activeOrgId });
      resumeMobileDeviceRegistration();
      return listed;
    } catch (error) {
      if (!continuation.isCurrent()) throw error;
      bindActorScope(null);
      throw new WorkspaceStateUnconfirmedError();
    }
  } finally { if (!provided) continuation.release(); }
}
