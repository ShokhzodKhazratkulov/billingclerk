/** Exact, user-facing reasons a draft load cannot be physically deleted. */
export interface DeleteLoadBlockers {
  invoice: boolean;
  settlement: boolean;
  inspections: number;
  checkins: number;
  documents: number;
  dunningEvents: number;
  /** SAF-4a: claims on the load, ANY status — Claim_orgId_loadId_fkey is a
   *  status-blind RESTRICT, so a voided claim blocks a hard delete exactly as a
   *  live one does (spec R1-F2; vehicle-writer.ts:60-61). */
  claims: number;
  /** SAF-6: accident records on the load, ANY archive state — the composite
   *  Restrict FK is archive-blind and the register remains retention history. */
  accidents: number;
}

export function deleteLoadBlockedMessage(blockers: DeleteLoadBlockers): string {
  const parts: string[] = [];
  if (blockers.invoice) parts.push("invoice or payment history");
  if (blockers.settlement) parts.push("settlement history");
  if (blockers.inspections > 0) {
    parts.push(`${blockers.inspections} inspection${blockers.inspections === 1 ? "" : "s"}`);
  }
  if (blockers.checkins > 0) {
    parts.push(`${blockers.checkins} check-in${blockers.checkins === 1 ? "" : "s"}`);
  }
  if (blockers.documents > 0) {
    parts.push(`${blockers.documents} evidence document${blockers.documents === 1 ? "" : "s"}`);
  }
  if (blockers.dunningEvents > 0) {
    parts.push(`${blockers.dunningEvents} collection event${blockers.dunningEvents === 1 ? "" : "s"}`);
  }
  if (blockers.claims > 0) {
    parts.push(`${blockers.claims} claim${blockers.claims === 1 ? "" : "s"}`);
  }
  if (blockers.accidents > 0) {
    parts.push(`${blockers.accidents} accident record${blockers.accidents === 1 ? "" : "s"}`);
  }
  return `This load cannot be deleted because it has ${parts.join(", ")}. Remove test records first; financial or operational history must be preserved.`;
}
