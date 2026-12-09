import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";

/**
 * Row-level report runner — extracted from POST /api/reports/run (P5) so the
 * report EMAIL route can run the IDENTICAL query/serialization instead of a
 * drift-prone copy. Route files may only export HTTP handlers, so sharing
 * means living here. Behavior is byte-identical to the pre-extraction route:
 * same where-builder, same select, same ROW_CAP+1 truncation detection, same
 * ISO serialization the field-registry accessors read.
 *
 * Callers hold the org session; every read runs inside withOrg (RLS GUC set).
 */
import { withOrg } from "@/lib/with-org";
import type { ReportRow } from "@/lib/report-fields";
import { contributionCents, MoneyError } from "@/lib/money";

// Cap the result set: a report is for review/export, not a full-table dump that
// could blow memory at the 6k+-order scale. The client is told when it's capped.
// (ROW-LEVEL mode only — summary mode SUMs in SQL over the FULL matched set and
// is NEVER row-capped; it has its own GROUP_CAP guard on the number of groups.)
export const REPORT_ROW_CAP = 5000;

/** The validated filter shape (the routes' zod schemas produce this). */
export interface ReportRunFilters {
  createdFrom?: string | null;
  createdTo?: string | null;
  deliveredFrom?: string | null;
  deliveredTo?: string | null;
  status?: string[] | null;
  driverId?: string | null;
  invoiceStatus?: string[] | null;
  tripId?: string | null;
}

/** Build the Prisma `where` from filters (all tenant-scoped by withOrg). A date
 *  range on createdAt/deliveryDate; status/invoiceStatus as `in` sets; driverId. */
export function buildReportWhere(orgId: string, f: ReportRunFilters) {
  const where: Record<string, unknown> = { orgId };
  const created: Record<string, Date> = {};
  if (f.createdFrom) created.gte = new Date(`${f.createdFrom}T00:00:00.000Z`);
  if (f.createdTo) created.lte = new Date(`${f.createdTo}T23:59:59.999Z`);
  if (Object.keys(created).length) where.createdAt = created;

  const delivered: Record<string, Date> = {};
  if (f.deliveredFrom) delivered.gte = new Date(`${f.deliveredFrom}T00:00:00.000Z`);
  if (f.deliveredTo) delivered.lte = new Date(`${f.deliveredTo}T23:59:59.999Z`);
  if (Object.keys(delivered).length) where.deliveryDate = delivered;

  if (f.status && f.status.length) where.status = { in: f.status };
  if (f.driverId) where.driverId = f.driverId;
  if (f.invoiceStatus && f.invoiceStatus.length) {
    where.order = { is: { financials: { is: { invoiceStatus: { in: f.invoiceStatus } } } } };
  }
  if (f.tripId) {
    // C-6 pointer scope: tripId is client-supplied. Match only one active
    // same-tenant membership and re-scope the Trip relation itself as defense
    // in depth. The composite FKs + withOrg/RLS remain the structural floor.
    where.tripLoads = {
      some: {
        orgId,
        tripId: f.tripId,
        removedAt: null,
        trip: { is: { id: f.tripId, orgId } },
      },
    };
  }
  return where;
}

/** The exact Prisma `select` shape runRowReport's query returns per load — kept
 *  as its own type so toReportRow (the pure row-builder) is unit-testable
 *  without a live DB (no withOrg/Prisma import needed to construct a fixture). */
export interface RawReportLoad {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string | null;
  destination: string | null;
  vehicleInfo: string | null;
  vin: string | null;
  vehicleCount: number | null;
  pickupDate: Date | null;
  deliveryDate: Date | null;
  createdAt: Date;
  paymentTerms: string | null;
  paymentMethod: string;
  customerName: string | null;
  driver: { name: string | null } | null;
  customer: { name: string | null; mcNumber: string | null; email: string | null; phone: string | null } | null;
  financials: {
    grossRate: number | null;
    driverPay: number | null;
    netProfit: number | null;
    invoiceStatus: string | null;
    invoiceNumber: string | null;
    dueDate: Date | null;
    paidDate: Date | null;
  } | null;
  compensation: {
    allocatedGrossCents: number;
    driverPayCents: number;
    netProfitCents: number;
    allocationStatus: string;
  } | null;
  order: {
    externalOrderId: string | null;
    financials: {
      invoiceStatus: string | null;
      invoiceNumber: string | null;
      dueDate: Date | null;
      paidDate: Date | null;
    } | null;
  } | null;
  assignedVehicles: { vehicleInfo: string | null; rawVin: string | null }[];
  /** Load-grain cash report carrying its OWN Trip scope (null = Direct work). */
  codCollection: { amountCents: number; tripId: string | null } | null;
  /** Degrade path ONLY (never set by the query): this row already failed money
   *  validation once, so an unusable COD amount becomes the explicit
   *  "reported, amount unverified" state instead of throwing again. The report
   *  itself is preserved — dropping it would assert the driver never reported. */
  codAmountUnverified?: boolean;
  _count: {
    inspections: number;
    documents: number;
    operationsExceptions: number;
  };
  tripLoads: Array<{
    movements: Array<{ status: string }>;
    trip: {
      id: string;
      tripNumber: string;
      status: string;
      driver: { name: string | null } | null;
      truck: { unitNumber: string } | null;
      trailer: { unitNumber: string } | null;
      plannedMiles: number | null;
      actualMiles: number | null;
      _count: { stops: number; tripLoads: number; movements: number };
      compensations: Array<{
        grossBasisCents: number;
        driverPayCents: number;
        contributionCents: number;
      }>;
    };
  }>;
}

function reportTripContext(l: RawReportLoad): ReportRow["trip"] {
  if (l.tripLoads.length === 0) return null;
  if (l.tripLoads.length > 1) {
    throw new Error(`Report Load ${l.id} belongs to more than one active Trip`);
  }
  const trip = l.tripLoads[0].trip;
  if (trip.compensations.length > 1) {
    throw new Error(`Report Trip ${trip.id} has more than one Confirmed compensation`);
  }
  const compensation = trip.compensations[0] ?? null;
  if (
    compensation &&
    contributionCents(compensation.grossBasisCents, compensation.driverPayCents) !==
      compensation.contributionCents
  ) {
    throw new MoneyError(`Report Trip ${trip.id} compensation does not reconcile`);
  }
  return {
    id: trip.id,
    number: trip.tripNumber,
    status: trip.status,
    driverName: trip.driver?.name ?? null,
    truck: trip.truck?.unitNumber ?? null,
    trailer: trip.trailer?.unitNumber ?? null,
    plannedMiles: trip.plannedMiles,
    actualMiles: trip.actualMiles,
    stopCount: trip._count.stops,
    loadCount: trip._count.tripLoads,
    vehicleCount: trip._count.movements,
    grossCents: compensation?.grossBasisCents ?? null,
    payCents: compensation?.driverPayCents ?? null,
    contributionCents: compensation?.contributionCents ?? null,
  };
}

/** ONE spelling of "is this COD amount usable money?", so the validating read
 *  and the degrade path can never disagree about which reports are broken. */
function codAmountIsValid(amountCents: number): boolean {
  return Number.isSafeInteger(amountCents) && amountCents >= 0;
}

function reportTripEvidence(
  l: RawReportLoad,
  trip: ReportRow["trip"]
): ReportRow["tripEvidence"] {
  if (!trip) return null;
  const membership = l.tripLoads[0];
  // A CodCollection is Load-grain and carries its own delivery authority
  // (tripId/stopId/movementId, or all-null for Direct work). Reading it without
  // that scope printed Trip A's cash — or Direct cash — as Trip B's collection
  // the moment a Load was removed and re-added elsewhere. Scope it to the Trip
  // this report is about; anything else is declared as collected OUTSIDE it.
  const codReport = l.codCollection ?? null;
  const codOnThisTrip = codReport != null && codReport.tripId === trip.id;
  const codAmountBroken = codOnThisTrip && !codAmountIsValid(codReport.amountCents);
  // A broken amount is a money-boundary failure: fail LOUD by default. Only the
  // degrade path (toReportRowResilient, which already caught that failure once)
  // asks for the unverified state instead — and it must not erase the fact that
  // a driver DID report, which would accuse the driver of never reporting and
  // skew the closeout counters.
  if (codAmountBroken && !l.codAmountUnverified) {
    throw new MoneyError(`Report Load ${l.id} has invalid COD evidence money`);
  }
  const codReportedCents = codOnThisTrip && !codAmountBroken ? codReport.amountCents : null;
  return {
    movementCount: membership.movements.length,
    deliveredMovementCount: membership.movements.filter(
      (movement) => movement.status === "Delivered"
    ).length,
    completedInspectionCount: l._count.inspections,
    documentCount: l._count.documents,
    openExceptionCount: l._count.operationsExceptions,
    codRequired: isDriverCollectionMethod(l.paymentMethod),
    codReportedCents,
    codOutsideTrip: codReport != null && !codOnThisTrip,
    codAmountUnverified: codAmountBroken,
  };
}

/**
 * Pure row-builder: one joined Load → the flat ReportRow the field registry
 * reads. Money grain mirrors report-aggregate.ts's SQL CASE (same rule, two
 * engines): prefer the per-Load Confirmed LoadCompensation (canonical after
 * P6 — never repeats one Order gross across split Loads); fall back to the
 * legacy per-Load Financials for any Load not yet carrying a Confirmed comp.
 * AR fields (invoiceStatus/dueDate/paidDate) are Order-level — every Load
 * under a split Order shares the ONE OrderFinancials row, falling back to the
 * legacy per-Load Financials only when there is no Order at all.
 */
export function toReportRow(l: RawReportLoad): ReportRow {
  const assignedVehicles = l.assignedVehicles ?? [];
  const canonicalComp = l.compensation?.allocationStatus === "Confirmed" ? l.compensation : null;
  const ar = l.order?.financials ?? l.financials;
  const trip = reportTripContext(l);
  const tripEvidence = reportTripEvidence(l, trip);
  return {
    id: l.id, loadNumber: l.order?.externalOrderId ?? l.loadNumber, status: l.status, origin: l.origin,
    destination: l.destination,
    vehicleInfo: assignedVehicles.map((vehicle) => vehicle.vehicleInfo).filter(Boolean).join(" · ") || l.vehicleInfo,
    vin: assignedVehicles.map((vehicle) => vehicle.rawVin).filter(Boolean).join(" · ") || l.vin,
    vehicleCount: assignedVehicles.length || l.vehicleCount, pickupDate: l.pickupDate?.toISOString() ?? null,
    deliveryDate: l.deliveryDate?.toISOString() ?? null, createdAt: l.createdAt.toISOString(),
    paymentTerms: l.paymentTerms, customerName: l.customerName,
    driver: l.driver ? { name: l.driver.name } : null,
    customer: l.customer
      ? { name: l.customer.name, mcNumber: l.customer.mcNumber, email: l.customer.email, phone: l.customer.phone }
      : null,
    trip,
    tripEvidence,
    financials: canonicalComp || ar
      ? {
          grossRate: canonicalComp?.allocatedGrossCents ?? l.financials?.grossRate ?? null,
          // Provenance travels WITH the number. The Trip summary refuses money
          // that is not Confirmed, so a row quoting the legacy fallback must
          // declare it — otherwise one artifact carries two gross vocabularies
          // ("Not confirmed" overall, real dollars per row) and neither the
          // screen, the print sheet, nor the CSV can be reconciled.
          grossRateBasis: canonicalComp
            ? "confirmed" as const
            : l.financials?.grossRate != null
              ? "legacy" as const
              : null,
          // A Trip has one authoritative TripCompensation. Never repeat the
          // legacy Load pay/net on each child row; Trip pay/contribution fields
          // above carry the real grain and intentionally repeat with Trip id.
          driverPay: trip ? null : canonicalComp?.driverPayCents ?? l.financials?.driverPay ?? null,
          netProfit: trip ? null : canonicalComp?.netProfitCents ?? l.financials?.netProfit ?? null,
          invoiceStatus: ar?.invoiceStatus ?? null,
          invoiceNumber: ar?.invoiceNumber ?? null,
          dueDate: ar?.dueDate?.toISOString() ?? null,
          paidDate: ar?.paidDate?.toISOString() ?? null,
        }
      : null,
  };
}

/**
 * Strip every money INPUT from a raw Load so `toReportRow` cannot raise a
 * MoneyError: identity, route, dates and evidence counts survive; each money
 * cell degrades to the explicit null the Trip surfaces already render as
 * "Not confirmed" / "—". Never a zero — an unverifiable amount is unknown.
 *
 * The COD report is deliberately NOT dropped. Deleting it would make the row
 * say "no driver collection report exists" — an accusation, not a refusal —
 * and would quietly shrink the closeout's reported/required counters. The
 * report's EXISTENCE survives; only an unusable amount becomes unverified.
 */
function withoutMoney(l: RawReportLoad): RawReportLoad {
  return {
    ...l,
    financials: l.financials
      ? { ...l.financials, grossRate: null, driverPay: null, netProfit: null }
      : null,
    compensation: null,
    codAmountUnverified: true,
    tripLoads: l.tripLoads.map((membership) => ({
      ...membership,
      trip: { ...membership.trip, compensations: [] },
    })),
  };
}

/** Blank the Trip-grain money on a row while keeping its Trip identity. */
function withTripMoneyUnknown(row: ReportRow): ReportRow {
  if (!row.trip) return row;
  return {
    ...row,
    trip: { ...row.trip, grossCents: null, payCents: null, contributionCents: null },
  };
}

/**
 * ONE money vocabulary per artifact (fail closed).
 *
 * Trip money is Trip-grain and repeats on every child row. Degrading only the
 * row that failed left its siblings quoting real Trip dollars while the failed
 * row said "Not confirmed" — the same two-vocabularies-in-one-report defect
 * this work exists to close, just moved into the recovery path. So once ANY row
 * of a Trip degrades, that Trip's money reads unknown on EVERY row of the
 * artifact, with the notice saying why. Direct (Trip-less) rows are per-Load
 * grain and are unaffected by a sibling's failure.
 */
export function harmonizeDegradedTripMoney(
  built: ReadonlyArray<{ row: ReportRow; notice: string | null }>
): { rows: ReportRow[]; notices: string[] } {
  const degradedTripIds = new Set<string>();
  const noticeSet = new Set<string>();
  for (const { row, notice } of built) {
    if (!notice) continue;
    // One corrupt Trip compensation repeats on every child row — report the
    // distinct reasons, not one line per Load.
    noticeSet.add(notice);
    if (row.trip) degradedTripIds.add(row.trip.id);
  }
  const rows = built.map(({ row }) =>
    row.trip && degradedTripIds.has(row.trip.id) ? withTripMoneyUnknown(row) : row
  );
  return { rows, notices: [...noticeSet] };
}

/**
 * Row-builder that degrades instead of failing the whole report surface.
 *
 * `toReportRow` fails CLOSED on a money invariant (a TripCompensation that does
 * not reconcile, corrupt COD cents), which is right for the pure unit — but an
 * uncaught MoneyError inside one row used to 500 the entire report, so a single
 * bad Load hid every good one. A money failure now degrades THAT row's money to
 * the explicit-null vocabulary and returns the reason as a notice the caller
 * surfaces. Structural defects (a Load on two active Trips) are NOT money
 * problems and still throw — the caller answers 500 and captures them.
 */
export function toReportRowResilient(
  l: RawReportLoad
): { row: ReportRow; notice: string | null } {
  try {
    return { row: toReportRow(l), notice: null };
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error;
    return { row: toReportRow(withoutMoney(l)), notice: error.message };
  }
}

/** Run the row-level report: one governed query over the org's loads (joined to
 *  financials/driver/customer), serialized to the flat ReportRow shape.
 *  `notices` names every row whose money failed validation and is therefore
 *  shown as unknown rather than guessed. */
export async function runRowReport(
  orgId: string,
  filters: ReportRunFilters
): Promise<{ rows: ReportRow[]; truncated: boolean; notices: string[] }> {
  const where = buildReportWhere(orgId, filters);

  const loads = await withOrg(orgId, (tx) =>
    tx.load.findMany({
      where,
      orderBy: { createdAt: "desc" }, // stable default; client re-sorts the chosen column
      take: REPORT_ROW_CAP + 1, // +1 to detect truncation
      select: {
        id: true, loadNumber: true, status: true, origin: true, destination: true,
        vehicleInfo: true, vin: true, vehicleCount: true, pickupDate: true,
        deliveryDate: true, createdAt: true, paymentTerms: true, paymentMethod: true, customerName: true,
        driver: { select: { name: true } },
        customer: { select: { name: true, mcNumber: true, email: true, phone: true } },
        financials: {
          select: {
            grossRate: true, driverPay: true, netProfit: true, invoiceStatus: true,
            invoiceNumber: true, dueDate: true, paidDate: true,
          },
        },
        compensation: {
          select: {
            allocatedGrossCents: true,
            driverPayCents: true,
            netProfitCents: true,
            allocationStatus: true,
          },
        },
        order: {
          select: {
            externalOrderId: true,
            financials: {
              select: {
                invoiceStatus: true,
                invoiceNumber: true,
                dueDate: true,
                paidDate: true,
              },
            },
          },
        },
        assignedVehicles: {
          where: { voidedAt: null },
          orderBy: { position: "asc" },
          select: { vehicleInfo: true, rawVin: true },
        },
        // tripId is load-bearing, not decoration: it is what separates THIS
        // Trip's collected cash from cash collected on another Trip / Direct.
        codCollection: { select: { amountCents: true, tripId: true } },
        _count: {
          select: {
            inspections: { where: { status: "Completed" } },
            documents: true,
            operationsExceptions: { where: { status: { in: ["Open", "Acknowledged"] } } },
          },
        },
        tripLoads: {
          // C-17: the top-level where filters exact membership; the selected
          // context must consume the same tripId or a stale/corrupt second
          // membership could label correctly filtered rows with another Trip.
          where: {
            orgId,
            removedAt: null,
            ...(filters.tripId ? { tripId: filters.tripId } : {}),
          },
          take: 2,
          select: {
            movements: {
              where: { removedAt: null },
              orderBy: { createdAt: "asc" },
              select: { status: true },
            },
            trip: {
              select: {
                id: true,
                tripNumber: true,
                status: true,
                driver: { select: { name: true } },
                truck: { select: { unitNumber: true } },
                trailer: { select: { unitNumber: true } },
                plannedMiles: true,
                actualMiles: true,
                _count: {
                  select: {
                    stops: true,
                    tripLoads: { where: { removedAt: null } },
                    movements: { where: { removedAt: null } },
                  },
                },
                compensations: {
                  where: { status: "Confirmed" },
                  orderBy: { confirmedAt: "desc" },
                  take: 2,
                  select: {
                    grossBasisCents: true,
                    driverPayCents: true,
                    contributionCents: true,
                  },
                },
              },
            },
          },
        },
      },
    })
  );

  const truncated = loads.length > REPORT_ROW_CAP;
  const sliced = truncated ? loads.slice(0, REPORT_ROW_CAP) : loads;

  // Serialize dates → ISO so the response is plain JSON the field accessors
  // read. One row whose money fails validation degrades to explicit nulls plus
  // a notice; it never takes the whole report down with it, and its Trip's
  // money then reads unknown on every row so the artifact speaks one language.
  const { rows, notices } = harmonizeDegradedTripMoney(sliced.map(toReportRowResilient));

  return { rows, truncated, notices };
}
