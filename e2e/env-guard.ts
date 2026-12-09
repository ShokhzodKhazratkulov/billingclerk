/**
 * Hard safety gate for the E2E auth-bypass.
 *
 * The seed/sign mechanism (e2e/seed.ts) can mint a fully valid better-auth
 * session for ANY user it inserts. That is exactly what we want in a test, and
 * exactly what must NEVER run against a real/production database. This module is
 * the single choke point every E2E entrypoint (global-setup, fixtures) calls
 * before touching the DB.
 *
 * It fails CLOSED on three independent conditions — ALL must pass:
 *
 *   1. E2E_TEST_MODE must equal "1" (explicit opt-in). Absent/any other value →
 *      abort. This is the deliberate flag the runner sets; nothing else does.
 *   2. NODE_ENV must NOT be "production". Even if the flag leaked into a prod
 *      environment, this second condition blocks the bypass.
 *   3. DATABASE_URL must look like a throwaway test DB. We refuse to run unless
 *      the URL is localhost/127.0.0.1 OR its name/host contains an explicit
 *      "test" marker, so a misconfigured runner can't seed ungated users into a
 *      live tenant DB. Override only with E2E_ALLOW_DANGEROUS_DB=1 (escape hatch
 *      for a remote-but-disposable CI DB you have explicitly vetted).
 *
 * Because the bypass is gated here AND lives only in the test tree (no app code,
 * no shipped route), there is no auth bypass surface in the deployed app at all:
 * even with E2E_TEST_MODE=1 set in prod, the app bundle contains nothing that
 * reads it. This is strictly safer than a guarded /api/test/login route.
 */
export function assertE2EAllowed(): void {
  const mode = process.env.E2E_TEST_MODE;
  if (mode !== "1") {
    throw new Error(
      "[e2e] Refusing to run: E2E_TEST_MODE must be exactly '1'. " +
        "This guards the test-only auth bypass. Set it ONLY in the test runner env."
    );
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "[e2e] Refusing to run: NODE_ENV=production. The auth bypass must never run in production."
    );
  }

  const dbUrl = process.env.DATABASE_URL ?? "";
  if (!dbUrl) {
    throw new Error("[e2e] Refusing to run: DATABASE_URL is unset.");
  }
  const allowDangerous = process.env.E2E_ALLOW_DANGEROUS_DB === "1";
  const looksLocal = /(@|\/\/)(localhost|127\.0\.0\.1)(:|\/)/.test(dbUrl);
  // Match the "test" marker only on a word boundary of the DB NAME or HOST, not
  // anywhere in the URL string. A bare /test/i would false-pass a prod URL whose
  // host/user/password incidentally contains "test" (e.g. host latest-prod, user
  // testuser, db contestants) — exactly the case this guard claims to catch.
  let looksTest = false;
  try {
    const u = new URL(dbUrl.replace(/^postgres(ql)?:/, "http:"));
    const dbName = u.pathname.replace(/^\//, "");
    const boundary = /(^|[_-])test([_-]|$)/i;
    looksTest = boundary.test(dbName) || boundary.test(u.hostname);
  } catch {
    looksTest = false; // unparseable URL → treat as not-test (fail closed)
  }
  if (!allowDangerous && !looksLocal && !looksTest) {
    throw new Error(
      "[e2e] Refusing to run against a DATABASE_URL that is neither localhost nor " +
        "marked 'test'. Point it at a throwaway test DB, or set " +
        "E2E_ALLOW_DANGEROUS_DB=1 if you have explicitly vetted this DB as disposable."
    );
  }

  if (!process.env.BETTER_AUTH_SECRET) {
    throw new Error(
      "[e2e] Refusing to run: BETTER_AUTH_SECRET is unset. It must match the app's " +
        "secret so the minted session cookie validates."
    );
  }
}
