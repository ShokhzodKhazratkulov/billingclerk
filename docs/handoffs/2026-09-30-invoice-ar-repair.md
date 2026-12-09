# Invoice-owned AR repair and guarded void rollout — 2026-09-30

This supersedes the current-behavior assertions in the earlier AR characterization.
Historical investigation and first-capture snapshots remain intact. Independent reviews
were explicitly cancelled by the user; ordinary self-checks and full gates remain required.

## Approved accounting behavior

Cancellation of an already invoiced load changes operations, not invoice debt. The actual
Financials owner carries the full invoice (including accessorials), less posted receipts,
credits and write-offs. Split siblings retain operational allocations and do not acquire
a copy of the invoice. Dashboard/drill/export, customer rollups, snapshots and MCP share
this projection. Never-issued cancelled work and driver collections stay outside AR.
Legacy Paid invoices without measured ledger caches retain their settled interpretation;
measured overpayments remain negative credits. No historical cleanup is implied.

The supported split fixture is 100000 face + 5000 accessorial - 25000 cash - 10000
write-off = 70000 cents on every AR reader. Snapshots are future-only, first-capture-wins.

Owner/admin/accountant can open an issued load's Billing drawer and choose
**Payment / credit / write-off**, then **Credit invoice** or **Write off balance**.
A positive amount within remaining debt, an explicit reason, and confirmation are
required; write-offs also use the existing reason vocabulary. Credits use existing
`adjustment` ledger rows; write-offs use `shortpay`. Both reduce debt without touching
posted cash, issuing refunds, or changing external reconciliation. Existing history is
not relabelled; new credits retain an explicit credit note. Durable request IDs, tenant
scope, Financials locks, amount bounds and critical audit protect every path.

Payments tab → invoice row → **Void invoice** requires a reason and the viewed invoice
number. It refuses any active receipt or adjustment (including partially paid invoices).
Use a bounded credit/write-off to close remaining debt, or explicitly reverse an erroneous
posting first. A successful void retains gross, prior issue timestamp, QBO linkage and
history, records its former number/status/face value/dates/QBO identity in critical audit, clears the current invoice
number and writes `invoiceVoidedAt`. Repeated/stale requests refuse without another write.
Reissue allocates a fresh number and atomically clears the marker only with a durable critical audit. Audit failure rolls the reissue back. A QBO-linked void
cannot be reissued until an explicit external reconciliation decision is made; this
release does not guess a refund, remote void or linked-document replacement policy.

## Approved production scope — 2026-10-01

The owner approved the production-only migration/rollout/activation at 03:40 UTC.
Preview builds must remain suppressed. Permanent deletion of old deployments is NOT
approved: present a finite ID/URL list and impacts before deleting anything. Independent
reviews remain cancelled. Activation still requires verified compatible serving code
and old-reader/writer drain; approval does not waive release checks.

Migration `20260930195000_invoice_void_marker` adds:

```sql
ALTER TABLE "Financials" ADD COLUMN "invoiceVoidedAt" TIMESTAMP(3);
```

It also installs FOUR functions (`invoice_void_writes_enabled`,
`guard_invoice_void_config`, `guard_invoice_void_financials`,
`guard_invoice_void_payment`) and THREE row triggers on AppConfig, Financials and
InvoicePayment. The boolean gate reader is SECURITY DEFINER with a fixed search path,
PUBLIC execute revoked, and execution granted only to existing runtime `rls_app` (plus
its owner). It exposes no AppConfig values. Existing table RLS/policies stay intact.

Gate absence means disabled. Schema migration does NOT activate voids. A separate
owner transaction in `scripts/activate-invoice-void.sql` takes bounded table locks and
sets one protected AppConfig key `invoice-void:compatible-writes=enabled`. Runtime cannot
activate it; activation cannot be undone or deleted. This activation was approved with the production-only rollout, subject to drain. No financial row backfill,
monetary rewrite, destructive conversion, snapshot update or production customer test.

**Verified deployment configuration (read-only, 2026-09-30):** Vercel team
ClarityClaim AI / `clarityclaimai` (`team_pL93JZWy8bYV2wtcQaAsR5pA`), project
`billing-clerk` (`prj_EdsU9g9GcMZ23AqCTk1I3lPQU6My`), GitHub `ums222/BillingClerk`,
production branch `release/mobile-pti-push-20260812`. Production is READY deployment
`dpl_9S4ZvK5H98sHqk2TXSwdeKucbDUA`, SHA
`646585f3e924b51c3714fe4673a25db996a9cebd`, aliases `haulspan.app` and `www.haulspan.app`.
No custom build command is configured; package `npm run build` runs Prisma generate,
`migrate-deploy.mjs`, runtime-RLS assertion, and Next build. The migration script uses
MIGRATE_DATABASE_URL and production then runs the existing payer-alias seed dry/write
path. This patch does not change that pre-existing seed behavior.

The approved target is Neon **JKX**, project `winter-thunder-86883063`, production
branch `br-cold-breeze-aixekvvt`, database `neondb`, PostgreSQL 18. The current READY
production build log identifies its migration datasource after the MIGRATE_DATABASE_URL
marker as `ep-lingering-violet-ai6nu2hl-pooler.c-4.us-east-1.aws.neon.tech`; scoped
environment metadata shows the migration variable has not changed since that build.
The owner supplied the project/branch and confirmed the production runtime database.
The existing migration endpoint is pooled despite the script comment describing a
direct endpoint; do not silently change it. No secret values or production env files
were retrieved.

Preview DATABASE_URL is a distinct sensitive entry but its database isolation remains
unverified. The approved route does not use previews: before publishing, set this
project's Ignored Build Step to Only build production, cancel pending previews and
leave manual previews stopped. Existing READY previews are not stopped by that setting;
they must be included in the old-reader/writer drain before activation. Do not reveal,
rotate or weaken secrets to infer isolation. Leave previews suppressed until isolation
is established separately. Any deletion requires separate exact approval.

## Deployment and recovery sequence

1. Finish fresh PG18 complete gates and safe browser journeys; retain exact candidate SHA.
2. Refresh the approved production identity and refs. Verify production-only build
   suppression before pushing, satisfy existing protections, merge normally and run
   merged-main typecheck/full DB tests on a fresh disposable PG18 database. Re-gate any
   changed source. Advance the production branch without force; stop for unexpected
   pending migrations or a different production target.
3. Apply additive schema with gate disabled through the normal approved release path.
   Older clients can still select their known columns and perform ordinary writes.
   New Prisma clients require the column. Preview builds remain stopped throughout this
   release; do not run preview tests against unknown shared storage.
4. Promote compatible production and workers; drain older deployments, cron/worker routes
   and any shared-DB preview writers/readers. Old readers do not understand explicit
   void state: do not activate while old traffic can still report balances.
5. Run the explicit activation transaction only after drain. Database guards then reject
   old-style number clearing, reopening a marked void, and economic posts to a marked void.
   New code cannot void while disabled. No automatic build-time activation.
6. Verify exact SHA/READY/alias and read-only or synthetic-safe journeys. Never test real
   customer voids, credits or write-offs in production.

Before activation, leave additive schema present on code rollback; do not DROP columns
while either version may run. After activation, minimum rollback is this marker-aware
version (or a forward fix retaining these guards), never the old AR/void bundle. Do not
clear markers, disable the gate, rewrite audit/ledger history, or restore a stale database
as a routine rollback. If migration fails, inspect migration state/locks and forward-fix;
resolve a failed Prisma migration only after understanding partial DDL. Activation has
5-second lock timeout and transaction rollback on lock failure. Applying ALTER/TRIGGER DDL
also needs a quiet lock window: transient lock contention remains an operational risk.

## Verification evidence

The disposable PostgreSQL tests exercise actual split/createInvoice/payment/void/load
routes, runtime NOBYPASSRLS, across-reader totals, cancellation, full and partial reductions,
replay/conflicting replay, cross-tenant and role refusals, concurrent reductions/voids,
reversal reopening, old-writer seals, no date inference, reissue, monotonic activation,
audit-failure rollback, and immutable first snapshots. Pre-activation CI explicitly proves
old-column reads/writes still work and both runtime activation/new voids refuse.

Final local gates passed after the audit-retention/reissue edits: web 1282 files / 11548
tests, mobile 238 files / 4051 tests plus 194 release guards and iOS JS bundle, browser
206 passed / 85 configured skips, TMA 7 passed, zero browser flakes. Web's ten aggregate
skips include six cron tests and one preactivation test that passed separately, plus
three pre-existing opt-in live census tests. Lint has zero errors / 24 existing warnings;
LOC, tsc, moderate audit (zero vulnerabilities) and Next build passed. Results and exact
source manifest are retained in the connected Mac workspace `evidence/`.
Native macOS Node/Chromium with Linux PG18/MinIO is not exact
Ubuntu parity. Earlier mobile SIGTERM timing intermittency remains disclosed; any final
passed-retry browser flake is a failure, including TMA. Regenerated TMA screenshots are
copied into evidence and restored in the worktree, never committed as fixture changes.


## Release follow-up — 2026-10-01

The owner approved the scoped production-only rollout at 03:40 UTC. Vercel's
production-only Ignored Build Step is applied and read back; the new PR preview is
CANCELED. No deployment has been deleted, no schema migration or activation applied.

Read-only Neon SQL Editor preflight on JKX / production / neondb observed PostgreSQL
18.6, role neondb_owner, exactly 129 applied migrations, zero failed migrations, and no
invoiceVoidedAt column. The MD5 fingerprint of sorted migration-name/SHA256-checksum
pairs is 0522c8322ef15f90ace49cce1c5623e6, equal to the repository before this migration.
Only 20260930195000_invoice_void_marker is pending. No customer data was read or changed.

Hosted run 36812008726 passed mobile and all 11548 root tests plus the six restricted
cron concurrency tests, but the web audit newly rejected Hono 4.13.5. Patch 4.13.7 fixes
that advisory; the repeated full local web lane passes with zero audit vulnerabilities.
The hosted browser job never reached tests because Quay denied the pinned MinIO pull.
Local verification uses the already-installed image whose ID and repository digest both
exactly match 14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e;
no alternate image, credential change or registry-control bypass is involved.

Vercel's finite inventory contains 238 older READY deployments (47 production and 191
preview), all predating the compatible AR marker. Preview database isolation remains
unknown. Retiring these versions still requires either separately approved deletion or
an approved, verified non-destructive mechanism. Activation remains held until drain.

The Hono-patched browser rerun also passed: 206 tests / 85 configured skips and TMA
7 tests, zero flakes. Ten regenerated screenshot fixtures were archived and restored.
The executable mobile/shared source and isolated mobile lock are unchanged from the
successful hosted mobile job. Post-merge fresh database gating remains mandatory.
