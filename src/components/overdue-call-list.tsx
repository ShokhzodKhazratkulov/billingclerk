"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Phone, EnvelopeSimple, PhoneCall, CaretRight, ArrowRight } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { EmptyState } from "@/components/empty-state";
import { InfoHint } from "@/components/kit/info-hint";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/kit/tooltip";
import { EmailQuickAction } from "@/components/email/email-quick-action";
import { DASHBOARD_HINTS } from "@/lib/dashboard-hints";
import { formatUSD } from "@/lib/money";

// Cap the on-dashboard call list to the top VISIBLE brokers (biggest+oldest first);
// the full roster lives on /billing. Rendering all 39+ made the card a 1500px wall
// that dwarfed its grid sibling. Owners work the top of the list; the rest is a click.
const VISIBLE = 8;

/**
 * Overdue-AR-by-broker call list (P-DASH.1, Zone 3). The "who do I call today"
 * worklist: every broker with past-due AR, biggest-and-oldest first, with a real
 * phone + Call/Email actions. This is a ranked multi-attribute ACTION target, so
 * it's a table — not a chart (per the cockpit spec: charts for spotting, tables
 * for exact figures and actions).
 *
 * Source of truth is /api/customers?ar=1 (customerARRollup) — the SAME rollup the
 * Customers AR command center reads, already enriched with contact (phone, email,
 * contactName) and pre-sorted most-overdue-first. We do NOT join contact onto the
 * loads payload (that would bloat every loads read); the call list owns its own
 * lightweight fetch. Money is integer CENTS; formatUSD at the edge only.
 */

interface CustomerARRow {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  pastDueCents: number;
  pastDueCount: number;
  oldestPastDueDays: number;
}

/** tel: keeps only digits and a leading +. */
function telHref(phone: string): string {
  const clean = phone.replace(/[^0-9+]/g, "");
  return `tel:${clean}`;
}

// mailto: RFC-6068 encoding note lives on EmailQuickAction now — this row's
// Email action routes through it (in-app Gmail compose when connected, the
// same non-encoded mailto: fallback otherwise). See EmailActionButton below.

export function OverdueCallList({
  onCustomerClick,
}: {
  /** Drill into a broker's overdue loads when the row (not an action) is clicked. */
  onCustomerClick?: (name: string) => void;
}) {
  // Its own query key, cached like the rest of the app (providers.tsx staleTime).
  // A failed fetch surfaces as `error`, not a silent empty list.
  const { data, isLoading, isError } = useQuery<CustomerARRow[]>({
    queryKey: ["customers", "ar"],
    queryFn: async () => {
      const res = await fetch("/api/customers?ar=1");
      if (!res.ok) throw new Error("Failed to load AR");
      return res.json();
    },
  });

  // Only past-due brokers belong on a call list. The rollup is already sorted
  // most-overdue-first (oldestPastDueDays desc, then owed) — keep that order.
  const rows = React.useMemo(
    () => (data ?? []).filter((c) => c.pastDueCents > 0),
    [data]
  );

  return (
    <Card className="gap-0 p-6">
      <div className="flex items-center justify-between mb-5">
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-danger" weight="fill" />
            Past due — call list
            <InfoHint what={DASHBOARD_HINTS.overdueCallList.what} why={DASHBOARD_HINTS.overdueCallList.why} label="Past due — call list" />
          </h3>
          <p className="text-xs text-muted-foreground mt-1">Today&apos;s call list — biggest &amp; oldest first</p>
        </div>
        {rows.length > 0 && (
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {rows.length} broker{rows.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="space-y-2.5" aria-hidden>
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-12 rounded-md bg-muted/50 animate-pulse" />
          ))}
        </div>
      ) : isError ? (
        <EmptyState icon={PhoneCall} title="Couldn't load AR" description="Refresh to retry the broker rollup." />
      ) : rows.length === 0 ? (
        <EmptyState icon={PhoneCall} title="No overdue brokers" description="Every broker is current — nobody to chase today." />
      ) : (
        <ul className="divide-y">
          {rows.slice(0, VISIBLE).map((c) => (
            <li key={c.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex items-center justify-between gap-4">
                {/* Identity + amount — the row body drills into this broker's overdue loads.
                    A persistent (not hover-only) caret + primary-tinted name signal
                    drill-down affordance before the user ever hovers, matching the
                    ExceptionCard "View All" link language used elsewhere on the page. */}
                <button
                  type="button"
                  onClick={onCustomerClick ? () => onCustomerClick(c.name) : undefined}
                  className={[
                    "flex-1 min-w-0 flex items-center gap-1.5 text-left rounded-md -mx-1.5 px-1.5 py-1",
                    onCustomerClick ? "cursor-pointer hover:bg-muted/60 transition-colors group/row" : "cursor-default",
                  ].join(" ")}
                >
                  <span className="min-w-0 flex-1">
                    <p
                      className={[
                        "text-sm font-medium truncate",
                        onCustomerClick ? "text-primary group-hover/row:text-primary-hover" : "text-foreground",
                      ].join(" ")}
                    >
                      {c.name}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5 truncate">
                      {c.contactName ? `${c.contactName} · ` : ""}
                      {c.pastDueCount} invoice{c.pastDueCount === 1 ? "" : "s"} · {c.oldestPastDueDays}d oldest
                    </p>
                  </span>
                  {onCustomerClick && (
                    <CaretRight className="w-3.5 h-3.5 text-primary/50 shrink-0 group-hover/row:text-primary transition-colors" weight="bold" />
                  )}
                </button>

                <div className="flex items-center gap-3 shrink-0">
                  <span className="money-display text-sm text-danger tabular-nums">{formatUSD(c.pastDueCents)}</span>
                  {/* Call/Email actions. Disabled (muted, no href) when we have no
                      contact for that channel — an honest dead button beats a
                      tel: to nothing. */}
                  <div className="flex items-center gap-1.5">
                    <ActionButton
                      icon={Phone}
                      label="Call"
                      href={c.phone ? telHref(c.phone) : undefined}
                      title={c.phone ?? "No phone on file"}
                      tone="call"
                    />
                    <EmailActionButton email={c.email} contactName={c.name} />
                  </div>
                </div>
              </div>
            </li>
          ))}
          {rows.length > VISIBLE && (
            <li className="pt-3">
              <Link
                href="/billing"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
              >
                View all {rows.length} overdue brokers
                <ArrowRight className="w-3 h-3" weight="bold" />
              </Link>
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}

/** A small icon action: a real link when an href is present, a disabled muted
 *  stub when the contact for that channel is missing. Call and Email get
 *  distinct accent colors (visible at rest, not just on hover/tooltip) so the
 *  two actions — and the disabled state — read apart at a glance. */
function ActionButton({
  icon: Icon,
  label,
  href,
  title,
  tone,
}: {
  icon: React.ComponentType<{ className?: string; weight?: "light" | "regular" | "bold" | "fill" }>;
  label: string;
  href?: string;
  title?: string;
  tone: "call" | "email";
}) {
  const base =
    "inline-flex items-center justify-center size-8 rounded-md border transition-colors";
  if (!href) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-disabled
            className={`${base} text-muted-foreground/40 border-dashed cursor-not-allowed`}
          >
            <Icon className="w-4 h-4" weight="light" />
            <span className="sr-only">{label} (unavailable)</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{title}</TooltipContent>
      </Tooltip>
    );
  }
  // Distinct at-rest accent per channel (not just the glyph) — Call reads as
  // primary blue, Email as success green (--info aliases to --primary, so it
  // wouldn't actually differ) — the pair is distinguishable without hovering
  // to read the tooltip.
  const toneClass =
    tone === "call"
      ? "text-primary border-primary/30 bg-primary/5 hover:bg-primary/10 hover:border-primary"
      : "text-success border-success/30 bg-success-bg hover:bg-success/10 hover:border-success";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          className={`${base} cursor-pointer ${toneClass}`}
        >
          <Icon className="w-4 h-4" weight="fill" />
          <span className="sr-only">{label}</span>
        </a>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}

/** Email action for an AR row: same icon-button shape/tone as ActionButton's
 *  "email" case, but routes through EmailQuickAction so it opens the in-app
 *  Gmail compose (prefilled to the broker) when the org has a connected
 *  send-capable account, falling back to the disabled stub only when this
 *  broker has no email on file at all — a missing Gmail connection still
 *  degrades to the mailto: link + "Connect your email", never a dead end. */
function EmailActionButton({
  email,
  contactName,
}: {
  email: string | null;
  contactName: string;
}) {
  const base =
    "inline-flex items-center justify-center size-8 rounded-md border transition-colors";
  if (!email) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-disabled
            className={`${base} text-muted-foreground/40 border-dashed cursor-not-allowed`}
          >
            <EnvelopeSimple className="w-4 h-4" weight="light" />
            <span className="sr-only">Email (unavailable)</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>No email on file</TooltipContent>
      </Tooltip>
    );
  }
  // EmailQuickAction renders its own wrapper (mailto+connect link pair, or a
  // compose trigger + optional sender picker) — it can't satisfy Radix
  // TooltipTrigger's asChild single-element-child contract, so this action
  // uses a native title tooltip (passed through) instead of the Radix one
  // ActionButton/the disabled stub above use.
  return (
    <EmailQuickAction
      email={email}
      subject={`Past due — ${contactName}`}
      title={email}
      className={`${base} cursor-pointer text-success border-success/30 bg-success-bg hover:bg-success/10 hover:border-success`}
    >
      <EnvelopeSimple className="w-4 h-4" weight="fill" />
      <span className="sr-only">Email</span>
    </EmailQuickAction>
  );
}
