/**
 * REC-1 adapter — ACERTUS "Peace of Mind Payment Confirmation" (precision-v2).
 *
 * ACERTUS sends a per-order payment CONFIRMATION whose ONLY machine-usable datum is the
 * SUBJECT line; the body is boilerplate ("PAYMENT IS ON THE WAY / Thank you for submitting
 * your paperwork …"), carrying no order id or amount. The subject shape (live corpus):
 *
 *   17532633 - ACERTUS Peace of Mind Payment Confirmation
 *
 * i.e. "<orderId> - ACERTUS Peace of Mind Payment Confirmation". This adapter extracts the
 * order id as the claimedRef and emits ONE evidence row with a NULL amount — the
 * confirmation NAMES no amount, and a null amount is CORRECT (C-5): the matcher yields a
 * two-signal partial (ref+payer agree, amount absent) → "held" for a human, never a
 * fabricated dollar figure.
 *
 * Recognition (returns [] otherwise): the text must contain a line matching the subject
 * shape. The email poller prepends "Subject: <subject>" to the intake blob, so both a
 * bare subject and a "Subject: …"-prefixed line are matched. payerLabel = "Acertus"
 * (normalizePayerName → ACERTUS, a MetroGistics/ACERTUS family member).
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag } from "@/lib/recon-agent/adapters/types";

const NAME = "acertus-confirmation";
const PAYER_LABEL = "Acertus";

/** The subject shape — "<orderId> - ACERTUS Peace of Mind Payment Confirmation". The
 *  leading order id is the ONLY data; anchored so a mention in prose can't match. */
const SUBJECT_RE = /^(?:subject:\s*)?(\d+)\s*-\s*ACERTUS Peace of Mind Payment Confirmation$/im;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  const m = SUBJECT_RE.exec(text);
  if (!m) return [];
  const ref = m[1];
  return [
    {
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: null, // the confirmation NAMES no amount — NEVER fabricate (C-5)
      evidenceDate: null, // date comes from the email envelope, not the subject
      parsedBy: adapterTag(NAME),
      rawExtract: { subjectRef: ref, source: "acertus-payment-confirmation-subject" },
    },
  ];
}

export const acertusConfirmationAdapter: ReconAdapter = { name: NAME, parse };
