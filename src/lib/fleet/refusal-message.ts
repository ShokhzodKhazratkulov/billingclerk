/**
 * The human text for a /fleet refusal (fleet/write.ts codes) — the ONE place
 * a code becomes a sentence, so the edit dialog and the detail page never
 * each invent their own (C-17). Reads the structured `detail` requestJson
 * preserves (C-27: `.message` alone is only `body.error`).
 *
 * ZERO-SERVER-IMPORT: imports nothing.
 */
interface RefusalLike { message: string; status?: number; code?: string | null; detail?: Record<string, unknown> }

function names(detail: Record<string, unknown> | undefined): string {
  const drivers = detail?.drivers;
  if (!Array.isArray(drivers)) return "";
  const list = drivers
    .map((d) => (d && typeof d === "object" && "name" in d ? String((d as { name: unknown }).name) : null))
    .filter((n): n is string => Boolean(n));
  return list.length ? ` (${list.join(", ")})` : "";
}

export function fleetRefusalMessage(error: unknown): string {
  const e = error as RefusalLike | null;
  const message = e?.message ?? "Request failed";
  switch (message) {
    case "not-found":
      return "That unit no longer exists.";
    case "archived":
      return "This unit is retired. Restore it before editing.";
    case "not-archived":
      return "This unit is not retired.";
    case "unit-number-conflict":
      return "An active unit already uses that unit number or VIN.";
    case "drivers-assigned":
      return `Unassign the drivers still on this unit first${names(e?.detail)}.`;
    case "active-trips": {
      const n = Number(e?.detail?.trips ?? 0);
      return `${n} trip${n === 1 ? " is" : "s are"} still running on this unit. Complete or cancel ${n === 1 ? "it" : "them"} first.`;
    }
    case "active-loads": {
      const n = Number(e?.detail?.loads ?? 0);
      return `${n} load${n === 1 ? " is" : "s are"} still assigned to this unit. Deliver or reassign ${n === 1 ? "it" : "them"} first.`;
    }
    case "subject-gone":
      return "Something this change depends on was deleted. Refresh and try again.";
    default:
      return e?.code === "FLEET_ASSETS_DISABLED"
        ? "Fleet asset changes are disabled for this organization (Settings → Trip Operations)."
        : message;
  }
}
