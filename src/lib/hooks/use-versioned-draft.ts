"use client";

import * as React from "react";

/**
 * A retained editor must carry the version of the server snapshot it began
 * from. Otherwise a query refetch can pair old local fields with a newer
 * expectedVersion and silently launder a stale write through optimistic
 * locking. `baseVersion > serverVersion` is the short post-success window:
 * keep the acknowledged local value until the invalidated query catches up.
 */
export interface VersionedDraft<T> {
  baseVersion: number;
  value: T;
  dirty: boolean;
}

export function createVersionedDraft<T>(
  serverVersion: number,
  serverValue: T
): VersionedDraft<T> {
  return { baseVersion: serverVersion, value: serverValue, dirty: false };
}

function ownsSnapshot<T>(
  draft: VersionedDraft<T>,
  serverVersion: number
): boolean {
  return draft.dirty || draft.baseVersion > serverVersion;
}

export function versionedDraftValue<T>(
  draft: VersionedDraft<T>,
  serverVersion: number,
  serverValue: T
): T {
  return ownsSnapshot(draft, serverVersion) ? draft.value : serverValue;
}

export function versionedDraftExpectedVersion<T>(
  draft: VersionedDraft<T>,
  serverVersion: number
): number {
  return ownsSnapshot(draft, serverVersion)
    ? draft.baseVersion
    : serverVersion;
}

export function editVersionedDraft<T>(
  draft: VersionedDraft<T>,
  serverVersion: number,
  serverValue: T,
  update: (current: T) => T
): VersionedDraft<T> {
  const owned = ownsSnapshot(draft, serverVersion);
  const current = owned ? draft.value : serverValue;
  return {
    baseVersion: owned ? draft.baseVersion : serverVersion,
    value: update(current),
    dirty: true,
  };
}

export function acceptVersionedDraft<T>(
  acceptedVersion: number,
  acceptedValue: T
): VersionedDraft<T> {
  return {
    baseVersion: acceptedVersion,
    value: acceptedValue,
    dirty: false,
  };
}

export function useVersionedDraft<T>(
  serverVersion: number,
  serverValue: T
) {
  const [draft, setDraft] = React.useState(() =>
    createVersionedDraft(serverVersion, serverValue)
  );
  const value = versionedDraftValue(draft, serverVersion, serverValue);
  const expectedVersion = versionedDraftExpectedVersion(
    draft,
    serverVersion
  );
  const edit = React.useCallback(
    (update: (current: T) => T) => {
      setDraft((current) =>
        editVersionedDraft(current, serverVersion, serverValue, update)
      );
    },
    [serverValue, serverVersion]
  );
  const accept = React.useCallback(
    (acceptedVersion: number, acceptedValue: T) => {
      setDraft(acceptVersionedDraft(acceptedVersion, acceptedValue));
    },
    []
  );
  const reset = React.useCallback(() => {
    setDraft(createVersionedDraft(serverVersion, serverValue));
  }, [serverValue, serverVersion]);

  return {
    value,
    expectedVersion,
    dirty: draft.dirty,
    edit,
    accept,
    reset,
  };
}
