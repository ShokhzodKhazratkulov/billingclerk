# Wave C ACC-1 — Structured Payment Posting

Status: binding implementation amendment to `QUICKMANAGE_IMPLEMENTATION_PLAN.md` ACC-1.

This document resolves the one algebraic contradiction found during the pre-build
money/concurrency review. Everything not amended here remains governed by the Wave C
plan, `ENGINEERING_STANDARDS.md`, and `DEFECT_LOG.md`.

## Production preflight

Measured on the live PostgreSQL 18.6 database before implementation:

- `Financials`: 1,686 rows.
- `paidAmountCents IS NOT NULL`: exactly 289 rows.
- All 289 rows are `invoiceStatus = 'Paid'` and have a non-null `paidDate`.
- No measured amount is zero or negative.
- `RemittanceBatch` and `InvoicePayment` do not exist yet.
- `Financials` does not yet have `UNIQUE (orgId, id)`.

The migration must backfill exactly one receipt for each of those 289 rows and prove
289/289 coverage with zero cache drift. It must not invent a fallback payment date:
the measured population already has `paidDate` for every source row. The migration
fails if a qualifying source row lacks that date.

## Corrected payment algebra

Every posting amount is a positive integer-cent magnitude. Direction defines its
meaning:

- `receipt`: cash received; included in `paidAmountCents`.
- `shortpay`: an approved write-off for a coded disputed withholding; included in
  `writeOffCents`.
- `adjustment`: another approved non-cash balance reduction; included in
  `writeOffCents`.
- `reversal`: immutable audit evidence that a prior posting was reversed. It is not
  included in either derived cache. Its creation atomically soft-voids the original
  posting, and `reversesPaymentId` identifies that original.

The original plan incorrectly included `reversal` in the open-balance reduction set.
That would double-reduce the invoice after the original posting was voided. The
binding sets are therefore:

```text
PAYMENT_DIRECTIONS = receipt | shortpay | adjustment | reversal
RECEIPT_DIRECTIONS = receipt
WRITE_OFF_DIRECTIONS = shortpay | adjustment
AUDIT_ONLY_DIRECTIONS = reversal
```

`REDUCTION_DIRECTIONS` is not introduced. No direction is inferred as a complement;
the vocabulary test asserts explicit membership in exactly one semantic set.

`Financials` gains `writeOffCents Int?` beside the existing derived
`paidAmountCents Int?`. After any ledger mutation, both are written by the one
recompute module from non-void ledger rows while the `Financials` row is locked:

```text
paidAmountCents = SUM(active receipt.amountCents)
writeOffCents   = SUM(active shortpay/adjustment.amountCents)
open balance    = grossRate - paidAmountCents - writeOffCents
```

Null preserves the existing meaning of "no ledger measurement." If an invoice has
no active economic posting, both caches are null. If it has at least one active
receipt/write-off posting, both caches are integer sums, including a real zero for a
category with no rows. Overpayments are retained and never clamped.

Example: a $10,000.00 invoice with a $9,688.00 receipt and a $312.00 damage
short-pay has `paidAmountCents=968800`, `writeOffCents=31200`, and open balance zero.
Reversing the receipt leaves the active $312.00 short-pay, so the open balance is
`1000000 - 0 - 31200 = 968800` ($9,688.00), not $10,312.00 and not zero.

`feeCents` remains informational on a receipt and is excluded from both caches. A
factoring/quick-pay fee is not silently treated as a dispute write-off.

## Schema and database constraints

The plan's `RemittanceBatch` and `InvoicePayment` models ship with these clarifications:

- `Financials` gains `@@unique([orgId, id])`, `writeOffCents`, and `payments`.
- `Organization`, `Customer`, `Claim`, and `Financials` gain the corresponding
  relation collections where Prisma requires them.
- `InvoicePayment.financials` and optional batch/claim relations use composite
  tenant keys and `ON DELETE RESTRICT`.
- `paymentEvidenceId` remains a provenance pointer without a database relation in
  this slice, matching the plan's explicit "PaymentEvidence — no schema change."
- `reversesPaymentId` has a same-tenant self relation. A database check makes it
  non-null only for `direction='reversal'`; application logic also proves the target
  is an active, non-reversal posting on the same invoice.
- `shortPayReasonCode` is required only for `shortpay` and must be null otherwise.
- Reversal rows must have a non-empty `voidReason`-equivalent reason recorded at
  creation; reversal rows themselves are not born voided.
- Amounts are strictly positive integer cents. `feeCents` is null or non-negative.
- Method, direction, actor kind, and short-pay reason are closed by database checks
  generated from the same declared vocabulary and guarded for exact set equality.
- Every posting has a caller-generated durable `requestId`, unique by
  `(orgId, requestId)` even after void. Economic facts are not identity: two real
  same-day/same-amount receipts with no payer reference must both survive. An
  exact retry returns the original row; changing facts under a spent request ID
  is a typed conflict. Evidence and reversal identities retain their independent
  unique constraints.
- Every remittance-batch create also has a caller-generated durable `requestId`
  unique by `(orgId, requestId)`. An exact HTTP retry returns the original batch
  without duplicating its critical audit; changed facts under that key conflict.
- Both new tenant tables use command-specific RLS policies plus `ENABLE` and `FORCE
  ROW LEVEL SECURITY`. Runtime roles may select/insert and may update only for the
  soft-void/status workflows; no runtime hard delete is granted.

The migration is additive. Its transaction and promotion order is:

1. Add `writeOffCents` and commit immediately so the `Financials` metadata lock
   is not retained through the table build and backfill; then create the parent key.
2. Create additive tables/constraints/indexes/RLS and database immutability guards.
3. Lock every qualifying legacy `Financials` source row in deterministic order,
   then insert one `backfill` receipt for each while retaining those locks through
   recompute and validation. An old correction therefore waits and becomes visible
   to the catch-up sweep instead of being overwritten from a stale snapshot.
4. Recompute the two caches from the inserted ledger rows.
5. Raise if source count, inserted count, post count, or cache values differ.
6. The migration creates the global `acc1:payment-ledger:canonical-writes` gate as
   `disabled`. The database—not `VERCEL_ENV`, a preview setting, or any other process
   environment—owns this gate. Canonical writers call the protected
   `acc1_canonical_writes_enabled()` function and return a typed temporary refusal
   while disabled; the old bundle continues to use only the legacy cache.
7. Run `acc1:reconcile-cache` dry-run/write immediately before atomic promotion.
8. Promote, wait at least the old deployment's maximum request lifetime, and verify
   it is drained. Run the post-promotion dry-run/write/final dry-run, then invoke the
   same command with `--activate` and both explicit acknowledgement tokens. The
   command rechecks zero cache/status drift under the gate-row lock before changing
   it to `enabled`. Activation is monotonic and irreversible: the database rejects
   deletion and every later `enabled` → `disabled` transition, including an operator
   session carrying the reconciliation marker.

During the old/new application overlap, canonical production mutations do not run:
the database cutover gate is still disabled. Defense in depth also compares the
locked legacy caches with active ledger totals before every post, replay, or reversal
and refuses any mismatch rather than recomputing over it. The two locked catch-up
sweeps cover both new rows and corrections to already-backfilled rows; status and
`paidDate` are reconciled through the same `openBalanceCents` outcome, and a legacy
`paymentReference` absent from the retained active receipt is drift too. Only
migration/backfill provenance may be changed—any user/evidence/batch row in a drift
set fails closed. The final writer-census gate is run only after all old call sites
have been rewired in the same PR.

### Rollback floor after activation

Activation changes the durable source of truth and is the point of no return. Once
the gate is enabled:

- the database refuses legacy writes that would change payment-derived caches,
  invoice identity, or a paid/unpaid transition without an ACC-1-authorized
  transaction marker;
- the generic settings surface cannot read or mutate the protected gate key;
- a rollback may target only a bundle that understands the payment ledger and uses
  the database gate, or operators must freeze all payment mutations until such a
  bundle is restored; and
- disabling the gate, deleting ledger rows, or returning to a cache-authoritative
  bundle is not a rollback procedure.

These constraints are database-enforced so a stale production function or a preview
deployment connected to production cannot weaken them through process configuration.

## Locking and state transitions

All economic posting and reversal operations execute in a caller-supplied `withOrg`
transaction. Lock order is always:

1. `Financials` row `FOR UPDATE`, scoped by `(orgId, id)`.
2. For a bulk invoice reversal, all touched batch rows in global id order. This
   prevents two invoices sharing batches from visiting A→B and B→A.
3. Target payment row `FOR UPDATE` when reversing.
4. Optional batch row `FOR UPDATE` when its balance/status changes (already held by
   a bulk reversal).
5. Insert/update ledger rows.
6. Recompute caches from active rows and read back the written snapshot.

Posting to a load/invoice being voided therefore serializes on the same seal. An
affected-row count other than one is a typed refusal, never fabricated success.

Partial receipts and write-offs do not automatically claim the invoice is Paid.
When active receipts plus write-offs fully resolve the gross balance, the canonical
writer sets `invoiceStatus='Paid'` and stamps `paidDate` once. If a reversal makes a
previously Paid invoice open again, it reopens a billed invoice to `Sent` (or a
COD invoice to `Pending`, because COD may never be billed-unpaid) and clears
`paidDate`. Existing non-Paid lifecycle states are otherwise preserved.

The legacy explicit Paid transition delegates to the canonical poster. A manual
transition away from Paid atomically reverses all active postings with an explicit
reason, recomputes both caches to null, clears `paidDate`, and records the existing
outer audit envelope. No route may directly clear a cache.

QBO balance inference remains non-evidence: it may update QBO/status metadata but
must not invent a payment amount or ledger row. A measured QBO payment can post only
through the canonical writer with `actorKind='qbo'`.

## Writer consolidation

`payments/recompute-paid.ts` is the only source module permitted to assign
`paidAmountCents` or `writeOffCents`. These existing production paths must delegate
through the ledger while retaining their outer idempotency/audit/tenant envelopes:

- load creation when it creates an initially Paid load;
- the web load update Paid transition;
- `markPaidTx` / reconciliation approval;
- Telegram mark-paid;
- QBO only when it possesses a measured receipt (inference stays amount-less).

The repo-wide guard strips comments and string literals before checking for direct
cache writes, and its test proves a second writer fixture is rejected.

The final Opus architecture review additionally binds these cutover conditions:

- A replay is identical only when actor identity and notes also match; changing
  either is a conflict, never a successful replay.
- The canonical post fills the legacy `paymentReference` only when it is empty.
- Receipt and write-off aggregates are refused before either exceeds PostgreSQL's
  32-bit `Int` cache capacity.
- The invoice-void path and payment path share the `Financials FOR UPDATE` seal.
  If payment wins, void reverses every active posting; if void wins, payment sees
  the sealed state and refuses. No interleaving may leave an active payment behind
  a Pending/un-numbered invoice.

## API and UI boundary

Thin routes expose:

- `POST /api/payments`
- `POST /api/payments/void`
- `GET /api/payments?financialsId=...`
- `POST /api/payments/batches`
- `GET /api/payments/batches/[id]`

Viewer/driver roles are refused server-side. Inputs use the closed vocabulary and
`toCentsStrict`; blank, malformed, negative, zero, and locale-comma money are not
coerced. A replay of the same durable request ID returns the original posting;
different requests may carry identical economic facts, and key collisions with
changed facts are typed refusals.

The billing payment dialog, payment history, and remittance batch view import only
zero-server-import vocabulary/view helpers. Mutations invalidate billing list, load
detail, AR aging, customer AR/credit, dashboard, and inbox query keys. A refusal is
rendered inline and survives re-render.

## Required evidence before landing

- Prisma generation, TypeScript, lint, full unit suite, and production build.
- PostgreSQL 18 migration/app-role/RLS gate from a fresh production fork.
- Counted backfill: 289 source, 289 ledger rows, 289 exact cache matches, zero drift.
- Pre- and post-promotion catch-up dry-runs both end at zero cache/ledger drift.
- Canonical writes remain disabled through old-deployment drain; the final
  zero-drift run activates them and a production mutation succeeds only afterward.
- Unit/database tests for the $9,688 + $312 example and corrected reversal result.
- Concurrent duplicate posting, post-vs-void, cross-tenant, and no-hard-delete tests.
- Per-route auth tests and per-writer outer-envelope tests.
- Exact DB-vocabulary/schema-vocabulary parity tests.
- Repo-wide direct-writer guard.
- Opus money/concurrency/migration adversarial review after implementation.
- Fresh production fork rehearsal, PR gates, merge, release fast-forward, production
  deploy, and a real browser/API/DB smoke of post → history → reversal/reopen.

Mobile remains explicitly out of scope.
