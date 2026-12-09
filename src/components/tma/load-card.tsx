"use client";

/**
 * Load card — one row in Today and in the loads pipeline.
 *
 * Presentational: it renders a LoadCardVM and calls back. All shaping (stage,
 * due labels, COD, next phase) happens in core/load-vm.ts, so React Native
 * rewrites this markup and nothing else. ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { ArrowRight, CaretRight, Money, Truck } from "@phosphor-icons/react";
import { formatUSD } from "@/lib/money";
import type { LoadCardVM } from "@/lib/tma/core/load-vm";

/**
 * The one next action for this load, named in the driver's words.
 *
 * Lives here rather than in the Today screen so the card stays self-contained —
 * the pipeline screen renders the same hint without importing a sibling screen.
 */
export function NextActionHint({ card }: { card: LoadCardVM }) {
  const action =
    card.nextInspectionPhase === "Pickup"
      ? "Run pickup inspection"
      : card.nextInspectionPhase === "Delivery"
        ? "Run delivery inspection"
        : card.stage === "assigned"
          ? "Start trip"
          : "Mark delivered";
  return (
    <p className="flex items-center gap-1.5 text-xs font-medium text-[var(--tma-link,#2563eb)]">
      {card.stage === "picked-up" ? (
        <Truck className="size-3.5" weight="fill" />
      ) : (
        <ArrowRight className="size-3.5" weight="bold" />
      )}
      {action}
    </p>
  );
}

const STAGE_CHIP: Record<LoadCardVM["stage"], string> = {
  assigned: "tma-chip",
  "picked-up": "tma-chip tma-chip-active",
  delivered: "tma-chip tma-chip-done",
};

export function LoadCard({
  card,
  onOpen,
  delayMs = 0,
}: {
  card: LoadCardVM;
  onOpen: () => void;
  delayMs?: number;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open ${card.title}`}
      className="tma-list-card tma-animate-in w-full text-left"
      style={{ animationDelay: `${delayMs}ms` }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={STAGE_CHIP[card.stage]}>{card.statusLabel}</span>
            {/* COD is a first-class, loud element — never a footnote. It is the
                one thing on this card that costs real money to forget. */}
            {card.isCod && card.codCents !== null && (
              <span className="tma-chip tma-chip-warning inline-flex items-center gap-1">
                <Money className="size-3.5" weight="fill" />
                <span className="tma-money font-bold">
                  Collect {formatUSD(card.codCents)}
                </span>
              </span>
            )}
          </div>

          <p className="text-sm font-semibold text-[var(--tma-text,#0a0a0a)]">{card.title}</p>

          {card.vehicle && (
            <p className="truncate text-sm text-[var(--tma-hint,#707579)]">{card.vehicle}</p>
          )}
          {card.vin && (
            <p className="tma-vin truncate text-xs tabular-nums text-[var(--tma-hint,#707579)]">
              {card.vin}
            </p>
          )}

          {/* Route line: origin → destination reads as one movement rather than
              two unrelated place names. */}
          <p className="flex items-center gap-1.5 text-sm text-[var(--tma-text,#0a0a0a)]">
            <span className="truncate">{card.origin}</span>
            <ArrowRight
              className="size-3.5 shrink-0 text-[var(--tma-hint,#707579)]"
              weight="bold"
            />
            <span className="truncate">{card.destination}</span>
          </p>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {/* Driver share. An unknown amount renders as an em dash, never as
                $0.00 — a driver seeing zero pay would think they work for free. */}
            <span className="tma-money text-sm font-semibold tabular-nums text-[var(--tma-text,#0a0a0a)]">
              {card.payCents === null ? "—" : formatUSD(card.payCents)}
            </span>
            {card.dueLabel && (
              <span
                className={
                  card.dueInDays !== null && card.dueInDays < 0
                    ? "text-xs font-semibold text-[var(--tma-danger-text,#9b1c1c)]"
                    : card.dueInDays === 0
                      ? "text-xs font-semibold text-[var(--tma-warning-text,#7a5b00)]"
                      : "text-xs text-[var(--tma-hint,#707579)]"
                }
              >
                {card.dueLabel}
              </span>
            )}
          </div>

          {card.delayReason && (
            <p className="truncate text-xs font-medium text-[var(--tma-warning-text,#7a5b00)]">
              Delayed: {card.delayReason}
            </p>
          )}

          {card.stage !== "delivered" && <NextActionHint card={card} />}
        </div>

        <CaretRight
          className="mt-1 size-4 shrink-0 text-[var(--tma-hint,#707579)]"
          weight="bold"
        />
      </div>
    </button>
  );
}
