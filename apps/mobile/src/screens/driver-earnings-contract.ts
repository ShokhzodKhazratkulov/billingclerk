/**
 * What `driver-earnings-screen.tsx` (Phase 2 de-slop, S3) DECIDES.
 *
 * ZERO server imports and zero durable-store imports, so all of it is
 * asserted in node — same shape as `load-detail-contract.ts` /
 * `operations-today-contract.ts`. This module owns two things the screen
 * used to answer inline: whether a DEMO-only fixture statement is reachable
 * at all, and how a real or fixture statement's status maps to a colour
 * (`StatusIndicator` tone).
 */
import type { AppRole } from '@/domain/types';
import type { LatestSettlementStatement } from '@/lib/schemas';

export type StatementStatusTone = 'success' | 'neutral';

/**
 * Green is rationed to a genuinely settled statement — `Paid` — everything
 * else (`Finalized`) reads neutral. There is no "needs attention" statement
 * status in the settlement schema today, so amber never fires here; if the
 * schema ever grows one, it maps in here, not as a fallback default.
 */
export function driverEarningsStatusTone(
  status: LatestSettlementStatement['status']
): StatementStatusTone {
  return status === 'Paid' ? 'success' : 'neutral';
}

export interface DriverEarningsLineItem {
  id: string;
  label: string;
  /** Integer cents, straight off the statement's own trip records — never
   *  formatted here (C-5: this module never stringifies money; the render
   *  edge owns `formatMoney`/`formatMoneyExact`). */
  amountCents: number;
}

/** The hero, earning rows, and reconciliation agree on one visible-row cap. */
const VISIBLE_EARNING_ROWS = 3;

/**
 * Which number labels a Trip row: the load number this app shows everywhere
 * else (Dispatch, Load detail, office Money) when the Trip references one, so
 * a driver can find the same job on either screen without learning a second
 * numbering scheme — the bare "T-" Trip number only when no load is attached
 * to cross-reference against.
 */
function tripReference(trip: LatestSettlementStatement['tripRows'][number]): string {
  const [first, ...rest] = trip.loads;
  if (!first?.loadNumber) return trip.tripNumber;
  // The amount on this row is the WHOLE trip's pay. A trip that spans several
  // loads must not wear one load's number as if the money were that load's —
  // the same token names a load with its own, smaller driver pay elsewhere.
  return rest.length > 0 ? `${first.loadNumber} +${rest.length} more` : first.loadNumber;
}

/**
 * Up to three Trip/direct-load earning rows under the hero payout. Both a real statement
 * and the demo fixture share this one shaping function — there is no
 * fixture-only rendering path, only a fixture-only statement (below).
 */
export function driverEarningsLineItems(
  statement: LatestSettlementStatement
): DriverEarningsLineItem[] {
  const tripRows = statement.tripRows.map((trip) => ({
    id: trip.tripId,
    label: `Trip ${tripReference(trip)}`,
    amountCents: trip.driverEarningCents,
  }));
  const directLoads = statement.trips.map((load) => ({
    id: load.loadId,
    label: `Direct · ${load.loadNumber ?? 'Load'}`,
    amountCents: load.netCents,
  }));
  return [...tripRows, ...directLoads].slice(0, VISIBLE_EARNING_ROWS);
}

/**
 * F2: the rows above silently truncated at 3 with no acknowledgement that
 * more trips existed on the statement. When the statement carries more than
 * `VISIBLE_TRIP_ROWS`, this returns the marker copy the screen shows under
 * the rows; otherwise null (nothing was hidden, nothing to say).
 */
export function driverEarningsTruncationLabel(
  statement: LatestSettlementStatement
): string | null {
  const total = statement.tripRows.length + statement.trips.length;
  if (total <= VISIBLE_EARNING_ROWS) return null;
  return `Showing ${VISIBLE_EARNING_ROWS} of ${total} earnings`;
}

export type DriverEarningsReconciliationLineId =
  | 'trip-pay'
  | 'deductions'
  | 'prior-balance'
  | 'net-payout'
  | 'carried-forward';

export interface DriverEarningsReconciliationLine {
  id: DriverEarningsReconciliationLineId;
  label: string;
  /** Integer cents, always the MAGNITUDE — never pre-negated. The screen
   *  carries the minus sign in the label text (C-5 + the settlement-detail
   *  precedent: money ink is never coloured amber, and never signed via a
   *  stored negative value). */
  amountCents: number;
  negative: boolean;
}

/**
 * F1(b), fixed panel round-2 (P1/P2): the reconciling line-set under the
 * (possibly-truncated) trip rows — what actually ties the hero payout back to
 * the trip rows the driver just read.
 *
 * P1 fix: `Trip pay` used to be `loadGrossCents` — what the BROKER paid for
 * the driver's trips (`src/lib/statement.ts:407`) — while the trip rows
 * above it (`driverEarningsLineItems`) render each trip's `netCents`, the
 * driver's OWN share of that trip (`src/lib/statement.ts:293`,
 * "the immutable driver-share load line amount"). Those two numbers only
 * ever agreed when a driver kept 100% of a load's gross; on any real
 * contract split they'd disagree, so the trip rows would foot to a number
 * this line never showed. `Trip pay` now uses `earningCents`
 * (`grossPay(lines)` over exactly those `netCents` line amounts,
 * `src/lib/statement.ts:380,408`) — the same figure the trip rows sum to
 * (see `driverEarningsFixtureCrossFootsEarnings` in the test file, and P3
 * below).
 *
 * P2 fix: the server's carry-forward truth
 * (`settleCarryForward`, `src/lib/money.ts:166-179`) is
 * `payoutCents = max(0, previousBalanceCents + netPayCents)`. Before this
 * fix, a statement with a nonzero `previousBalanceCents` or
 * `closingBalanceCents` silently dropped both — the reconciling lines summed
 * to `netPayCents`, not the hero's `payoutCents`, and the difference was
 * invisible. Both new lines are omitted when their value is exactly zero
 * (the common case — most statements carry no balance), same convention as
 * `Deductions`. Every line's signed CONTRIBUTION (its `amountCents`, negated
 * when `negative`) sums to exactly `payoutCents` for ANY input — this is an
 * algebraic identity of the server's own formulas
 * (`earningCents − deductionsTotalCents + previousBalanceCents −
 * closingBalanceCents === payoutCents`, provable from
 * `netPayCents = earningCents − recurringCents − deductionsCents` and
 * `closingBalanceCents = (previousBalanceCents + netPayCents) − payoutCents`),
 * not a display-only guess (C-2) — see the "foots to payout" tests.
 *
 * `Carried forward`'s sign is the one non-obvious part of that identity:
 * `closingBalanceCents` is never positive by construction (a driver can only
 * carry a DEBT forward, never a credit — `settleCarryForward` floors the
 * payout at zero and puts everything below zero into the closing balance),
 * so subtracting it is an ADD-BACK. This is not a subtraction from what the
 * driver received — it is the mechanical reconciliation of why the lines
 * above it (which sum to the UNFLOORED balance) land on a floored
 * `Net payout` that can never go negative.
 */
export function driverEarningsReconciliationLines(
  statement: LatestSettlementStatement
): DriverEarningsReconciliationLine[] {
  const {
    earningCents,
    recurringCents,
    deductionsCents,
    previousBalanceCents,
    closingBalanceCents,
    payoutCents,
  } = statement.moneySummary;
  const deductionsTotalCents = recurringCents + deductionsCents;

  const lines: DriverEarningsReconciliationLine[] = [
    { id: 'trip-pay', label: 'Earnings', amountCents: earningCents, negative: false },
  ];
  if (deductionsTotalCents > 0) {
    lines.push({
      id: 'deductions',
      label: 'Deductions',
      amountCents: deductionsTotalCents,
      negative: true,
    });
  }
  if (previousBalanceCents !== 0) {
    lines.push({
      id: 'prior-balance',
      label: 'Prior balance',
      amountCents: Math.abs(previousBalanceCents),
      negative: previousBalanceCents < 0,
    });
  }
  lines.push({
    id: 'net-payout',
    label: 'Net payout',
    amountCents: payoutCents,
    negative: false,
  });
  if (closingBalanceCents !== 0) {
    lines.push({
      id: 'carried-forward',
      label: 'Carried forward',
      amountCents: Math.abs(closingBalanceCents),
      // closingBalanceCents is never positive by construction (see the
      // doc comment above); this branch only exists so a positive value —
      // which would mean the driver is owed MORE next period, the opposite
      // of "carried forward" as debt — still foots and never silently
      // mislabels its sign.
      negative: closingBalanceCents > 0,
    });
  }
  return lines;
}

/**
 * DEMO-ONLY earnings fixture for the demo driver role (Marcus Reed,
 * `driver@signal-lane.demo` — see `domain/fixtures.ts#demoProfile`). A
 * plausible finalized-and-paid statement so the screenshot gate can see the
 * money-first composition in demo mode, which otherwise never reaches this
 * screen's real data (the live query is `enabled: !isDemo`).
 *
 * Every money field is a plain integer cent count matching
 * `latestSettlementResponseSchema`'s own inferred shape — `Number.isSafeInteger`
 * pinned per field in `driver-earnings-contract.test.ts`, never a Float.
 *
 * FIXED (Phase 2 fix round, F1): a fixture is not exempt from the server's
 * own settlement invariants (`finance-reconciliation.test.ts:283-285`) —
 * `sum(trips[].netCents) === earningCents` (P3 correction below) and
 * `earningCents − recurringCents − deductionsCents === netPayCents`.
 *
 * FIXED AGAIN (panel round-2, P3): the fix above still left `loadGrossCents`
 * (285,000) equal to `earningCents` (285,000) — a driver keeping 100% of
 * every load's gross, which is not a realistic contract split and hid the
 * exact bug P1 fixed (the reconciliation's `Trip pay` line used to read
 * `loadGrossCents`; on this degenerate fixture that number happened to equal
 * `earningCents`, so nothing here would have failed a test that checked the
 * WRONG field). This fixture now carries a realistic 20% company cut:
 * `loadGrossCents` stays $2,850.00 (what the broker paid across the three
 * trips) while `earningCents` — and each trip's own `netCents`, 80% of its
 * un-cut share — is $2,280.00. The $615.00 deductions+recurring gap is
 * unchanged, landing on a $1,665.00 payout with a zero balance.
 * `driver-earnings-contract.test.ts` cross-foots all of it.
 */
export function driverEarningsFixtureStatement(): LatestSettlementStatement {
  return {
    id: 'demo-settlement-1',
    status: 'Paid',
    meta: {
      statementNumber: 42,
      payrollId: 'PR-2026-33',
      workPeriodLabel: 'Aug 11 – Aug 17',
      totalTrips: 3,
      totalMiles: 0,
      milesCoverageLabel: 'No direct-load mileage on this statement',
    },
    moneySummary: {
      carryAware: false,
      loadGrossCents: 285_000,
      earningCents: 228_000,
      recurringCents: 45_000,
      deductionsCents: 16_500,
      codCollectedCents: 0,
      netPayCents: 166_500,
      previousBalanceCents: 0,
      closingBalanceCents: 0,
      payoutCents: 166_500,
    },
    trips: [],
    tripRows: [
      {
        tripId: 'demo-trip-1',
        tripNumber: 'T-10482',
        completedAt: '2026-08-13T18:00:00.000Z',
        grossCents: 105_000,
        driverEarningCents: 84_000,
        contributionCents: 21_000,
        payBasisLabel: '80% of Trip gross',
        pickupCount: 1,
        deliveryCount: 1,
        brokerCount: 1,
        loads: [{ loadId: 'demo-load-1', loadNumber: 'BC-10482', customerName: 'Manheim' }],
      },
      {
        tripId: 'demo-trip-2',
        tripNumber: 'T-10490',
        completedAt: '2026-08-15T18:00:00.000Z',
        grossCents: 98_000,
        driverEarningCents: 78_400,
        contributionCents: 19_600,
        payBasisLabel: '80% of Trip gross',
        pickupCount: 2,
        deliveryCount: 2,
        brokerCount: 2,
        loads: [{ loadId: 'demo-load-2', loadNumber: 'BC-10490', customerName: 'ACV' }],
      },
      {
        tripId: 'demo-trip-3',
        tripNumber: 'T-10501',
        completedAt: '2026-08-17T18:00:00.000Z',
        grossCents: 82_000,
        driverEarningCents: 65_600,
        contributionCents: 16_400,
        payBasisLabel: '80% of Trip gross',
        pickupCount: 1,
        deliveryCount: 1,
        brokerCount: 1,
        loads: [{ loadId: 'demo-load-3', loadNumber: 'BC-10501', customerName: 'Dealer' }],
      },
    ],
    deductions: [],
    recurring: [],
    codCollected: [],
    codPolicyLabel: '',
  };
}

/**
 * The ONE place demo/role decides whether the fixture is reachable — pure,
 * so the screen's own gating (`enabled: !isDemo` on the live query) has a
 * matching, independently-testable statement: a real session (`isDemo`
 * false) NEVER receives the fixture, whatever role is passed, and a demo
 * session only receives it for the driver role the fixture was written for.
 */
export function driverEarningsFixtureFor(
  isDemo: boolean,
  role: AppRole
): LatestSettlementStatement | null {
  if (!isDemo) return null;
  if (role !== 'driver') return null;
  return driverEarningsFixtureStatement();
}
