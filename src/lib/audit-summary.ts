export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.floor((now - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

function displayValue(value: unknown): string {
  if (value == null || value === "") return "—";
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  if (typeof value === "object") return "updated";
  return String(value);
}

function boundedReason(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 160) : "";
}

const ACTIVITY_SENSITIVE_KEY_RE = /(secret|token|password|credential|authorization|cookie|api[_-]?key|client[_-]?secret|email|phone|address|street|vin|file[_-]?key|source[_-]?document|raw[_-]?text|parsed[_-]?data|account|routing|ssn|tax[_-]?id|license|passcode|pin|otp)/i;
const ACTIVITY_SAFE_STRING_KEY_RE = /^(status|invoiceStatus|state|role|type|mode|source|loadNumber|driverAssigned|[A-Za-z]+Date|[A-Za-z]+At)$/;

interface AuditSummaryOptions {
  /** Org-wide Jobs activity is broader than an entity history. Omit sensitive
   * field names/values and never surface free-text reasons on that screen. */
  redactSensitive?: boolean;
}

function activityDisplayValue(key: string, value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string" && ACTIVITY_SAFE_STRING_KEY_RE.test(key)) {
    return value.slice(0, 80);
  }
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  return "updated";
}

/** Defensive one-line before→after summary, including a bounded human reason. */
export function summarizeAuditChanges(
  raw: string | null,
  options: AuditSummaryOptions = {}
): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const before = parsed.before && typeof parsed.before === "object"
      ? parsed.before as Record<string, unknown>
      : null;
    const after = parsed.after && typeof parsed.after === "object"
      ? parsed.after as Record<string, unknown>
      : null;
    let summary: string | null = null;
    if (after) {
      const keys = Object.keys(after).filter((key) =>
        (!options.redactSensitive || !ACTIVITY_SENSITIVE_KEY_RE.test(key)) &&
        (!before || JSON.stringify(before[key]) !== JSON.stringify(after[key])));
      const shown = keys.slice(0, 3).map((key) => {
        if (options.redactSensitive) {
          return `${key}: ${activityDisplayValue(key, before?.[key])} → ${activityDisplayValue(key, after[key])}`;
        }
        return `${key}: ${displayValue(before?.[key])} → ${displayValue(after[key])}`;
      });
      summary = shown.length
        ? shown.join(", ") + (keys.length > 3 ? ` +${keys.length - 3} more` : "")
        : null;
    }
    if (!summary) {
      const keys = Object.keys(parsed).filter((key) =>
        !["before", "after", "reason"].includes(key) &&
        (!options.redactSensitive || !ACTIVITY_SENSITIVE_KEY_RE.test(key))
      );
      summary = keys.length
        ? keys.slice(0, 3).join(", ") + (keys.length > 3 ? ` +${keys.length - 3} more` : "")
        : null;
    }
    const reason = boundedReason(parsed.reason);
    if (!reason) return summary;
    if (options.redactSensitive) {
      return `${summary ? `${summary} · ` : ""}Reason recorded`;
    }
    return `${summary ? `${summary} · ` : ""}Reason: ${reason}`;
  } catch {
    return null;
  }
}
