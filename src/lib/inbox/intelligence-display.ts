/**
 * Local, source-grounded copy for an AI-ranked Inbox card.
 *
 * The model decides attention/recommendation from the approved compact
 * envelope. Business names, references, filenames, and extra amounts never
 * leave the app. This layer turns those locally stored facts into the specific
 * explanation the operator sees, so generic model prose cannot become the UI.
 */
import { sanitizeModelText } from "@/lib/ai/sanitize-model-text";
import { formatUSD } from "@/lib/money";

interface InboxIntelligenceDisplayInput {
  kind: string;
  proposedArgs: unknown;
  exposureCents: number | null;
  fallbackSummary: string;
  fallbackWhyNow: string;
  /** Connector summaries omit payer-claimed references while the authenticated
   *  Inbox UI retains them. Defaults to the existing UI behavior. */
  includeClaimedReference?: boolean;
}

export interface InboxIntelligenceDisplayCopy {
  summary: string;
  whyNow: string;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function label(value: unknown, max = 80): string | null {
  const safe = sanitizeModelText(value, max);
  return safe.length > 0 ? safe : null;
}

function cents(value: unknown): number | null {
  return Number.isSafeInteger(value) ? (value as number) : null;
}

function money(value: unknown): string | null {
  const amount = cents(value);
  return amount === null ? null : formatUSD(amount);
}

function withRef(prefix: string, ref: string | null): string {
  return ref ? `${prefix} ${ref}` : prefix;
}

function bounded(copy: InboxIntelligenceDisplayCopy): InboxIntelligenceDisplayCopy {
  return {
    summary: sanitizeModelText(copy.summary, 160),
    whyNow: sanitizeModelText(copy.whyNow, 220),
  };
}

/** Local text (a mailbox address, a date) shown verbatim: strip control characters and cap the
 *  length, but never the markdown stripping `sanitizeModelText` applies to model prose — it
 *  deletes "_" and would print a mailbox that does not exist ("ap_billing@…" → "apbilling@…"). */
function plain(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\p{Cc}/gu, "").trim().slice(0, max);
  return text.length > 0 ? text : null;
}

/**
 * A lost Gmail connection is not "a scheduled check": say which mailbox, what state it is in,
 * since when, and what to do (billing audit 2026-09-10 — jkxlogistics@gmail.com sat
 * ReauthRequired for 14 days behind a generic card). One copy per status the evaluator emits:
 * ReauthRequired / Error / WatchLapsed. Returns null for any other pipeline alarm.
 */
function gmailAlarmCopy(root: Record<string, unknown>): InboxIntelligenceDisplayCopy | null {
  if (root.capability !== "gmail") return null;
  const boxes = (Array.isArray(root.mailboxes) ? root.mailboxes : []).map(recordOf).filter((b): b is Record<string, unknown> => b !== null);
  const first = boxes[0] ?? null;
  const address = plain(first?.emailAddress, 80) ?? "The connected Gmail mailbox";
  const more = boxes.length > 1 ? ` (+${boxes.length - 1} more)` : "";
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  const status = typeof first?.status === "string" ? first.status : "";
  const cap = (copy: InboxIntelligenceDisplayCopy) => ({ summary: copy.summary.slice(0, 160), whyNow: copy.whyNow.slice(0, 220) });
  if (status === "WatchLapsed") {
    const lapsed = day(first?.watchExpiresAt);
    return cap({
      summary: `${address}${more}: push delivery lapsed${lapsed ? ` on ${lapsed}` : ""}; new mail arrives only through the daily catch-up.`,
      whyNow: "Check the Gmail watch-renewal job. Reconnecting is only needed if renewal keeps failing.",
    });
  }
  if (status === "Error") {
    return cap({
      summary: `${address}${more} never finished connecting (the Gmail watch could not be set up).`,
      whyNow: "Reconnect it from Email → Reconnect Gmail. Until then no payment email reaches Billing.",
    });
  }
  const since = day(first?.lastSyncAt);
  return cap({
    summary: `${address}${more} is disconnected${since ? ` — nothing read since ${since}` : ""}.`,
    whyNow: "Reconnect it from Email → Reconnect Gmail. Until then remittances sent to it never reach Billing and paid invoices stay open.",
  });
}

/** The sentence an Inbox card shows for a pipeline alarm BEFORE any AI judgment exists — the
 *  card otherwise prints the raw alarm type ("unconfigured"). Null when there is nothing better
 *  to say than the alarm type. Pure; safe for the list reader. */
export function pipelineAlarmLocalReason(proposedArgs: unknown): string | null {
  const copy = gmailAlarmCopy(recordOf(proposedArgs) ?? {});
  return copy ? `${copy.summary} ${copy.whyNow}` : null;
}

export function inboxIntelligenceDisplayCopy(
  input: InboxIntelligenceDisplayInput
): InboxIntelligenceDisplayCopy {
  const root = recordOf(input.proposedArgs) ?? {};
  const loadNumber = label(root.loadNumber ?? root.matchedLoadNumber, 60);
  const claimedRef = input.includeClaimedReference === false
    ? null
    : label(root.claimedRef, 60);
  const payer = label(root.payerLabel ?? root.brokerName, 80);
  const documentName = label(root.docFilename, 90);
  const evidenceAmount = money(root.evidenceAmountCents ?? input.exposureCents);
  const invoiceAmount = money(root.grossRateCents);
  const currentGross = money(root.currentGrossCents);
  const documentGross = money(root.docGrossCents);
  const paymentSubject = payer ?? "Payment evidence";
  const loadSubject = loadNumber ? `Load ${loadNumber}` : "This load";

  switch (input.kind) {
    case "recon_mark_paid":
      return bounded({
        summary:
          `${withRef(paymentSubject, claimedRef)}${evidenceAmount ? ` for ${evidenceAmount}` : ""}` +
          `${loadNumber ? ` matches load ${loadNumber}` : " matches one Billing record"} on reference, payer, and amount.`,
        whyNow: "Open the source and Billing record, then use Mark paid if they describe the same receipt.",
      });
    case "recon_short_pay": {
      const received = cents(root.evidenceAmountCents);
      const billed = cents(root.grossRateCents);
      const shortfall = received !== null && billed !== null && billed > received
        ? formatUSD(billed - received)
        : null;
      return bounded({
        summary:
          `${withRef(paymentSubject, claimedRef)} paid ${evidenceAmount ?? "less than billed"}` +
          `${invoiceAmount ? ` against ${invoiceAmount}` : ""}` +
          `${shortfall ? `, leaving ${shortfall}` : ""}.`,
        whyNow: "Confirm the source before recording the receipt and giving a reason for any write-off.",
      });
    }
    case "recon_over_pay": {
      const received = cents(root.evidenceAmountCents);
      const billed = cents(root.grossRateCents);
      const surplus = received !== null && billed !== null && received > billed
        ? formatUSD(received - billed)
        : null;
      return bounded({
        summary:
          `${withRef(paymentSubject, claimedRef)} paid ${evidenceAmount ?? "more than billed"}` +
          `${invoiceAmount ? ` against ${invoiceAmount}` : ""}` +
          `${surplus ? `, a ${surplus} surplus` : ""}.`,
        whyNow: "Confirm the receipt and decide how the excess should be recorded as credit.",
      });
    }
    case "recon_already_paid":
      return bounded({
        summary: `${withRef(paymentSubject, claimedRef)} points to an invoice already marked paid.`,
        whyNow: "Inspect the source for a duplicate receipt, corrected remittance, or second payment before changing anything.",
      });
    case "recon_ambiguous":
      return bounded({
        summary: `${withRef(paymentSubject, claimedRef)} has more than one plausible Billing match.`,
        whyNow: "Compare the source with the candidate loads; no money should move until one match is proven.",
      });
    case "recon_unmatched":
      return bounded({
        summary:
          `${withRef(paymentSubject, claimedRef)}${evidenceAmount ? ` for ${evidenceAmount}` : ""}` +
          " has no matching invoice in Billing.",
        whyNow: "Open the source email or document and locate or correct the load reference before booking money.",
      });
    case "recon_needs_review":
      return bounded({
        summary: "A payment-related Gmail message could not be converted into a trustworthy payment line.",
        whyNow: "Open the exact email and archived source; automation paused instead of inventing an amount or invoice.",
      });
    case "verify_gross_mismatch":
      return bounded({
        summary:
          `${loadSubject} shows ${currentGross ?? "one amount"} in Billing and ` +
          `${documentGross ?? "a different amount"} on ${documentName ?? "the rate confirmation"}.`,
        whyNow: "Open Billing and the source document side by side; accept a document amount only when it belongs to the same commercial order.",
      });
    case "verify_no_doc":
      return bounded({
        summary: `${loadSubject} is delivered but has no rate confirmation attached in Billing.`,
        whyNow: "Attach or classify the source document before invoicing so the billed rate has auditable support.",
      });
    case "verify_post_doc_drift":
      return bounded({
        summary: `${loadSubject}'s Billing amount changed after its rate confirmation was attached.`,
        whyNow: "Compare the current order total with the source document; split-load allocations alone are not a mismatch.",
      });
    case "verify_vin_mismatch":
      return bounded({
        summary: `${loadSubject}'s vehicle identity does not match ${documentName ?? "the rate confirmation"}.`,
        whyNow: "Open the load and source document to confirm the correct VIN before billing or dispatch changes.",
      });
    case "verify_route_mismatch":
      return bounded({
        summary: `${loadSubject}'s origin and destination disagree with ${documentName ?? "the rate confirmation"}.`,
        whyNow: "Compare both endpoints in Billing with the document before correcting the load.",
      });
    case "verify_parse_unconfirmed": {
      const fields = Array.isArray(root.unconfirmedFields)
        ? root.unconfirmedFields.filter((field): field is string => field === "gross" || field === "vin")
        : [];
      return bounded({
        summary: `${documentName ?? "The source document"}'s extracted ${fields.join(" and ") || "claims"} could not be found in its own readable text.`,
        whyNow: "Treat the extraction as untrusted and inspect the original before accepting any value.",
      });
    }
    case "ar_dunning_draft": {
      const context = recordOf(root.context);
      const broker = label(context?.brokerName, 80) ?? "The broker";
      const total = money(context?.totalCents ?? input.exposureCents);
      const count = Array.isArray(context?.items) ? context.items.length : null;
      return bounded({
        summary: `${broker}'s collection draft covers ${count ?? "the open"} ${count === 1 ? "invoice" : "invoices"}${total ? ` totaling ${total}` : ""}.`,
        whyNow: "The draft is ready for review; sending remains a separate human action.",
      });
    }
    case "ar_reply_triage":
      return bounded({
        summary: `${payer ?? "A broker"} replied to a collections thread and needs a billing decision.`,
        whyNow: "Review the reply against the open invoices before pausing collections or marking a dispute.",
      });
    case "pipeline_alarm": {
      const gmail = gmailAlarmCopy(root);
      if (gmail) return gmail;
      return bounded({
        summary: "A scheduled billing check has not produced the expected healthy receipt.",
        whyNow: "Queue counts may be incomplete until the next successful system-health observation.",
      });
    }
    default:
      return bounded({
        summary: input.fallbackSummary,
        whyNow: input.fallbackWhyNow,
      });
  }
}
