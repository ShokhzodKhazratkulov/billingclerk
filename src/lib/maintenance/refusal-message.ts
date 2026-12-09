/**
 * The human text for a work-order refusal (write.ts codes) — one place a
 * code becomes a sentence (C-17). Reads the structured detail requestJson
 * preserves (C-27). ZERO-SERVER-IMPORT.
 */
interface RefusalLike { message: string; status?: number; code?: string | null; detail?: Record<string, unknown> }

export function workOrderRefusalMessage(error: unknown): string {
  const e = error as RefusalLike | null;
  const message = e?.message ?? "Request failed";
  switch (message) {
    case "not-found": return "That work order no longer exists.";
    case "line-not-found": return "That line no longer exists.";
    case "truck-not-found":
    case "trailer-not-found": return "That unit no longer exists or is retired.";
    case "defect-not-found": return "That defect no longer exists.";
    case "defect-wrong-unit": return "That defect was filed against a different unit.";
    case "defect-not-open": return "That defect is already repaired.";
    case "defect-on-other-order": return `That defect is already on work order ${String(e?.detail?.number ?? "")}.`.replace("  ", " ");
    case "frozen": return `This work order is ${String(e?.detail?.status ?? "closed").toLowerCase()} — reopen it to edit.`;
    case "illegal-transition": return `That action is not available from ${String(e?.detail?.status ?? "this status")}.`;
    case "total-overflow": return "That line would push the order past the maximum total.";
    case "line-limit-reached": return "This work order already carries the maximum number of lines.";
    case "subject-gone": return "Something this change depends on was deleted. Refresh and try again.";
    default:
      return e?.code === "FLEET_ASSETS_DISABLED"
        ? "Fleet asset changes are disabled for this organization (Settings → Trip Operations)."
        : message;
  }
}
