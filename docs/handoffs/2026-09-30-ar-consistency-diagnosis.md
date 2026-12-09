> Superseded for current behavior by [the coordinated AR repair](2026-09-30-invoice-ar-repair.md).
> The investigation below is retained as historical evidence. Its former characterization
> tests now assert the approved invoice/ledger totals; passing those tests no longer
> means accepting the discrepancies described below.

# AR consistency characterization — 2026-09-30

Baseline: `646585f3e924b51c3714fe4673a25db996a9cebd`, with the two retained
Haulspan batches. This investigation changes tests/documentation only. No money
calculation, posted record, snapshot, migration or operational allocation changed.

## Finding and evidence level

Offline execution reproduces different AR totals for the same synthetic invoice
through the actual dashboard helper, actual snapshot writer with a select-aware
fake transaction, MCP metric adapter and MCP cash shaper. It is no longer merely
a static inconsistency. It does NOT establish affected production records or a
live database reproduction. Existing operationalMoney semantics are correct for
per-load operational revenue and are deliberately preserved.

The fixture follows the documented P6 shape: full invoice Financials remains on
the source load, a sibling has no Financials, and confirmed compensation splits
100,000 cents into 60,000/40,000. Both are delivered BILL loads with a Sent invoice,
July 1 due date and September 1 observation time. A split itself is only allowed
before invoicing; the Sent fixture represents subsequent invoice lifecycle, not
a claim that already-invoiced orders may be split.

Sources: [split guard and allocations](../../src/lib/p6/split-order.ts),
[operational money contract](../../src/lib/load-money.ts),
[commercial-load invoice lookup](../../src/lib/invoice.ts), and
[executable characterization](../../src/lib/ar-consistency-characterization.test.ts).

## Fixture matrix (integer cents)

Expected means one invoice face value plus its accessorial, less its receipt and
write-off caches using the existing invoiceArBalanceCents authority. Unknown/null
caches retain face value. Credits stay negative. Paid, COD/COP and fully cancelled
fixtures retain existing exclusion rules. Mixed sibling eligibility needs a policy
and integration test; it is not silently decided here.

| Fixture | Expected invoice AR | Dashboard | Snapshot | MCP aging | MCP cash AR |
|---|---:|---:|---:|---:|---:|
| Legacy, unknown ledger | 100000 | 100000 | 100000 | 100000 | 100000 |
| Legacy, receipt 25000 | 75000 | 75000 | 75000 | 100000 | 100000 |
| Legacy, receipt 25000, write-off 10000, accessorial 5000 | 70000 | 70000 | 70000 | 105000 | 105000 |
| Split, unknown ledger | 100000 | 60000 | 100000 | 100000 | 100000 |
| Split, accessorial 5000 | 105000 | 65000 | 105000 | 110000 | 105000 |
| Split, receipt 25000 | 75000 | 35000 | 75000 | 100000 | 100000 |
| Split, receipt 25000, write-off 10000, accessorial 5000 | 70000 | 30000 | 70000 | 110000 | 105000 |
| Synthetic stale Sent status, receipt 110000 (credit) | -10000 | -50000 | -10000 | 100000 | 100000 |
| Split, COD with accessorial | 0 | 0 | 0 | 0 | 0 |
| Split, COP | 0 | 0 | 0 | 0 | 0 |
| Split, all cancelled | 0 | 0 | 0 | 0 | 0 |
| Split, overpayment correctly marked Paid | 0 | 0 | 0 | 0 | 0 |

Receipt fixtures populate both measurement caches; the OrderFinancials fixture
does not include the nonexistent writeOffCents field. The stale Sent/overpayment
row is deliberately inconsistent: normal recomputePaidTx marks it Paid, as the
last fixture reflects. The test does not execute recomputePaidTx. It is a diagnostic boundary, not an ordinary supported
post-payment state.

A thirteenth test verifies the existing-snapshot gate performs no load read or
upsert. The fake transaction honors the writer's actual select recursively;
returning entire fixture objects would hide missing compensation fields. The MCP
fixture also invokes its actual reader with select-aware fake queries, so omitted
ledger fields remain observable. These
are characterization assertions of CURRENT outputs, not approval of the wrong
totals. Replace the differing expectations with the agreed invoice contract when
implementing the repair; do not cite their passing as evidence that AR is correct.

## Caller trace and causes

- [GET loads](../../src/lib/loads/route-handlers.ts), lines 35–203, includes raw
  financials, compensation and order data, returning each load independently.
  [useLoads](../../src/lib/hooks/use-loads.ts), line 106, does not transform it.
- [dashboard metrics](../../src/lib/dashboard-metrics.ts), lines 76–107:
  isOpenInvoice requires load-level Financials; arBalanceForLoad takes gross from
  operationalMoney. Thus source contributes 60000 and sibling contributes nothing.
  Receipt/write-off/accessorial belong to the invoice but are applied to this
  operational allocation. Top overdue, aging and outstandingAR share the formula.
- [dashboard page](../../src/app/page-content.tsx), lines 142–165 and 234–244,
  [KPI strip](../../src/components/kpi/register-kpi-strips.tsx), lines 74–78,
  [drawer](../../src/components/drill-down-drawer.tsx), lines 75–82 and 198,
  [AR export](../../src/lib/ar-worklist.ts), lines 34–51, share the current
  load-based totals. [Billing filters](../../src/lib/billing-filters.ts), line
  179, reuse the aging eligibility. A total-only fix must not leave these lists,
  counts, row amounts and exports inconsistent.
- [snapshot writer](../../src/lib/ar-snapshot.ts), lines 112–127, omits
  compensation and selects legacy Financials. It therefore uses full source
  invoice gross, unlike the dashboard. Its historical first-capture gate is
  tested. [Snapshot API](../../src/app/api/ar-snapshots/route.ts) and
  [billing cron](../../src/app/api/cron/billing/route.ts), lines 200–206, invoke
  this writer. Existing comments promising identical shapes are disproven by
  these select-aware fixtures.
- [MCP input read](../../src/lib/mcp/cash-position-read.ts), lines 27–57,
  selects neither paidAmountCents nor writeOffCents. [MCP adapter and cash
  shaper](../../src/lib/mcp/cash-position.ts), lines 106–143 and 175–198, copy
  invoice lifecycle/accessorial to every load for aging, whereas the cash shaper
  counts accessorial once per order. Both omit reductions. [Morning brief](../../src/lib/mcp/tools/morning-brief.ts),
  lines 92–105, exposes cash and aging from these different projections in the
  same response. Its existing one-case test passes without exercising this split.
- Adjacent, separately implemented AR: [customer AR](../../src/lib/customer.ts),
  lines 274 and 341–347, reads legacy full gross and reductions; [broker dossier](../../src/lib/mcp/broker-dossier-shape.ts),
  lines 273–280, uses invoiceArBalanceCents over its selected invoice rows.
  [Billing audit grouping](../../src/lib/mcp/billing-audit-preview.ts), lines
  109–145, prefers canonical order financials and groups by financial identity;
  it is useful precedent, not a complete AR balance reader.
- [Cron digest](../../src/app/api/cron/billing/route.ts), lines 212–235, reads
  legacy financials and formats invoice face value rather than this AR helper.
  [Nav badge service](../../src/lib/nav/badges-service.ts), lines 43–62, counts
  eligible legacy Financials, not cents. [Report projection](../../src/lib/report-run.ts),
  lines 234–280, combines operational allocation with invoice lifecycle; it must
  not be indiscriminately converted to invoice grain.

The original hypothesis of generic invoice duplication is too broad: the web
fixture UNDERSTATES AR, MCP aging duplicates accessorials, and MCP cash omits
reductions. Different consumers fail differently.

## Why no calculation patch in this investigation

[Schema](../../prisma/schema.prisma) OrderFinancials has paidAmountCents but no
writeOffCents; authoritative receipt/write-off caches remain on Financials and
are maintained by [recompute-paid](../../src/lib/payments/recompute-paid.ts).
Taking order gross, deduping by orderId, or copying the entire invoice balance onto
each sibling would each leave a different error. Fixing arBalanceForLoad alone
also cannot repair omitted MCP selectors or define invoice-level drill identities.
Independent review recommends a coordinated read model and integration fixtures.

## Smallest implementation and compatibility plan

1. Define a pure invoice-AR row contract with a stable financial identity and
   explicit authority: commercial full gross/accessorial and lifecycle, plus the
   linked ledger Financials receipt/write-off caches. Retain related load IDs for
   navigation. Do not infer ledger ownership from the first encountered sibling.
   Validate missing/ambiguous links and inconsistent duplicate financial values;
   never silently manufacture zero or reuse an unrelated invoice's reductions.
2. Write one server projection selecting those fields with existing tenant/RLS
   restrictions; preserve a legacy single-load path. Before coding, determine
   mixed cancelled/COD sibling eligibility from supported business transitions,
   and how order financials and legacy ledger links are guaranteed by migrations.
   Avoid schema changes if these guarantees already permit a safe join.
3. Aggregate AR once per authoritative invoice and adapt dashboard, KPI, overdue
   lists, drawer/export, customer AR and MCP AR together. Keep operationalMoney
   for revenue, profit, compensation, driver pay and operational reports.
   Separate unbilled operational metrics from invoice AR explicitly.
4. Snapshot changes apply to FUTURE captures only. Preserve existing month rows,
   first-capture idempotency and values; annotate/version the changed reporting
   basis if needed. Historical restatement requires a separate decision/migration.
5. Integration prerequisites: disposable PG18, matching Prisma generation,
   runtime RLS roles and ACC1. Create an order, split before invoicing, deliver,
   invoice through real paths, post/void receipts and write-offs, add/void approved
   accessorials, and compare every reader. Cover legacy and normalized records,
   zero/null caches, credits, mixed sibling states, tenant isolation, duplicate
   joins, missing links, draft compensation and historical snapshot preservation under concurrent capture attempts.
   Browser verification must reconcile a tile with its drill/export and payment
   history, not merely render the page.

## Verification and limits

- Characterization alone: 1 file / 13 passed, 0 failed/skipped.
- Final combined related suite: 10 files / 122 passed, 0 failed/skipped:
  ar-consistency-characterization, dashboard-metrics, ar-snapshot, ar-worklist,
  billing-filters, load-money, payments/payment-view, mcp/cash-position,
  mcp/cash-position-read and mcp/tools/morning-brief.
- Existing morning-brief test: 1 file / 1 passed.
- Focused ESLint on the new test: exit 0, no warnings/errors.
- No production code changed; full app type/build/database/browser gates retain
  the previously documented dependency/environment blocks and were not retried.
  Vitest transpilation is not a substitute for app-wide typechecking.
- Independent reviewer verified both nonzero example rows, selector reachability
  and the need for an invoice/ledger contract. Review also corrected measured-cache
  fixtures, removed nonexistent order write-off fields, distinguished stale-status
  overpayments and requested the now-covered actual MCP selector. No live
  production claim is made. The snapshot test proves the existing-row early
  return, not concurrent immutability.
