/**
 * Phase S stage 3 — the driver settlement STATEMENT, rendered as a printable
 * financial document (screen + print-to-PDF are the SAME artifact; the print
 * rules live in globals.css under @media print, keyed off .print-document).
 *
 * Pure presentational: takes a fully-assembled StatementVM (see
 * src/lib/statement.ts — the ONE payout truth via computePayable) and renders
 * it. No fetching, no money math here — every money value arrives as integer
 * cents and renders through formatUSD (never /100 inline); every date arrives
 * as a "YYYY-MM-DD" string and renders through formatDateUTC. Empty sections
 * (no trips-with-deductions, no recurring) are omitted entirely.
 *
 * Reproduces the reference statement anatomy (see the Phase S section of
 * ~/.claude/plans/ui-ux-remediation.md): three-column header (driver identity /
 * company / YTD) → meta strip → money summary rail → Trip cards → Direct Loads → Other
 * Deductions table (plan-backed only) → Recurring Deductions table. Typography
 * is denser than app chrome — this is a document, not a dashboard — but stays
 * fully tokenized (bg-background, border-border, text-foreground/muted) so it
 * inherits dark mode on screen and inverts cleanly for print.
 */
import * as React from "react";

import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import { loadsFooterTotals, type StatementVM } from "@/lib/statement";
import { StatementTripSection } from "@/components/statement-trip-section";

// ─── small shared bits ───────────────────────────────────────────────────────

/** Right-aligned money cell — tabular-nums so columns line up to the digit. */
function Money({
  cents,
  className,
}: {
  cents: number;
  className?: string;
}) {
  return (
    <span className={cn("tabular-nums", className)}>{formatUSD(cents)}</span>
  );
}

/** An em-dash placeholder for an absent value (no miles / no rate). */
const DASH = "—";

/** A labelled cell in the header identity / company blocks. */
function Line({ children }: { children: React.ReactNode }) {
  return <div className="text-[13px] leading-5 text-foreground">{children}</div>;
}

function Muted({ children }: { children: React.ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

// ─── header ───────────────────────────────────────────────────────────────────

function HeaderBlock({ vm }: { vm: StatementVM }) {
  const { driver, company, ytd } = vm.header;
  return (
    <header className="grid grid-cols-1 gap-6 border-b border-border pb-6 sm:grid-cols-3 break-inside-avoid">
      {/* Driver identity */}
      <div className="flex flex-col gap-0.5">
        <div className="text-base font-semibold text-foreground">{driver.name}</div>
        {driver.address && <Line>{driver.address}</Line>}
        <Line>{driver.type}</Line>
        {driver.unitNumber && (
          <div className="mt-1 inline-flex w-fit items-center rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground">
            Truck {driver.unitNumber}
          </div>
        )}
      </div>

      {/* Company */}
      <div className="flex items-start gap-3 sm:justify-center sm:text-center">
        {company.logoUrl && (
          // Signed/public storage read URL assembled server-side; the private
          // logoKey never reaches this document VM.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={company.logoUrl}
            alt={`${company.name} logo`}
            className="h-12 w-12 shrink-0 object-contain"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
          />
        )}
        <div className="flex flex-col gap-0.5">
          <div className="text-base font-semibold text-foreground">{company.name}</div>
          {company.address && <Line>{company.address}</Line>}
          {company.phone && <Line>{company.phone}</Line>}
          {(company.usDot || company.mcNumber) && (
            <Line>
              {company.usDot && <Muted>USDOT {company.usDot}</Muted>}
              {company.usDot && company.mcNumber && <Muted> · </Muted>}
              {company.mcNumber && <Muted>MC {company.mcNumber}</Muted>}
            </Line>
          )}
        </div>
      </div>

      {/* YTD */}
      <div className="flex flex-col gap-1 sm:items-end sm:text-right">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Year to date
        </div>
        <div className="flex w-full items-baseline justify-between gap-4 sm:w-auto sm:gap-8">
          <Muted>YTD Gross</Muted>
          <Money cents={ytd.grossCents} className="font-medium text-foreground" />
        </div>
        <div className="flex w-full items-baseline justify-between gap-4 sm:w-auto sm:gap-8">
          <Muted>YTD Payout</Muted>
          <Money cents={ytd.payoutCents} className="font-medium text-foreground" />
        </div>
        <div className="flex w-full items-baseline justify-between gap-4 sm:w-auto sm:gap-8">
          <Muted>YTD Net Pay</Muted>
          <Money cents={ytd.netPayCents} className="font-medium text-foreground" />
        </div>
      </div>
    </header>
  );
}

// ─── meta strip ────────────────────────────────────────────────────────────────

function MetaItem({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <span className="text-[13px] font-medium text-foreground tabular-nums">{value}</span>
    </div>
  );
}

function MetaStrip({ vm }: { vm: StatementVM }) {
  const { meta } = vm;
  const partial = vm.trips.length > 0 && !meta.milesCoverageLabel.startsWith(`${vm.trips.length} of`);
  return (
    <section className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-border py-5 sm:grid-cols-3 lg:grid-cols-6 break-inside-avoid">
      <MetaItem label="Statement #" value={meta.statementNumber ?? DASH} />
      <MetaItem label="Payroll ID" value={meta.payrollId ?? DASH} />
      <MetaItem label="Work Period" value={meta.workPeriodLabel} />
      <MetaItem label="Trips / Direct Loads" value={`${meta.totalTrips} / ${vm.trips.length}`} />
      <MetaItem label="Total Vehicles" value={meta.totalVehicles} />
      <MetaItem
        label="Total Miles"
        value={
          <span>
            {meta.totalMiles.toLocaleString("en-US")}
            {partial && (
              <span className="ml-1 block text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                {meta.milesCoverageLabel}
              </span>
            )}
          </span>
        }
      />
    </section>
  );
}

// ─── money summary rail ─────────────────────────────────────────────────────────

function SummaryRow({
  label,
  cents,
  tone,
  bold,
}: {
  label: string;
  cents: number;
  tone?: "danger";
  bold?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-6 py-1.5",
        bold && "border-t border-border pt-3 mt-1"
      )}
    >
      <span
        className={cn(
          "text-[13px]",
          bold ? "font-semibold text-foreground" : "text-muted-foreground",
          tone === "danger" && "text-danger"
        )}
      >
        {label}
      </span>
      <Money
        cents={cents}
        className={cn(
          bold ? "text-base font-bold text-foreground" : "text-[13px] font-medium text-foreground",
          tone === "danger" && "text-danger"
        )}
      />
    </div>
  );
}

function MoneySummary({ vm }: { vm: StatementVM }) {
  const s = vm.moneySummary;
  return (
    <section className="border-b border-border py-5 break-inside-avoid">
      <div className="ml-auto max-w-sm">
        <SummaryRow label="Total Gross" cents={s.loadGrossCents} />
        <SummaryRow label="Earning" cents={s.earningCents} />
        {s.otherEarningsCents > 0 && (
          <SummaryRow label="Other Earnings (incl. above)" cents={s.otherEarningsCents} />
        )}
        {s.codCollectedCents > 0 && (
          <SummaryRow label="COD Collected by Driver" cents={s.codCollectedCents} tone="danger" />
        )}
        {s.recurringCents > 0 && (
          <SummaryRow label="Recurring" cents={s.recurringCents} tone="danger" />
        )}
        {s.deductionsCents > 0 && (
          <SummaryRow label="Deductions" cents={s.deductionsCents} tone="danger" />
        )}
        <SummaryRow label="Net Pay" cents={s.netPayCents} />
        {s.carryAware && <SummaryRow label="Previous Balance" cents={s.previousBalanceCents} />}
        <SummaryRow label="Payout" cents={s.payoutCents} bold />
        {s.carryAware && <SummaryRow label="Closing Balance" cents={s.closingBalanceCents} />}
      </div>
    </section>
  );
}

// ─── COD collected by driver ──────────────────────────────────────────────────

function CodCollectedTable({ vm }: { vm: StatementVM }) {
  if (vm.codCollected.length === 0) return null;
  return (
    <section className="py-5 break-inside-avoid">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <SectionTitle>COD Collected by Driver</SectionTitle>
        <span className="text-xs text-muted-foreground">COD policy: {vm.codPolicyLabel}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-y border-border bg-muted/30">
              <Th>Load</Th>
              <Th>Delivered</Th>
              <Th>Method</Th>
              <Th>Applied Policy</Th>
              <Th align="right">Recovered</Th>
            </tr>
          </thead>
          <tbody>
            {vm.codCollected.map((line) => (
              <tr key={line.loadId} className="border-b border-border break-inside-avoid">
                <Td>{line.loadNumber ?? line.loadId}</Td>
                <Td>{line.deliveryDate ? formatDateUTC(line.deliveryDate) : DASH}</Td>
                <Td>{line.paymentMethod}</Td>
                <Td>{line.policyLabel}</Td>
                <Td align="right"><Money cents={line.amountCents} className="text-danger" /></Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── table shell (semantic, print-friendly — NOT the scroll-wrapped kit Table) ──

function Th({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className={cn(
        "px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground",
        align === "right" ? "text-right" : "text-left"
      )}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  align = "left",
  className,
}: {
  children: React.ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <td
      className={cn(
        "px-3 py-2.5 align-top text-[13px] text-foreground",
        align === "right" ? "text-right tabular-nums" : "text-left",
        className
      )}
    >
      {children}
    </td>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </h2>
  );
}

// ─── direct loads table ─────────────────────────────────────────────────────────

function DirectLoadsTable({ vm }: { vm: StatementVM }) {
  const trips = vm.trips;
  const { totalGrossCents: totalGross, totalNetCents: totalNet, totalMiles } = loadsFooterTotals(trips);

  return (
    <section className="py-5">
      <SectionTitle>Direct Loads</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-y border-border bg-muted/30">
              <Th>Load</Th>
              <Th>Origin</Th>
              <Th>Destination</Th>
              <Th align="right">Miles</Th>
              <Th align="right">Gross</Th>
              <Th>Contract</Th>
              <Th align="right">Net</Th>
            </tr>
          </thead>
          <tbody>
            {trips.map((t) => (
              <tr key={t.loadId} className="border-b border-border break-inside-avoid">
                <Td>
                  <span className="font-medium">{t.loadNumber ?? t.loadId}</span>
                  {t.vehicles.length > 0 && (
                    <div className="mt-1.5 space-y-1 border-l-2 border-border pl-2">
                      {t.vehicles.map((vehicle, index) => (
                        <div
                          key={`${t.loadId}-${vehicle.position}-${index}`}
                          className="text-[11px] leading-4 text-muted-foreground"
                        >
                          {vehicle.identityLabel}
                        </div>
                      ))}
                    </div>
                  )}
                </Td>
                <Td>
                  <div>{t.origin}</div>
                  {t.pickupDate && (
                    <div className="text-xs text-muted-foreground">
                      {formatDateUTC(t.pickupDate, { month: "short", day: "numeric", year: "numeric" })}
                    </div>
                  )}
                </Td>
                <Td>
                  <div>{t.destination}</div>
                  {t.deliveryDate && (
                    <div className="text-xs text-muted-foreground">
                      {formatDateUTC(t.deliveryDate, { month: "short", day: "numeric", year: "numeric" })}
                    </div>
                  )}
                </Td>
                <Td align="right">
                  {t.miles != null ? t.miles.toLocaleString("en-US") : DASH}
                </Td>
                <Td align="right">
                  {t.grossCents > 0 || t.miles != null ? (
                    <div className="flex flex-col items-end">
                      <Money cents={t.grossCents} className="font-medium" />
                      {t.ratePerMileCents != null && (
                        <span className="text-xs text-muted-foreground">
                          {formatUSD(t.ratePerMileCents)}/mi
                        </span>
                      )}
                    </div>
                  ) : (
                    DASH
                  )}
                </Td>
                <Td>
                  {t.contractPercent}% of load gross
                </Td>
                <Td align="right">
                  <Money cents={t.netCents} className="font-medium" />
                </Td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-border font-semibold break-inside-avoid">
              <Td className="font-semibold">Totals</Td>
              <Td>{""}</Td>
              <Td>{""}</Td>
              <Td align="right" className="font-semibold">
                {totalMiles > 0 ? totalMiles.toLocaleString("en-US") : DASH}
              </Td>
              <Td align="right" className="font-semibold">
                <Money cents={totalGross} className="font-semibold" />
              </Td>
              <Td>{""}</Td>
              <Td align="right" className="font-semibold">
                <Money cents={totalNet} className="font-semibold" />
              </Td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

// ─── other earnings (Wave D: escrow releases) ───────────────────────────────────

function OtherEarningsTable({ vm }: { vm: StatementVM }) {
  const rows = vm.otherEarnings;
  if (rows.length === 0) return null;
  return (
    <section className="py-5 break-inside-avoid">
      <SectionTitle>Other Earnings</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-y border-border bg-muted/30">
              <Th>Description</Th>
              <Th align="right">Amount</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.label}-${i}`} className="border-b border-border break-inside-avoid">
                <Td>{r.label}</Td>
                <Td align="right"><Money cents={r.amountCents} className="font-medium" /></Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── other deductions (plans, claims, advances, and manual lines) ───────────────

function DeductionsTable({ vm }: { vm: StatementVM }) {
  const rows = vm.deductions;
  if (rows.length === 0) return null;

  return (
    <section className="py-5 break-inside-avoid">
      <SectionTitle>Other Deductions</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-y border-border bg-muted/30">
              <Th>Description</Th>
              <Th>Type</Th>
              <Th>Date</Th>
              <Th align="right">Total</Th>
              <Th>Split</Th>
              <Th align="right">This Statement</Th>
              <Th align="right">Remaining Balance</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d, i) => (
              <tr key={`${d.label}-${i}`} className="border-b border-border break-inside-avoid">
                <Td>{d.label}</Td>
                <Td>
                  {d.typeLabel && (
                    <span className="inline-flex rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-foreground">
                      {d.typeLabel}
                    </span>
                  )}
                </Td>
                <Td>
                  {d.date
                    ? formatDateUTC(d.date, { month: "short", day: "numeric", year: "numeric" })
                    : DASH}
                </Td>
                <Td align="right">
                  {d.totalCents == null ? DASH : <Money cents={d.totalCents} />}
                </Td>
                <Td>
                  {d.splitLabel && (
                    <span className="font-medium text-foreground">{d.splitLabel}</span>
                  )}
                </Td>
                <Td align="right">
                  <Money cents={d.thisStatementCents} className="text-danger" />
                </Td>
                <Td align="right">
                  {d.remainingCents == null ? DASH : <Money cents={d.remainingCents} className="font-medium" />}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── recurring deductions ───────────────────────────────────────────────────────

function RecurringTable({ vm }: { vm: StatementVM }) {
  const rows = vm.recurring;
  if (rows.length === 0) return null;

  return (
    <section className="py-5 break-inside-avoid">
      <SectionTitle>Recurring Deductions</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-y border-border bg-muted/30">
              <Th>Description</Th>
              <Th>Operation Days</Th>
              <Th>Decomposition</Th>
              <Th align="right">Charge</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.label}-${i}`} className="border-b border-border break-inside-avoid">
                <Td>
                  <div className={r.waived ? "line-through text-muted-foreground" : undefined}>{r.label}</div>
                  <span className="mt-1 inline-flex rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-foreground">
                    {r.categoryLabel}
                  </span>
                </Td>
                <Td>{r.operationDays}</Td>
                <Td>
                  <span className={r.waived ? "text-xs text-muted-foreground line-through" : "text-xs text-muted-foreground"}>
                    {r.decompositionLabel}
                  </span>
                  {r.waived && <span className="ml-2 text-xs font-medium text-success">Waived · {r.waivedReason}</span>}
                </Td>
                <Td align="right">
                  {r.waived ? (
                    <span><Money cents={r.amountCents} className="line-through text-muted-foreground" /> <Money cents={0} /></span>
                  ) : (
                    <Money cents={r.appliedAmountCents} className="text-danger" />
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── document root ──────────────────────────────────────────────────────────────

export function StatementDocument({ vm }: { vm: StatementVM }) {
  return (
    <article className="print-document mx-auto max-w-3xl bg-background px-8 py-8 text-foreground">
      <HeaderBlock vm={vm} />
      <MetaStrip vm={vm} />
      <MoneySummary vm={vm} />
      <StatementTripSection rows={vm.tripRows} />
      {vm.trips.length > 0 && <DirectLoadsTable vm={vm} />}
      <OtherEarningsTable vm={vm} />
      <CodCollectedTable vm={vm} />
      <DeductionsTable vm={vm} />
      <RecurringTable vm={vm} />
    </article>
  );
}

export default StatementDocument;
