# Haulspan

Haulspan is the approved public identity for this car-haul transportation management system (TMS). The Ant Design web product name is **Haulspan Command**. The implementation rollout remains gated by [the Haulspan rollout decision record](docs/HAULSPAN_BRAND_ROLLOUT.md).

This repository retains the `BillingClerk` technical lineage for compatibility. Repository and package names, deployment addresses, database and authentication contracts, mobile release identifiers, integration keys, stored provider labels, and historical evidence stay unchanged unless a separate migration approves them.

The TMS supports load ingestion, artificial intelligence rate-confirmation parsing, dispatch, weekly billing, accounts-receivable aging, driver settlements, and QuickBooks Online synchronization for small car-haul carriers. The current Haulspan scope covers the web TMS only. All mobile branding and mobile implementation work is deferred.

## Stack

- **Next.js 16** (App Router) + **React 19** + TypeScript, deployed on **Vercel**
- **Prisma 7** on **Neon Postgres** with **Row-Level Security** on every tenant table (fail-closed; enforced by `src/lib/rls-coverage.test.ts` against a live DB)
- **better-auth** (sessions, Google OAuth, invites) — per-org RBAC via `UserOrganization`
- **TanStack Query** client data layer (`src/lib/hooks/`)
- **OpenRouter + Gemini 3 Flash** product intelligence, **grammY** Telegram bot, **Resend** email, **Upstash Redis** rate limiting, **Sentry** observability, **R2/S3** document storage

## Non-negotiables

Read `docs/ENGINEERING_STANDARDS.md` before changing anything. The short version:

- **Money is integer cents everywhere.** `src/lib/money.ts` is the only settlement authority (half-up rounding). Dollars exist only at API boundaries.
- **Calendar-day math** goes through `src/lib/date-utils.ts`, never epoch diffs.
- **Every office tenant query is role- and org-scoped** (`requireOrgSession` → `withOrg`), with RLS beneath app-layer `where: { orgId }`. Drivers use the mobile app and cannot access office pages, APIs, or Gmail. The separately constrained member resolver preserves self-service identity, company switching, and driver-scoped native access.
- Migrations via `prisma migrate dev` / `migrate deploy` — never `prisma db push` against prod.

## Setup

```bash
npm install
cp .env.example .env   # fill in values — DATABASE_URL, BETTER_AUTH_SECRET, etc.
npx prisma migrate dev # local DB schema
npm run dev
```

`npm run build` runs `scripts/assert-rls-role.mjs` first: production builds fail unless `DATABASE_URL` connects as the non-superuser `rls_app` role (RLS would otherwise be silently inert).

Product AI requires `OPENROUTER_API_KEY`; the server pins
`google/gemini-3-flash-preview` and requests only zero-data-retention,
non-collecting provider routes. This covers document and connected-message
understanding, payment-match suggestions, Inbox triage, collections replies, and
dispatcher message intent. When it is unset or unavailable, deterministic product
flows remain usable and AI-dependent results route to explicit manual review.

## Tests

```bash
npm test            # vitest — unit + live-DB RLS coverage (needs DATABASE_URL)
npm run test:e2e    # Playwright — see below
```

Local e2e recipe (Playwright's webServer default rebuilds and can eat its own timeout — prebuild instead):

```bash
# postgres:18-alpine — production is PostgreSQL 18 (Neon); a PG16 gate hides SQLSTATE differences (C-66).
docker run -d --name bc-e2e -p 5544:5432 -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=e2e_test postgres:18-alpine
npx next build
# One-time: bootstrap the prod-parity rls_app role (NOBYPASSRLS) in the container —
# the app server runs under it so RLS policies and constraint-error shapes match prod.
docker exec bc-e2e psql -U postgres -d e2e_test -v ON_ERROR_STOP=1 \
  -c "CREATE ROLE rls_app LOGIN PASSWORD 'local-rls-app' NOBYPASSRLS;" \
  -c "GRANT USAGE ON SCHEMA public TO rls_app;" \
  -c "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rls_app;" \
  -c "REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.\"PtiSubmissionFence\", public.\"ExternalInspectionAttestation\", public.\"PtiPolicyException\" FROM rls_app;" \
  -c "REVOKE DELETE ON TABLE public.\"InvoicePayment\", public.\"RemittanceBatch\", public.\"LoadAccessorial\", public.\"Factor\", public.\"Accident\" FROM rls_app;" \
  -c "REVOKE UPDATE, DELETE ON TABLE public.\"AccidentPoliceReport\" FROM rls_app;" \
  -c "GRANT EXECUTE ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE) TO rls_app;" \
  -c "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rls_app;"
export DATABASE_URL="postgresql://postgres:pg@localhost:5544/e2e_test" \
  E2E_SERVER_DATABASE_URL="postgresql://rls_app:local-rls-app@localhost:5544/e2e_test" \
  BETTER_AUTH_SECRET="ci-e2e-only-secret-0000000000000000" \
  E2E_TEST_MODE=1 E2E_WEBSERVER_CMD="npx next start -p 3000"
npm run test:e2e
```

`DATABASE_URL` (owner) is what Playwright seeds fixtures with; `E2E_SERVER_DATABASE_URL`
(rls_app, NOBYPASSRLS) is what the APP SERVER connects as — prod parity, so a route that
escapes `withOrg` or depends on superuser error mapping fails here, not in prod. Omit
`E2E_SERVER_DATABASE_URL` to fall back to the old single-URL (owner) behavior.

CI (`.github/workflows/ci.yml`) runs tsc, eslint (hard gate — zero errors), vitest against a Postgres service container (RLS tests execute for real), the production build, and the full e2e suite — with the app server under the same `rls_app` role — on every PR.

## Docs

- `CHANGELOG.md` — user-visible release history
- `ANTD-MIGRATION-PLAN.md` — completed Ant Design migration record and post-P9 visual-system amendments
- `docs/` — product specifications, rollout records, deployment runbooks, and dated historical audits
- `docs/HAULSPAN_BRAND_ROLLOUT.md`: the public-name map, technical-lineage boundary, rollout gates, and mobile deferral
- `docs/ENGINEERING_STANDARDS.md` — the per-change ritual and hard rules
- `docs/RLS_ACTIVATION.md` — how row-level security is wired and proven
- `docs/DASHBOARD_COCKPIT_SPEC.md` — dashboard metrics definitions
- `docs/BOT_ROADMAP.md`, `docs/SHIPCARS_FEATURE_SPECS.md` — feature specs
- `scripts/README.md` — which scripts are operational vs one-shot historical
