/**
 * The drawer's DECISION module: which inspection actions render, and why one
 * is disabled. Lives here, tested, never in the .tsx (vitest runs
 * `environment: "node"`, so a component is untestable). It is a MIRROR of
 * write.ts's preconditions — the route wins if they ever disagree (the
 * dq-status.ts doctrine); a disabled button is never the enforcement (C-2).
 *
 * ZERO-SERVER-IMPORT: reaches only ./vocabulary and ./permissions.
 */
import { canManageRoadside, canReopenOrArchiveRoadside } from "./permissions";
import { nextStatus, violationsMutable, type RoadsideStatus } from "./vocabulary";

export interface ActionInputs {
  status: RoadsideStatus;
  role: string | null | undefined;
  archived: boolean;
  violationCount: number;
  uncorrectedCount: number;
}

export type RoadsideActionKey = "editHeader" | "mutateViolations" | "certify" | "close" | "reopen" | "archive" | "restore" | "uploadReport";

export interface RoadsideAction {
  key: RoadsideActionKey;
  enabled: boolean;
  /** Human reason when disabled — rendered as the button's tooltip, never invented in the .tsx. */
  reason: string | null;
}

export function availableInspectionActions(i: ActionInputs): RoadsideAction[] {
  const manage = canManageRoadside(i.role);
  const admin = canReopenOrArchiveRoadside(i.role);
  const open = i.status === "Open";
  const off = (key: RoadsideActionKey, reason: string): RoadsideAction => ({ key, enabled: false, reason });
  const on = (key: RoadsideActionKey): RoadsideAction => ({ key, enabled: true, reason: null });
  if (i.archived) {
    return [
      off("editHeader", "Archived"),
      off("mutateViolations", "Archived"),
      off("certify", "Archived"),
      off("close", "Archived"),
      off("reopen", "Archived"),
      off("archive", "Already archived"),
      admin ? on("restore") : off("restore", "Admins only"),
      off("uploadReport", "Archived"),
    ];
  }
  return [
    !manage ? off("editHeader", "Dispatcher or admin only")
      : open ? on("editHeader")
      : off("editHeader", "Reopen to edit the header"),
    !manage ? off("mutateViolations", "Dispatcher or admin only")
      : violationsMutable(i.status) ? on("mutateViolations")
      : off("mutateViolations", "Violations are frozen once the correction is certified"),
    !manage ? off("certify", "Dispatcher or admin only")
      : nextStatus(i.status, "certify") === null ? off("certify", `Cannot certify from ${i.status}`)
      : i.violationCount === 0 ? off("certify", "Nothing to certify — a clean report is closed, not certified")
      : i.uncorrectedCount > 0 ? off("certify", `${i.uncorrectedCount} violation(s) not yet corrected`)
      : on("certify"),
    !manage ? off("close", "Dispatcher or admin only")
      : nextStatus(i.status, "close") === null ? off("close", `Cannot close from ${i.status}`)
      : open && i.violationCount > 0 ? off("close", "Certify the correction first")
      : on("close"),
    !admin ? off("reopen", "Admins only")
      : nextStatus(i.status, "reopen") === null ? off("reopen", "Already open")
      : on("reopen"),
    admin ? on("archive") : off("archive", "Admins only"),
    !manage ? off("uploadReport", "Dispatcher or admin only")
      : open ? on("uploadReport")
      : off("uploadReport", "Reopen to replace the report scan"),
  ];
}

/** Convenience lookup so a component never re-derives a decision (C-17). */
export function actionFor(actions: readonly RoadsideAction[], key: RoadsideActionKey): RoadsideAction {
  return actions.find((a) => a.key === key) ?? { key, enabled: false, reason: "Unavailable" };
}
