# E2E tests (Playwright)

End-to-end tests for the dashboard, with a **test-only auth bypass** that mints a
real, signed better-auth session without Google OAuth.

## Run

```bash
# one-time: install the Chromium browser binary
npx playwright install chromium

# run the suite (boots the app + seeds a tenant automatically)
E2E_TEST_MODE=1 \
DATABASE_URL="postgres://...test-db..." \
BETTER_AUTH_SECRET="<same secret the app uses>" \
npm run test:e2e
```

Faster local loop against an already-running dev server:

```bash
# terminal 1
npm run dev
# terminal 2
E2E_TEST_MODE=1 E2E_WEBSERVER_CMD="true" E2E_BASE_URL=http://localhost:3000 \
DATABASE_URL=... BETTER_AUTH_SECRET=... npm run test:e2e
# (reuseExistingServer is on by default off-CI, so E2E_WEBSERVER_CMD can be a no-op)
```

## How the auth bypass works (and why it is safe)

There is **no test-only login route in the app**. The bypass lives entirely in
this `e2e/` directory and runs only in the test runner:

1. `e2e/seed.ts` inserts a real tenant graph (Organization, User,
   active UserOrganization, Session) directly via Prisma, then computes the
   signed session-cookie value the exact way better-auth does
   (`HMAC-SHA256(secret, token)` → standard base64, joined as `token.sig`,
   URL-encoded). Verified byte-for-byte against `better-call`'s own
   `verifySignature`.
2. `e2e/global-setup.ts` sets that cookie into a context and writes
   `e2e/.auth/user.json` (gitignored — it is a real credential).
3. Every spec starts authenticated via `use.storageState`. The cookie passes
   both `proxy.ts` (presence check) and `auth.api.getSession` (HMAC + DB lookup),
   so the tests exercise the REAL session path.

### The safety gate — `e2e/env-guard.ts`

Every entrypoint calls `assertE2EAllowed()`, which **fails closed** unless ALL of:

- `E2E_TEST_MODE === "1"` (explicit opt-in),
- `NODE_ENV !== "production"`,
- `DATABASE_URL` is localhost or contains `test` (override:
  `E2E_ALLOW_DANGEROUS_DB=1`),
- `BETTER_AUTH_SECRET` is set.

Because the bypass is **not in the app bundle**, even setting `E2E_TEST_MODE=1`
in production creates no session — there is simply no code in the deployed app
that reads it. This is strictly safer than a guarded `/api/test/login` route.

## Test DB

E2E needs a real Postgres with the RLS policies + the `prisma/migrations/0_init`
baseline applied (`prisma migrate deploy` against the test DB — never
`prisma db push`, per AGENTS.md). **Never** point `DATABASE_URL` at the live Neon
DB: the guard blocks it by default, and seeding ungated users there would
pollute real tenants.
