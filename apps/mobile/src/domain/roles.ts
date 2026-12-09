import type { AppRole } from './types';

/** The driver availability enum, as it comes off the wire/store. */
export type AvailabilityStatus = 'Available' | 'OnLoad' | 'OffDuty';

export const ROLE_LABELS: Record<AppRole, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  dispatcher: 'Dispatcher',
  accountant: 'Accountant',
  driver: 'Driver',
  readonly: 'Read-only',
};

export const ROLE_TAB_LABELS: Record<
  AppRole,
  { operations: string; money: string; team: string; loads: string }
> = {
  // `loads` is unused for owner and admin — `nativeTabsForRole` hides the tab
  // for both — but the record stays total so every role has a defined word
  // rather than a lookup that silently falls through to `undefined`.
  owner: { operations: 'Dispatch', money: 'Money', team: 'Team', loads: 'Loads' },
  admin: { operations: 'Operations', money: 'Money', team: 'Team', loads: 'Loads' },
  dispatcher: {
    operations: 'Dispatch',
    money: 'Rates',
    team: 'Drivers',
    loads: 'Loads',
  },
  accountant: {
    operations: 'Loads',
    money: 'Billing',
    team: 'Approvals',
    loads: 'Loads',
  },
  // The tab still opens `OperationsScreen` (Phase 3 is the run-shaped answer);
  // this makes the WORD honest about the question a driver is asking — "what
  // do I still have to do" — while the screen behind it is unchanged.
  driver: { operations: 'My loads', money: 'Pay', team: 'Inbox', loads: 'Work' },
  readonly: {
    operations: 'Loads',
    money: 'Reports',
    team: 'Activity',
    loads: 'Loads',
  },
};

/**
 * A raw enum value is not copy — `team-screen.tsx` used to render
 * `driver.availabilityStatus` verbatim ("OnLoad", "OffDuty") into the meta
 * line while `more-screen.tsx` humanised the same values inline with its own
 * wording. Both call sites now share this helper (M-43) so the two screens
 * never drift again.
 */
export function readableAvailabilityStatus(status: AvailabilityStatus): string {
  switch (status) {
    case 'OnLoad':
      return 'On load';
    case 'OffDuty':
      return 'Off duty';
    case 'Available':
      return 'Available';
  }
}

