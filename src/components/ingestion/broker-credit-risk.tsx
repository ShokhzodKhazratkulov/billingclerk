"use client";

import type { ReactNode } from "react";
import { WarningCircle } from "@/components/kit/icons";
import {
  creditVerdict,
  type CustomerCreditFacts,
  type CreditVerdict,
} from "@/lib/credit-limit";
import { useCustomerCreditFacts } from "@/lib/hooks/use-credit-limit";
import type { Customer } from "@/lib/hooks/use-loads";
import { formatUSD, normalizeDollarInput, toCents } from "@/lib/money";

function creditPreviewCents(value: string): number | null {
  const normalized = normalizeDollarInput(value);
  if (normalized === null) return null;
  if (normalized === "") return 0;
  const cents = toCents(normalized);
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}

type CreditPreview =
  | {
      kind: "ready";
      verdict: CreditVerdict;
      newLoadCents: number;
      projectedCents: number;
      asOf: string;
    }
  | { kind: "invalid" };

function safeCreditPreview(
  facts: CustomerCreditFacts,
  newLoadDollars: string,
): CreditPreview {
  try {
    const newLoadCents = creditPreviewCents(newLoadDollars);
    const asOfDate = new Date(facts.asOf);
    if (newLoadCents === null || Number.isNaN(asOfDate.getTime())) {
      return { kind: "invalid" };
    }
    const verdict = creditVerdict({
      limitCents: facts.limitCents,
      exposureCents: facts.exposureCents,
      newLoadCents,
      mode: facts.mode,
    });
    const projectedCents = facts.exposureCents + newLoadCents;
    return {
      kind: "ready",
      verdict,
      newLoadCents,
      projectedCents,
      asOf: asOfDate.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    };
  } catch {
    return { kind: "invalid" };
  }
}

export function BrokerCreditRisk({
  customer,
  blockedCustomer,
  newLoadDollars,
}: {
  customer: Customer | null;
  blockedCustomer: Customer | null;
  newLoadDollars: string;
}) {
  const factsQuery = useCustomerCreditFacts(customer?.id);

  let creditNotice: ReactNode = null;
  if (customer && factsQuery.isError) {
    creditNotice = (
      <p className="rounded-md border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs text-warning" role="alert">
        Live credit exposure is unavailable. The server will check it again when you save.
      </p>
    );
  } else if (customer && factsQuery.isLoading) {
    creditNotice = <p className="text-xs text-muted-foreground" role="status">Checking live credit exposure…</p>;
  } else if (
    factsQuery.data &&
    factsQuery.data.limitCents !== null &&
    factsQuery.data.mode !== "off"
  ) {
    const preview = safeCreditPreview(factsQuery.data, newLoadDollars);
    if (preview.kind === "ready") {
      const risky = preview.verdict.verdict !== "ok";
      creditNotice = (
        <div
          className={risky
            ? "rounded-md border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs text-warning"
            : "rounded-md border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground"}
          role={risky ? "alert" : "status"}
        >
          <p className="font-semibold">
            {preview.verdict.verdict === "block"
              ? `Booking blocked — ${formatUSD(preview.verdict.overByCents)} over limit.`
              : preview.verdict.verdict === "warn"
                ? `Credit warning — ${formatUSD(preview.verdict.overByCents)} over limit.`
                : "Within broker credit limit."}
          </p>
          <p className="mt-1">
            Open AR {formatUSD(factsQuery.data.exposureCents)} as of {preview.asOf}; this load adds {formatUSD(preview.newLoadCents)},
            projecting {formatUSD(preview.projectedCents)} against a {formatUSD(factsQuery.data.limitCents)} limit.
          </p>
        </div>
      );
    } else {
      creditNotice = (
        <p className="rounded-md border border-danger/40 bg-danger-bg px-3 py-2.5 text-xs text-danger" role="alert">
          Credit facts are invalid. The server will refuse unsafe money at save.
        </p>
      );
    }
  }

  if (!blockedCustomer && !creditNotice) return null;
  return (
    <div className="space-y-2">
      {blockedCustomer && (
        <div className="flex items-start gap-2 rounded-md border border-danger/40 bg-danger-bg px-3 py-2.5 text-xs" role="alert">
          <WarningCircle className="mt-0.5 size-4 shrink-0 text-danger" />
          <div className="text-danger">
            <span className="font-semibold">{blockedCustomer.name} is blocked.</span>{" "}
            {blockedCustomer.blocklistNote?.trim() ||
              "Marked non-paying in the Contact Book. Verify before taking this load."}
          </div>
        </div>
      )}
      {creditNotice}
    </div>
  );
}
