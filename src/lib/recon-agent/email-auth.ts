/**
 * Reconciliation agent (PR-7) — the PURE email-authentication VERDICT. No I/O, no db, no
 * server imports: deterministic string logic over the Authentication-Results header + the
 * From-header org-domain. Extends Gmail intake's dkim/spf read into a full DMARC
 * ALIGNMENT verdict so a spoofed-From remittance is DOWNGRADED (capped at needs-review) —
 * it can never satisfy the payer signal into an 'exact' mark-paid.
 *
 * WHY A SEPARATE MODULE: Gmail message intake is over the 600-LOC ceiling; ALL new
 * verdict logic lives here so the orchestrator only makes a THIN call. Keeping it pure (a raw
 * header string + a from-domain in, a verdict out) also lets the unit test replay the exact
 * multi-header / forwarded-mail / missing-header cases without a ParsedMail fixture.
 *
 * THE POLICY (conservative, RECALL-PROTECTING — never punish absent headers; a downgrade only
 * CAPS a card at needs-review, it NEVER drops the email or skips extraction):
 *   - dmarc=fail                     → downgrade (spoof-relevant; Gmail already ran DMARC).
 *   - dmarc=pass                     → clean (Gmail's own DMARC verdict is authoritative).
 *   - dmarc missing/none, BUT a dkim=pass exists for a domain that does NOT org-align with
 *     From AND no aligned dkim=pass exists → downgrade (a valid signature from an unrelated
 *     domain with nothing tying it to the From org is the classic forwarded-spoof shape).
 *   - dmarc missing/none WITH an aligned dkim=pass → clean (relaxed DKIM alignment holds).
 *   - NO auth headers at all         → 'unknown' (aligned=null, downgrade=false) — NEVER a
 *     downgrade. Absent headers are the norm for legit direct mail; punishing them would
 *     card every unauthenticated real remittance (recall death).
 *
 * ALIGNMENT is RELAXED and DKIM-only: the From-header org-domain vs the dkim `d=` domain,
 * compared on the ORGANIZATIONAL domain (registrable domain — last two labels, with a small
 * multi-part-TLD table so "co.uk"/"com.au" don't false-align). SPF alignment is deliberately
 * NOT required: SPF checks the envelope-from (Return-Path), which a forwarder rewrites to its
 * own domain, so a forwarded legit remittance routinely spf-aligns to the forwarder, not the
 * broker — requiring it would downgrade real forwarded mail. DKIM survives forwarding.
 */

/** The dkim/spf/dmarc method verdicts read from Authentication-Results (lowercased token,
 *  or null when the method is absent from the header). Verbatim of Gmail's own stamp. */
export interface EmailAuthVerdict {
  /** dkim=<result> — "pass" | "fail" | "none" | "neutral" | … | null (method absent). */
  dkim: string | null;
  /** spf=<result> — read for the audit trail; NOT used for alignment (forwarding breaks it). */
  spf: string | null;
  /** dmarc=<result> — Gmail stamps this from mx.google.com; "pass"|"fail"|"none"|null. */
  dmarc: string | null;
  /** RELAXED DKIM alignment: true = a dkim=pass whose d= org-domain equals the From org-domain;
   *  false = a dkim=pass exists but NONE org-aligns with From; null = no dkim=pass to align (or
   *  no From domain / no headers) — UNKNOWN, never treated as a failure. */
  aligned: boolean | null;
  /** The policy decision: does this verdict DOWNGRADE the card (cap at needs-review)? See the
   *  module header for the full table. Absent headers → false (never punish absent). */
  downgrade: boolean;
}

/** A small table of multi-label public suffixes so the org-domain of "a.co.uk" is "a.co.uk",
 *  not "co.uk" (which would make every .co.uk sender falsely align). Not the full PSL — just
 *  the suffixes a US freight broker's mail realistically touches. A domain whose penultimate
 *  label is one of these takes THREE labels as its org-domain; else the last two. */
const MULTI_LABEL_TLDS = new Set([
  "co.uk",
  "org.uk",
  "gov.uk",
  "ac.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "com.br",
  "com.mx",
  "co.jp",
  "co.in",
  "com.sg",
]);

/**
 * The ORGANIZATIONAL (registrable) domain of a hostname: the registrable base, lowercased.
 * "mail.montway.com" → "montway.com"; "a.co.uk" → "a.co.uk" (multi-label TLD table). A bare
 * host with < 2 labels returns itself lowercased. Pure; total (empty/garbage → "").
 */
export function orgDomain(host: string | null | undefined): string {
  if (typeof host !== "string") return "";
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h === "") return "";
  const labels = h.split(".").filter((l) => l !== "");
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  if (MULTI_LABEL_TLDS.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

/**
 * Read every `dkim=<result> ... [header.d=<domain> | d=<domain>]` occurrence from an
 * Authentication-Results header. Gmail emits one dkim clause per validated signature; a
 * multi-signature email (the broker + a forwarder) has several, so we return ALL of them,
 * each with its result and its d= domain (null when the clause named none). Pure; total.
 *
 * The header shape (Gmail): `dkim=pass header.i=@montway.com header.s=sel header.b=...`.
 * The signing domain rides as `header.d=` (or a bare `d=` in some relays); `header.i=@dom`
 * is the identity fallback when no explicit d= is present. We scan clause-by-clause so a
 * second dkim=fail clause's domain never attaches to the first pass.
 */
export function readDkimClauses(header: string): { result: string; domain: string | null }[] {
  const out: { result: string; domain: string | null }[] = [];
  // Match each "dkim=<token>" and the run of text up to the NEXT method keyword (spf=/dmarc=/
  // dkim=/arc=) or end — that run carries this clause's header.d=/header.i=.
  const clauseRe = /dkim=(\w+)([\s\S]*?)(?=\b(?:dkim|spf|dmarc|arc|dkim-adsp)=|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = clauseRe.exec(header)) !== null) {
    const result = m[1].toLowerCase();
    const rest = m[2] ?? "";
    const dMatch = /\bheader\.d=([^\s;]+)/i.exec(rest) ?? /(?<!header\.)\bd=([^\s;]+)/i.exec(rest);
    const iMatch = /\bheader\.i=@?([^\s;>]+)/i.exec(rest);
    const domain = dMatch?.[1] ?? iMatch?.[1] ?? null;
    out.push({ result, domain: domain ? orgDomain(domain) : null });
    if (clauseRe.lastIndex === m.index) clauseRe.lastIndex += 1; // zero-width guard
  }
  return out;
}

/**
 * Select ONE Authentication-Results header value from several (PR-7 fix pass, skeptic C1):
 * an attacker can PRE-ATTACH a forged Authentication-Results header carrying `dkim=pass
 * header.d=<From-domain>; dmarc=pass` — the parser cannot tell a forged A-R string from a real
 * one, so the SELECTION must prefer the header Gmail itself stamped at delivery: the one whose
 * authserv-id is `mx.google.com` (the first token of the value, before the first `;`). Falls
 * back to the FIRST header when none is Gmail's (message order — for real Gmail delivery,
 * Gmail's own header is prepended at the top anyway). Values may carry the
 * "Authentication-Results:" name prefix (mailparser's headerLines[].line does). Pure; total. */
export function selectAuthResultsHeader(headerValues: string[]): string | null {
  const values = headerValues.filter((v) => typeof v === "string" && v.trim() !== "");
  if (values.length === 0) return null;
  const isGmail = (v: string) =>
    /^\s*(?:authentication-results\s*:\s*)?mx\.google\.com\s*(?:;|\s|$)/i.test(v);
  return values.find(isGmail) ?? values[0];
}

/** Read the first `dmarc=<result>` token, lowercased, or null. Gmail stamps ONE dmarc clause. */
function readDmarc(header: string): string | null {
  return /\bdmarc=(\w+)/i.exec(header)?.[1]?.toLowerCase() ?? null;
}

/** Read the first `spf=<result>` token, lowercased, or null (audit only — not used for alignment). */
function readSpf(header: string): string | null {
  return /\bspf=(\w+)/i.exec(header)?.[1]?.toLowerCase() ?? null;
}

/** Read the first `dkim=<result>` token, lowercased, or null (the summary dkim verdict; the
 *  per-clause detail is in readDkimClauses). */
function readDkimSummary(header: string): string | null {
  return /\bdkim=(\w+)/i.exec(header)?.[1]?.toLowerCase() ?? null;
}

/**
 * Compute the full email-auth verdict from the RAW Authentication-Results header line(s) and
 * the From-header org-domain. Pure; total. See the module header for the policy table.
 *
 * MULTIPLE Authentication-Results headers (PR-7 fix pass, skeptic C1): pass the concatenation
 * (join with "\n", one header per line — RFC 5322 FOLDED continuation lines start with
 * whitespace and stay attached to their header). When several headers are present, ONLY the one
 * selectAuthResultsHeader picks is parsed — Gmail's own (authserv-id mx.google.com) wins over an
 * attacker-pre-attached forged header carrying `dkim=pass header.d=<From>; dmarc=pass`; with no
 * Gmail header, the FIRST (message-top) is used. A single-header input is parsed as-is.
 */
export function computeEmailAuthVerdict(input: {
  /** The raw Authentication-Results header value(s). "" / null when the header is ABSENT. */
  authResultsHeader: string | null | undefined;
  /** The From-header sender domain (senderDomain(mail)); org-domain is derived here. */
  fromDomain: string | null | undefined;
}): EmailAuthVerdict {
  const rawHeader = (input.authResultsHeader ?? "").trim();
  // MULTI-HEADER selection (C1 forged-header defense): split on newlines that start a NEW header
  // (next char non-whitespace — a folded continuation line starts with whitespace per RFC 5322
  // and stays attached), then prefer Gmail's own header. One candidate → parsed unchanged.
  const candidates = rawHeader.split(/\r?\n(?=\S)/);
  const header = candidates.length > 1 ? (selectAuthResultsHeader(candidates) ?? "") : rawHeader;
  const fromOrg = orgDomain(input.fromDomain);

  // NO auth headers at all → UNKNOWN. Never a downgrade (absent headers are the norm for legit
  // direct mail; punishing them cards every unauthenticated real remittance — recall death).
  if (header === "") {
    return { dkim: null, spf: null, dmarc: null, aligned: null, downgrade: false };
  }

  const dkim = readDkimSummary(header);
  const spf = readSpf(header);
  const dmarc = readDmarc(header);
  const clauses = readDkimClauses(header);

  // RELAXED DKIM alignment: is there a dkim=pass whose signing org-domain equals the From org?
  const passClauses = clauses.filter((c) => c.result === "pass");
  const hasAlignedPass =
    fromOrg !== "" && passClauses.some((c) => c.domain != null && c.domain === fromOrg);
  const hasAnyPass = passClauses.length > 0;
  // aligned: true = an aligned pass; false = pass(es) exist but NONE align; null = no pass to
  // align on (or no From org) — UNKNOWN, never a failure by itself.
  const aligned: boolean | null = hasAlignedPass ? true : hasAnyPass ? false : null;

  // POLICY. dmarc verdict first (Gmail already ran DMARC — authoritative when present).
  if (dmarc === "fail") {
    return { dkim, spf, dmarc, aligned, downgrade: true };
  }
  if (dmarc === "pass") {
    return { dkim, spf, dmarc, aligned, downgrade: false };
  }

  // dmarc missing / none / other (temperror/permerror): fall back to OUR OWN relaxed DKIM
  // alignment. Downgrade ONLY when a dkim=pass exists for a domain that does NOT org-align with
  // From AND no aligned pass exists — the forwarded-spoof shape (a valid signature from an
  // unrelated domain, nothing tying it to the claimed sender). An aligned pass, or NO dkim pass
  // at all (nothing to be suspicious of — same as absent), stays clean.
  if (hasAnyPass && !hasAlignedPass) {
    return { dkim, spf, dmarc, aligned, downgrade: true };
  }
  return { dkim, spf, dmarc, aligned, downgrade: false };
}
