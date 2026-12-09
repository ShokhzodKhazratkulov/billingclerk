/**
 * Best-effort client IP for AUDIT annotation only — never an authz input.
 *
 * x-forwarded-for is client-influenceable in general (any hop may prepend), so
 * routes must not trust it for decisions. On Vercel the platform rewrites the
 * header, but this helper still normalizes defensively: it takes the FIRST hop
 * (the conventional client position), trims it, and drops anything that does
 * not look like a plausible IP literal (length/charset bound) so a spoofed
 * header can't smuggle arbitrary text into AuditLog.changes-adjacent fields.
 */
const PLAUSIBLE_IP = /^[0-9a-fA-F.:]{3,45}$/;

export function clientIp(request: {
  headers: { get(name: string): string | null };
}): string | undefined {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first && PLAUSIBLE_IP.test(first) ? first : undefined;
}
