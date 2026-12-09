/**
 * PLATFORM-level (cross-tenant) admin gate — distinct from the per-org
 * `requireRole(["admin"])` in require-role.ts, which only proves the caller is
 * admin/owner OF THEIR OWN org. Some surfaces (the GLOBAL, non-RLS AppConfig
 * table: platform configuration, etc.) are shared across every tenant, so a per-org admin
 * is NOT enough — writing them requires a platform administrator.
 *
 * The allowlist lives in the PLATFORM_ADMIN_EMAILS env var (comma-separated).
 * FAIL-CLOSED: an unset or empty allowlist denies EVERYONE — it never opens the
 * gate. Set it in the environment to enable platform-global writes.
 *
 * Not this file's env is intentionally read INSIDE the function on every call
 * (not captured in a module-level const) so tests — and runtime env rotation —
 * see the current value.
 */
export function isPlatformAdmin(email: string | null | undefined): boolean {
  if (!email) return false;

  const raw = process.env.PLATFORM_ADMIN_EMAILS;
  if (!raw) return false;

  const allowlist = new Set(
    raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.length > 0)
  );
  if (allowlist.size === 0) return false; // fail-closed: empty allowlist denies all

  return allowlist.has(email.trim().toLowerCase());
}
