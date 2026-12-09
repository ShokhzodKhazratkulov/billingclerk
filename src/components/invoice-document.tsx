/**
 * Invoice document (Phase 7 #5) — a printable invoice (screen + print-to-PDF are
 * the SAME artifact; print rules live in globals.css @media print, keyed off
 * .print-document, shared with the settlement statement).
 *
 * Pure presentational: takes a fully-assembled InvoiceVM (src/lib/invoice-
 * document.ts) and renders it. No fetching, no money math — every amount arrives
 * as integer cents and renders through formatUSD (never /100 inline); dates
 * arrive as "YYYY-MM-DD" and render through formatDateUTC. Company header +
 * remit-to come from the org's Phase 7 #4 branding; the logo (when set) loads
 * from /api/org/logo. Mirrors statement-document.tsx.
 */
import * as React from "react";

import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import { CopyButton } from "@/components/kit/copy-button";
import type { InvoiceVM } from "@/lib/invoice-document";

const DASH = "—";

function Line({ children }: { children: React.ReactNode }) {
  return <div className="text-[13px] leading-5 text-foreground">{children}</div>;
}

function Muted({ children }: { children: React.ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

function fmtDate(d: string | null): string {
  return d ? formatDateUTC(d) : DASH;
}

export function InvoiceDocument({ vm }: { vm: InvoiceVM }) {
  const { company, billTo, line } = vm;
  const accessorialLines = vm.accessorialLines ?? [];
  return (
    <article className="print-document rounded-lg border border-border bg-background p-8 text-foreground">
      {/* Header: company (left, with logo) / invoice meta (right) */}
      <header className="flex flex-col gap-6 border-b border-border pb-6 sm:flex-row sm:items-start sm:justify-between break-inside-avoid">
        <div className="flex items-start gap-4">
          {company.hasLogo && (
            // Presigned 302 from our own route — next/image can't proxy it.
            // ?v= busts the browser cache when the logo is replaced; onError
            // hides a broken img (e.g. logo cleared between VM build + load) so
            // the header never shows a broken-image icon on a print artifact.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/org/logo${company.logoVersion ? `?v=${encodeURIComponent(company.logoVersion)}` : ""}`}
              alt={`${company.name} logo`}
              className="h-14 w-14 object-contain shrink-0"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          )}
          <div className="flex flex-col gap-0.5">
            <div className="text-lg font-semibold text-foreground">{company.name}</div>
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

        <div className="flex flex-col gap-1 sm:items-end sm:text-right">
          <div className="text-2xl font-bold uppercase tracking-wide text-foreground">Invoice</div>
          <div className="text-[13px] text-foreground">
            <Muted>No.</Muted> <span className="font-medium tabular-nums">{vm.invoiceNumber}</span>
            {vm.invoiceNumber && (
              // print-hide: this is a printable document (screen + print-to-PDF
              // are the same artifact) — the copy affordance is screen-only
              // chrome, never part of the printed page.
              <CopyButton
                value={vm.invoiceNumber}
                label={`Copy invoice number ${vm.invoiceNumber}`}
                className="print-hide ml-1 align-middle"
              />
            )}
          </div>
          <div className="text-[13px] text-foreground">
            <Muted>Date</Muted> <span className="tabular-nums">{fmtDate(vm.invoiceDate)}</span>
          </div>
          <div className="text-[13px] text-foreground">
            <Muted>Due</Muted> <span className="tabular-nums">{fmtDate(vm.dueDate)}</span>
          </div>
          <span className="mt-1 inline-flex w-fit items-center rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground sm:self-end">
            {vm.status}
          </span>
        </div>
      </header>

      {/* Bill-to */}
      <section className="border-b border-border py-5 break-inside-avoid">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          Bill to
        </div>
        <div className="mt-1 text-base font-semibold text-foreground">{billTo.name}</div>
        {billTo.address && <Line>{billTo.address}</Line>}
        {billTo.email && <Line>{billTo.email}</Line>}
      </section>

      {/* Line items — contractual haul line plus approved accessorials. */}
      <section className="py-5">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-border">
              <th className="py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Description
              </th>
              <th className="py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Vehicle
              </th>
              <th className="py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground tabular-nums">
                Pickup
              </th>
              <th className="py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground tabular-nums">
                Delivery
              </th>
              <th className="py-2 text-right text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border">
              <td className="py-3 text-[13px] text-foreground">{line.description}</td>
              <td className="py-3 text-[13px] text-foreground">{line.vehicle ?? DASH}</td>
              <td className="py-3 text-[13px] text-foreground tabular-nums">{fmtDate(line.pickupDate)}</td>
              <td className="py-3 text-[13px] text-foreground tabular-nums">{fmtDate(line.deliveryDate)}</td>
              <td className="py-3 text-right text-[13px] font-medium text-foreground tabular-nums">
                {formatUSD(line.amountCents)}
              </td>
            </tr>
            {accessorialLines.map((accessorial) => (
              <tr className="border-b border-border" key={accessorial.id}>
                <td className="py-3 text-[13px] text-foreground">{accessorial.description}</td>
                <td className="py-3 text-[13px] text-foreground">{accessorial.vehicle ?? DASH}</td>
                <td className="py-3 text-[13px] text-muted-foreground">{DASH}</td>
                <td className="py-3 text-[13px] text-muted-foreground">{DASH}</td>
                <td className="py-3 text-right text-[13px] font-medium text-foreground tabular-nums">
                  {formatUSD(accessorial.amountCents)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4} className="py-3 text-right text-sm font-semibold text-foreground">
                Total due
              </td>
              <td className="py-3 text-right text-base font-bold text-foreground tabular-nums">
                {formatUSD(vm.totalCents)}
              </td>
            </tr>
          </tfoot>
        </table>
      </section>

      {/* ACC-5: the server-derived factor assignment replaces the carrier's
          remit-to block on every screen/print artifact. */}
      {vm.factorAssignment ? (
        <section className="break-inside-avoid border-2 border-foreground p-4">
          {vm.factorAssignment.noaStampDataUri && (
            // Bounded server-resolved content; no R2 key or external URL.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={vm.factorAssignment.noaStampDataUri}
              alt={`${vm.factorAssignment.name} notice of assignment stamp`}
              className="mb-3 max-h-20 max-w-48 object-contain"
            />
          )}
          <div className="text-xs font-bold uppercase tracking-wide text-foreground">
            Notice of Assignment
          </div>
          <div className="mt-1 text-[13px] leading-5 text-foreground">
            This invoice has been assigned to {vm.factorAssignment.name}. Remit payment directly to:
          </div>
          <div className="mt-1 whitespace-pre-line text-[13px] font-semibold leading-5 text-foreground">
            {vm.factorAssignment.name}
            {vm.factorAssignment.remitToAddress ? `\n${vm.factorAssignment.remitToAddress}` : ""}
            {vm.factorAssignment.contactEmail ? `\n${vm.factorAssignment.contactEmail}` : ""}
            {vm.factorAssignment.contactPhone ? `\n${vm.factorAssignment.contactPhone}` : ""}
          </div>
        </section>
      ) : company.remitTo ? (
        <section className="border-t border-border pt-5 break-inside-avoid">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            Remit payment to
          </div>
          <div className="mt-1 whitespace-pre-line text-[13px] leading-5 text-foreground">
            {company.remitTo}
          </div>
        </section>
      ) : null}
    </article>
  );
}
