/**
 * Reconciliation agent (precision-v2) — the PURE reply-quote stripper. No I/O, no db,
 * no server imports: deterministic string logic shared by the intake pipeline (before
 * ANY adapter/LLM extraction runs on an email's text) so a payer's REPLY never gets
 * mined for evidence that actually lives in OUR OWN quoted chase email.
 *
 * THE LIVE BUG this fixes (corpus 2026-07-11): a Roadana reply ("Re: Payment Update")
 * quotes our own chase message —
 *     at July 9, 2026 4:01 PMjkxlogistics@gmail.com wrote:
 *     > Hi team,
 *     > #31422-09568     $      525.00
 *     > #31414-60575     $      525.00
 * — so the raw body contains "#31422-09568 $ 525.00" that the free-text/LLM extractor
 * would read as a Roadana payment claim for $525.00. It is OURS, not theirs. Stripping
 * the quoted region BEFORE extraction makes that email yield ZERO evidence rows.
 *
 * Stripping rules (conservative — only remove text that is unambiguously quoted):
 *   1. Everything from an attribution line to end-of-message. An attribution is any line
 *      that ENDS in "wrote:" (the standard "On <date> <who> wrote:" AND the non-standard
 *      "at <date> <email> wrote:" Roadana form), or a client's ">>> ... :" / "-----Original
 *      Message-----" / "From: ... Sent: ..." forwarded-header block.
 *   2. Every remaining line that begins with one or more ">" quote markers (with optional
 *      leading whitespace) — a quoted line that appears WITHOUT an attribution header.
 * Order matters: cut at the attribution first (removes the whole quoted tail including any
 * lines that don't start with ">"), then drop stray ">"-prefixed lines above it.
 *
 * Total + never throws; a null/blank input yields "". Idempotent (stripping twice is a
 * no-op). The result is trimmed of trailing blank lines the cut may have left.
 */

/** An attribution line that introduces a quoted reply — everything AT and BELOW it is the
 *  quoted original. Matches BOTH the standard "On … wrote:" and the Roadana "at … wrote:"
 *  form, plus a bare "<who> wrote:" — case-insensitive, whole-line, tolerant of a trailing
 *  space. Kept intentionally broad on the lead-in (On|at|<name>) but ANCHORED to end in
 *  "wrote:" so an ordinary sentence containing the word "wrote" mid-line never triggers. */
const ATTRIBUTION_RE = /^\s*(?:on|at)\b.{0,200}?\bwrote:\s*$/i;
/** A looser attribution fallback: any line ending in "… wrote:" (e.g. a client that drops
 *  the "On"/"at" lead-in). Still whole-line-anchored on "wrote:" so mid-sentence "wrote" is
 *  safe; requires at least a few chars before it so a bare "wrote:" alone doesn't over-cut. */
const WROTE_TAIL_RE = /^\s*.{3,200}\bwrote:\s*$/i;
/** Forwarded / original-message separators (Outlook, Gmail, generic). Everything below is
 *  the forwarded original. */
const FORWARD_SEP_RE =
  /^\s*(?:-{2,}\s*original\s+message\s*-{2,}|-{2,}\s*forwarded\s+message\s*-{2,}|_{5,}|-{5,})\s*$/i;
/** The FIRST line of an Outlook/Exchange quoted-header block — "From: <someone>". On its own
 *  this is far too loose to cut on (a remittance body can print "From: FAIRFIELD NJ"), so it
 *  only counts as an attribution when the lines just below it also carry the rest of the block
 *  (Sent:/Date: AND To:/Subject:) — see OUTLOOK_WHEN_RE/OUTLOOK_WHO_RE + isOutlookHeaderBlock. */
const OUTLOOK_FROM_RE = /^\s*from:\s*\S/i;
const OUTLOOK_WHEN_RE = /^\s*(?:sent|date):\s*\S/i;
const OUTLOOK_WHO_RE = /^\s*(?:to|cc|subject):\s*\S/i;
/** How far below the "From:" line the rest of the header block may sit (blank lines and a
 *  stray display-name line are common). */
const OUTLOOK_BLOCK_WINDOW = 6;

/**
 * True when `lines[i]` starts an Outlook/Exchange quoted-header block: a "From:" line whose
 * next few lines carry BOTH a Sent:/Date: and a To:/Cc:/Subject: header.
 *
 * THE LIVE BUG this closes (corpus 2026-08-17, billing audit): a Direct Connect Logistix reply
 * to our own dunning email quotes it under an Outlook header block — no ">" markers and no
 * "wrote:" attribution, so NOTHING here cut it — leaving our own line "- Load 5682436: $450.00,
 * due Jul 17, 2026" in the text the extractors read. The free-text adapter turned it into a
 * $450 payment claim for an invoice the same email says is UNPAID ("paperwork was received …
 * check your triumph pay account"). The module doc claimed this form was handled; it was not.
 */
function isOutlookHeaderBlock(lines: string[], i: number): boolean {
  if (!OUTLOOK_FROM_RE.test(lines[i])) return false;
  let when = false;
  let who = false;
  for (let j = i + 1; j < Math.min(i + 1 + OUTLOOK_BLOCK_WINDOW, lines.length); j++) {
    if (OUTLOOK_WHEN_RE.test(lines[j])) when = true;
    if (OUTLOOK_WHO_RE.test(lines[j])) who = true;
    if (when && who) return true;
  }
  return false;
}
/** A quoted line: begins with one or more ">" markers (optionally indented). */
const QUOTE_LINE_RE = /^\s*>+/;

/**
 * Strip quoted reply content from an email body. Returns the caller's OWN new text only
 * (the reply the sender actually typed), with the quoted original removed. Pure; total.
 */
export function stripQuotedReply(text: string | null | undefined): string {
  if (typeof text !== "string" || text.trim() === "") return "";
  const lines = text.split(/\r?\n/);

  // Pass 1 — find the FIRST attribution / forward separator; cut it and everything after.
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      ATTRIBUTION_RE.test(line) ||
      WROTE_TAIL_RE.test(line) ||
      FORWARD_SEP_RE.test(line) ||
      isOutlookHeaderBlock(lines, i)
    ) {
      cut = i;
      break;
    }
  }
  const kept = lines.slice(0, cut);

  // Pass 2 — drop any remaining ">"-prefixed quoted lines that sat ABOVE the attribution
  // (some clients quote without an attribution header at all).
  const cleaned = kept.filter((line) => !QUOTE_LINE_RE.test(line));

  // Trim trailing blank lines the cut may have left; keep interior spacing intact.
  return cleaned.join("\n").replace(/\s+$/, "");
}
