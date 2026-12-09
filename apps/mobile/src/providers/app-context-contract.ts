import type { MobileDirectWorkLoad, MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import { MOBILE_PRODUCT_IDENTITY } from '@/brand/identity';
import type { WorkflowCommandOptions } from '@/lib/workflow';
import type { MobileOrganization } from '@/lib/mobile-organizations';
import type {
  AppRole,
  DriverWorkflowCommand,
  MobileDriver,
  MobileLoad,
  MobileProfile,
} from '@/domain/types';

export interface AppContextValue {
  profile: MobileProfile;
  loads: MobileLoad[];
  directWorkLoads: MobileDirectWorkLoad[];
  trips: MobileTripWorkTrip[];
  drivers: MobileDriver[];
  driversLoading: boolean;
  driversUnavailable: boolean;
  organizations: MobileOrganization[];
  organizationsLoading: boolean;
  organizationsUnavailable: boolean;
  authenticationKey: string | null;
  isDemo: boolean;
  isReady: boolean;
  usingOfflineData: boolean;
  needsAuth: boolean;
  error: Error | null;
  setDemoRole: (role: AppRole) => void;
  refresh: () => Promise<void>;
  switchOrganization: (orgId: string) => Promise<void>;
  getLoad: (id: string) => MobileLoad | null;
  getTrip: (id: string) => MobileTripWorkTrip | null;
  executeWorkflow: (
    loadId: string,
    command: DriverWorkflowCommand,
    options?: WorkflowCommandOptions
  ) => Promise<void>;
  recordDemoSignature: (
    loadId: string,
    vehicleId: string | null,
    phase: 'Pickup' | 'Delivery'
  ) => void;
  assignDriver: (loadId: string, driverId: string | null) => Promise<void>;
  setLoadDelay: (loadId: string, reason: string | null) => Promise<void>;
  reportVehicleMissing: (
    loadId: string,
    vehicleId: string,
    summary: string
  ) => Promise<void>;
  recordPhoneCheckin: (loadId: string, note: string | null) => Promise<void>;
  setDriverStatus: (driverId: string, status: 'Active' | 'Inactive') => Promise<void>;
  operationsPending: boolean;
  workflowPending: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

export function fallbackProfile(): MobileProfile {
  return {
    id: 'signed-out',
    name: MOBILE_PRODUCT_IDENTITY.name,
    email: '',
    organizationId: '',
    organizationName: MOBILE_PRODUCT_IDENTITY.name,
    role: 'readonly',
    driverId: null,
    driverAvailability: null,
    capabilities: [],
  };
}

export function asError(value: unknown): Error | null {
  return value instanceof Error ? value : null;
}

export interface OrganizationWorkspaceBoundaryInput {
  demoEnabled: boolean;
  hasAuthenticatedSession: boolean;
  activeOrganizationId: string | null;
  queryPending: boolean;
  queryHasData: boolean;
  queryError: Error | null;
}

/**
 * The organization lookup is part of authentication, not supplementary UI.
 * Until it proves an active membership, tenant-scoped queries must stay closed.
 */
export function resolveOrganizationWorkspaceBoundary(
  input: OrganizationWorkspaceBoundaryInput
): { ready: boolean; error: Error | null } {
  if (input.demoEnabled || !input.hasAuthenticatedSession) {
    return { ready: true, error: null };
  }
  if (input.activeOrganizationId) return { ready: true, error: null };
  if (input.queryPending) return { ready: false, error: null };
  if (input.queryError) return { ready: true, error: input.queryError };
  if (input.queryHasData) {
    return {
      ready: true,
      error: new Error(
        'This account does not have an active Haulspan workspace.'
      ),
    };
  }
  return { ready: false, error: null };
}
