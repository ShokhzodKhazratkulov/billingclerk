export type PaymentTimingTone = "late" | "on-time" | "early";

export interface PaymentTimingDisplay {
  label: string;
  termsLabel: string;
  tone: PaymentTimingTone;
}

const UNUSABLE_TERMS = /\b(?:n\/?a|not available|unknown|null|undefined)\b/i;

function pluralDays(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * `avgDaysToPay` is historical API vocabulary. Its actual formula is
 * paidDate - dueDate, so positive values mean late and negative values mean
 * early. Keep that business meaning explicit at the render boundary.
 */
export function paymentTimingDisplay(
  daysRelativeToDueDate: number,
  paymentTerms: string | null
): PaymentTimingDisplay {
  const terms = paymentTerms?.trim();
  const termsLabel =
    !terms || terms === "Other" || UNUSABLE_TERMS.test(terms)
      ? "Terms unavailable"
      : `Terms: ${terms}`;

  if (daysRelativeToDueDate > 0) {
    return {
      label: `${pluralDays(daysRelativeToDueDate)} late`,
      termsLabel,
      tone: "late",
    };
  }

  if (daysRelativeToDueDate < 0) {
    return {
      label: `${pluralDays(Math.abs(daysRelativeToDueDate))} early`,
      termsLabel,
      tone: "early",
    };
  }

  return { label: "On time", termsLabel, tone: "on-time" };
}
