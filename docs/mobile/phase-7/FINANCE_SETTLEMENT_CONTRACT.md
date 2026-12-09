# Phase 7 Finance and Settlement Contract

## Status

**Slice 1 is implemented and staged behind hidden navigation as of
2026-07-29.** It has not been deployed or exposed. Phase 7 release work remains
blocked by the Phase 6 production and physical-iPhone convergence gate.

This slice is intentionally narrow: a signed-in driver can read the latest
finalized statement of record. It does not add settlement mutations or claim
that the broader Phase 7 finance surface is complete.

## Read-only statement contract

- The server derives `orgId` and `driverId` from the authenticated mobile
  context. The request accepts no tenant, driver, or settlement identifier.
- Access requires the driver role and `settlements.view.own`; other roles and
  unlinked driver accounts fail closed.
- The lookup runs through the tenant-scoped database boundary and selects only
  the latest `Finalized` or `Paid` statement, ordered by period end and creation
  time. A second status check prevents a concurrently voided statement from
  being returned.
- The response is a client-safe projection of the canonical `StatementVM`.
  Native code never recomputes trip pay, deductions, recurring charges, COD,
  balances, net pay, or payout.
- A driver with no finalized statement receives `{ "statement": null }`; server
  failures are captured and return a generic error.

The native schema requires every money field to be a non-negative integer
number of cents. Settlement display delegates to the shared canonical USD
formatter so authoritative cents are never rounded away. Date-day values use
the shared UTC formatter so a stored delivery day cannot shift to the prior day
in US time zones.

## Native behavior

- The driver Money screen reads the latest payout and links to a detailed
  statement containing the pay summary, immutable trip lines, deductions,
  recurring charges, COD, and carry balances.
- Loading, error, empty, paid/finalized, and demo states are explicit.
- Both screens support pull-to-refresh. Foreground/reconnect synchronization
  invalidates the auth-scoped statement query.
- Settlement records are not persisted in the offline snapshot. A live
  authentication, authorization, HTTP, or response-contract failure cannot be
  masked by cached payroll data.
- A direct/deep link without navigation history renders the standard safe
  fallback back control.
- The Money tab remains hidden in role navigation until the release gates pass.

## Validation evidence

The 2026-07-29 implementation gate passed:

- root TypeScript, lint, full tests, LOC check, and production Next.js build;
- mobile TypeScript, lint, application tests, release tests, and embedded iOS
  Metro bundle;
- focused route, capability, canonical-read, projection, schema, navigation,
  formatting, and cache-key regressions;
- an independent TypeScript/JavaScript review and the required adversarial
  money/auth review, with no remaining blocking findings;
- a privacy-safe live configured-database read proving a real finalized/paid
  candidate was selected through the shared helper, statement identity/status
  were preserved, all measured cents were integers, trip counts reconciled, and
  projected output passed the native schema.

The mobile LOC gate also exposed an inherited Phase 6 baseline violation:
`guided-inspection-camera-screen.tsx` is 707 lines on `origin/main`. This Phase 7
slice does not modify that file; the inherited gate remains visible and must be
repaired before release rather than allowlisted upward.

## Remaining Phase 7 scope

Delivered 2026-07-30 (behind the still-hidden Money tab):

- **receivables and payment-state reads** — `GET /finance/summary`,
  `GET /finance/loads/[loadId]`;
- **payment-state action** — `POST /finance/loads/[loadId]/mark-paid`,
  delegating to `markPaidTx`, idempotent on `MobileFinanceCommand`;
- **COD field report** — `GET`/`POST /finance/loads/[loadId]/cod-report` on the
  new `CodCollection` table (evidence only; the settlement recovery stays web);
- **expenses and reimbursements** — `GET`/`POST /finance/expenses` and
  `POST /finance/expenses/[expenseId]/decision`, on the new `DriverExpense`
  table with separation of duties enforced server-side;
- **reconciliation gate** — `finance-reconciliation.test.ts`.

Explicitly out of mobile scope (see "What mobile will NOT do"): invoice
creation/batching/voiding, the COD settlement recovery (the Draft `SettlementLine`
edit), adjustments and disputes, accounting integration boundaries, and finance
exports.

**Phase 7 is complete.** All five slices are delivered; the exit gate below is
what remains before the Money tab is exposed.

### Defect found and fixed during delivery

The slice-1 read shipped `canMarkPaid = billed && state !== "Paid"`, omitting
the COD refusal that `markPaidIneligibleReason` enforces for every other
surface. The receivables list excludes COD, so the gap never surfaced there —
but the per-load endpoint accepts any `loadId`, so a COD load would have been
drawn with a live Record-payment control. Both the read and the mutation now
delegate to the one shared predicate (C-2). Regression:
`finance-server.test.ts` "refuses mark-paid on a COD load even for a money
manager".

## Delivery plan for the remaining scope

### What mobile will NOT do

A phone is the wrong surface for some financial work, and shipping it badly is
worse than not shipping it. These stay on web, by decision rather than by
omission:

- **Invoice creation, batching, and voiding.** `invoice-batch.ts` operates on
  multi-load selections against a wide table. There is no phone-sized
  interaction that makes a batch safe to review before it sends.
- **Adjustments and disputes.** These are free-text, evidence-heavy, and
  frequently reference attachments. Mobile gets read-only visibility.
- **Accounting integration boundaries.** QBO token rotation and sync are
  server-owned and already single-flight; a mobile trigger adds a race for no
  field benefit.
- **Finance exports.** The existing print/PDF path is a web document flow.
  Mobile shares an already-generated document rather than producing one.
- **COD settlement recovery — the Draft-line edit.** The original plan listed
  slice 3 as "delegating to `cod-outcome.ts`". That was wrong about the code:
  `cod-outcome.ts` is a pure string/parse helper with no writes. The real COD
  recovery is an edit to a **`SettlementLine`** (`overrideReason`, `codPolicy`,
  `sourceSnapshot`) through `PATCH /api/settlements/lines`, requiring a
  `settlementId`, a `lineId`, an `expectedVersion`, a `FOR UPDATE` row lock, and
  a policy-ceiling check against the confirmed per-load allocation. That is a
  multi-line reconciliation review over a Draft statement — structurally the
  same shape as invoice batching, excluded for the same reason. **It stays on
  web.**

  What mobile DOES ship is the half that genuinely belongs in the field: the
  driver's **field report** of cash collected at the stop (see slice 3 below).
  Before it, that number reached the office by phone call or memory — no row in
  the schema held it. The report is evidence feeding the same web review, never
  a substitute for it.

### Slices, in dependency order

Each slice ships independently, behind the still-hidden Money tab, and is
verifiable on its own.

1. **Office money read.** `GET /api/mobile/v1/finance/summary` and
   `GET /api/mobile/v1/finance/loads/[loadId]` — receivables and per-load money,
   `money.view`, delegating to `readInvoiceForLoad` and `load-money.ts`. No
   mutations. Establishes the projection and the schema that later slices reuse.
2. **Payment state.** `POST /api/mobile/v1/finance/loads/[loadId]/mark-paid` —
   `money.manage`, delegating to `markPaidTx` inside a transaction. First
   mutation, so it carries the idempotency contract below.
3. **COD field report.** `GET`/`POST /api/mobile/v1/finance/loads/[loadId]/cod-report`
   — a new `cod.report` capability for the assigned driver, plus `money.manage`
   so the office can record a phoned-in number. Writes ONE `CodCollection` row
   per load: the amount collected, a structured outcome from the shared
   `cod-outcome.ts` vocabulary, and the day. Zero is a valid amount (collecting
   nothing is a reportable outcome); the ceiling is `codCollectedCeilingCents`,
   imported from the settlement authority rather than restated. Amending
   re-states the single row and clears `acknowledgedAt`, re-opening office
   review. **Writes no `SettlementLine`, changes no payable, moves no money** —
   the recovery decision stays the web Draft edit.
4. **Expenses and reimbursements.** Driver-submitted, gated on a new
   `expenses.submit`; office decisions gated on `expenses.approve`. Creates rows
   for office approval; a driver never approves their own expense, and neither
   does an office user who filed the claim themselves.
5. **Reconciliation gate.** An end-to-end test proving a completed load produces
   a traceable invoice and settlement, with every displayed cent reconciling to
   server records.

### Rules binding every slice

- **No new money math.** Every amount comes from `money.ts`, `load-money.ts`,
  `statement.ts`, or an existing canonical reader. A mobile route that computes
  a total is a defect, not a feature.
- **Idempotency is mandatory on every mutation.** Follow `LoadWorkflowCommand`:
  a client-supplied `requestId`, `@@unique([orgId, requestId])`, and a replay
  that returns the recorded result without re-applying. A phone on a flaky
  network WILL retry a payment write; the second one must be a no-op, not a
  double-booking.
- **Authorization is server-side and capability-checked**, with `orgId` and the
  actor from the authenticated context. No tenant, driver, or settlement
  identifier is ever accepted from the request body.
- **Every financial mutation writes an audit row** naming the actor, the role,
  the before/after state, and the request identity.

### Defect classes each slice must guard

- **C-5 money boundary** — integer cents throughout, throw on a non-integer or
  negative amount, never `|| 0`. `markPaidTx` already guards this; mobile routes
  must not weaken it by coercing upstream.
- **C-2 display-guard-not-enforced** — a hidden or disabled control is not a
  permission. Every capability drawn in the UI is re-checked server-side.
- **C-4 cache coherence** — a money mutation invalidates every affected query
  key, including the load list and the finance summary, not just the detail
  screen that issued it.
- **C-1 DB semantics** — money reads under RLS need `withOrg`; a bare query
  returns zero rows. Any `@@unique` added for idempotency on a table with
  soft-deleted or voided rows must be partial.
- **C-8 client/server bundle boundary** — shared money helpers imported by
  `"use client"` screens live in a zero-server-import module. Only
  `npm run build` catches a violation.

## Release gates

1. Complete the Phase 6 production migrations/API deployment and the real
   dispatcher-on-simulator/driver-on-iPhone disconnect/reconnect convergence
   journey.
2. Restore every repository gate to green, including the inherited mobile LOC
   violation.
3. Complete the remaining Phase 7 work and its financial authorization,
   auditability, and reconciliation exit gate.
4. Only then expose the Money navigation and authorize deployment.
