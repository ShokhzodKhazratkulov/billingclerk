/**
 * REC-1 adapter — Montway "Re: Your invoice … for Order #…" paid reply (precision-v2).
 *
 * Montway's accounting replies to our invoice email confirming a load was already paid.
 * The order id lives in the SUBJECT; the paid-DATE lives in the body prose (live corpus):
 *
 *   Subject: Re: Your invoice #jkx-5099 for Order #002113-1
 *   Body:    This order has already been processed and *paid* on *05/22/26. *
 *
 * So this adapter needs BOTH the subject (order id) AND the body (paid date). The email
 * poller prepends "Subject: <subject>" to the intake blob, so a single blob carries both.
 *
 * Emits ONE evidence row: claimedRef = the Order # ($2), amountCents = NULL (the reply
 * NAMES no amount — never fabricate, C-5; the matcher holds it on ref+payer for a human),
 * evidenceDate = the parsed paid-date, payerLabel = "Montway Auto Transport".
 *
 * Recognition (returns [] otherwise): the text must contain BOTH the subject shape AND the
 * "processed and paid … on <date>" body phrase — a Montway reply that hasn't been paid yet
 * (or an unrelated Montway email) yields []. The order id shape is "002113-1" (leading
 * zeros + dash) — normalizeRef must NOT strip either (a regression test pins that).
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "montway-reply";
const PAYER_LABEL = "Montway Auto Transport";

/** Subject: "Re: Your invoice #<inv> for Order #<orderId>" — the order id ($2) is the ref. */
const SUBJECT_RE = /Re:\s*Your invoice #(\S+) for Order #([\d-]+)/i;
/** Body: "… processed and *paid* … on *05/22/26*" — captures the paid date ($1). The `*`
 *  emphasis markers (plain-text render of the reply's bold) are tolerated; the phrase may
 *  read "processed and paid" or "already been paid". */
const PAID_ON_RE =
  /(?:processed and\s*\*?paid\*?|already been (?:processed and )?paid)[\s\S]{0,40}?on\s*\*?(\d{2}\/\d{2}\/\d{2,4})/i;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  const subj = SUBJECT_RE.exec(text);
  if (!subj) return [];
  const paid = PAID_ON_RE.exec(text);
  if (!paid) return []; // no paid-date phrase → not a Montway PAID reply
  const ref = subj[2];
  return [
    {
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: null, // the reply NAMES no amount — NEVER fabricate (C-5)
      evidenceDate: parseDateAtBoundary(paid[1]),
      parsedBy: adapterTag(NAME),
      rawExtract: { orderId: ref, invoice: subj[1], paidDate: paid[1] },
    },
  ];
}

export const montwayReplyAdapter: ReconAdapter = { name: NAME, parse };
