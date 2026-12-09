export async function signOutAfterDeviceRevocation({
  clearLocalData,
  revokeDevice,
  signOutSession,
}: {
  clearLocalData: () => void;
  revokeDevice: () => Promise<void>;
  signOutSession: () => Promise<void>;
}): Promise<void> {
  // Do not clear authentication if revocation failed: the user needs the live
  // cookie to retry removing this installation from notification delivery.
  await revokeDevice();
  try {
    await signOutSession();
  } finally {
    // Better Auth clears its own local session before its request settles.
    clearLocalData();
  }
}
