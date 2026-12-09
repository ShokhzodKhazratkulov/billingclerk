/**
 * Client mirrors of the mutation grants on the Drivers surface.
 *
 * These helpers only keep the UI honest. The API routes remain authoritative,
 * and an absent, loading, misspelled, or future role is denied by default.
 * `owner` is named explicitly because requireRole grants it an in-org bypass.
 */
export function canWriteDrivers(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher";
}

/** DELETE /api/drivers is narrower than create/update. */
export function canDeleteDrivers(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** GET the four compliance read routes (C2/L2-F2) — admin, dispatcher,
 *  accountant, readonly (owner bypasses). Deliberately EXCLUDES `driver`: a
 *  driver-role web session must not list or download every co-worker's MVR /
 *  PSP / Clearinghouse query — no driver-facing compliance screen exists in
 *  this tree, so a driver role gets nothing here (mobile "my documents" is
 *  deferred). Mirrors requireRole(["admin","dispatcher","accountant","readonly"])
 *  on every compliance GET route. */
export function canViewComplianceDocuments(role: string | null | undefined): boolean {
  return (
    role === "owner" ||
    role === "admin" ||
    role === "dispatcher" ||
    role === "accountant" ||
    role === "readonly"
  );
}

/** POST /api/compliance/documents (JSON or upload) — write a compliance
 *  version. Same posture as canWriteDrivers, mirroring the retired
 *  drivers/documents route's grant. */
export function canManageComplianceDocuments(
  role: string | null | undefined
): boolean {
  return canWriteDrivers(role);
}

/** PATCH /api/compliance/documents/[id] (archive or restore) — narrower than
 *  write: archiving frees the category slot and removes the row from every
 *  compliance read, the closest thing to a delete this design has (§5.6);
 *  restoreSlot (G1) is its admin-only inverse. Same posture as
 *  canDeleteDrivers. */
export function canArchiveComplianceSlot(role: string | null | undefined): boolean {
  return canDeleteDrivers(role);
}

/** POST/DELETE /api/drivers/invite. */
export function canManageDriverTelegram(
  role: string | null | undefined
): boolean {
  return canWriteDrivers(role);
}
