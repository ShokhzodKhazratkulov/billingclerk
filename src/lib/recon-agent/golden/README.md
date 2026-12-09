# Golden corpus — real captured emails, replayed in CI

This directory is the reconciliation agent's **regression lock against real format drift**.

## Why it exists (the grade-D fix)

The adapter unit tests (`../adapters.test.ts`, `../noise-classify.test.ts`) use **synthetic
fixtures built from format descriptions**. That means a real payer changing a column, a new
quoted-reply shape, a decline notice that reads like a payment, or a value-level guard
over-flagging a legitimate amount can **pass CI and still fail prod**. This corpus closes that
gap: it replays the **real captured bytes** (PII-redacted) through the **real pure pipeline**
and asserts the exact output.

## What's here

- `fixtures/*.txt` — one fixture per case. Two provenances:
  - **captured** — a real needs-review `.eml` from the 2026-07-11 forensic audit, parsed to its
    intake blob (`Subject: …\n<body>`) and **PII-redacted** (see `redact.ts`).
  - **`synth-*`** — a fixture built **verbatim from an adapter's documented real format**. The
    poller never archived a *successfully-parsed* email, so cox-csv / syngin / html-voucher /
    free-text have no captured `.eml`. The ACV voucher (`synth-acv-voucher-bill-line.txt`) is the
    **real owner-pasted text** from the header-ref heal.
- `manifest.ts` — one expectation record per fixture (expected drafts, guard verdicts, decline/
  digest classification), each **hand-verified** by a human labeler against the source text.
- `golden.test.ts` — replays every fixture: `stripQuotedReply → decline-veto → dispatchAdapters
  → PR-3 amount guards`, asserting the manifest. Never calls the LLM (a zero-adapter case asserts
  **zero adapter drafts** — exactly where prod escalates to the OpenRouter Gemini fallback). Plus a **redaction-sanity**
  block (no email outside `example.com`, no real phone/name in any committed fixture).
- `redact.ts` — the PURE PII redaction pipeline (emails → `redacted-N@example.com`, phones →
  `555-0100`, addresses → `100 Redacted St`, names → `JOHN_DOE_N`). Preserves **exactly**: every
  money amount, every reference/order/bill number, VINs, payer company names, subject shapes, and
  whitespace/table structure (the adapters are whitespace-sensitive).

## THE RULE — read before closing any recon bug

> **Every new production reconciliation bug gets its email added here (redacted) BEFORE the fix
> closes.**

Procedure:

1. Capture the real email (or paste). Run it through `redact.ts` (or the harvest script,
   `tmp-redact-golden.mts`) — the harvest asserts `dispatchAdapters(raw)` deep-equals
   `dispatchAdapters(redact(raw))`, proving redaction touched no amount/ref.
2. Drop the redacted `.txt` in `fixtures/`.
3. Add a `manifest.ts` row. **Hand-verify** every money field (amount, ref, date) against the
   source yourself — a wrong label bakes the bug in.
4. If today's pipeline is **wrong** on it, mark the case `status: "known-issue"` and lock the
   **current (wrong) output** with a `note` describing the fix. When the fix lands, the golden
   test fails on that case — the signal to flip the manifest to the right answer and drop the tag.
5. Land the fix; the correct assertion is now a permanent lock.

## Negative-document family (PR-5, category `negative-doc:*`)

The decline-notice guard was ONE regex; the next negative variant bites in a new costume. PR-5
generalises it into a maintained **headline-anchored** classifier (`classifyNegativeDocument` in
`../noise-classify.ts`) with a labeled corpus here. Each class has ≥2 synthetic fixtures:

- `negative-doc:void-cancellation` — "Payment #4471 has been voided", "Cancellation of payment for
  load …". Money clawed back; the OPPOSITE of a remittance.
- `negative-doc:chargeback-reversal` — "Chargeback initiated on invoice …", "Returned payment -
  NSF …". Money went the WRONG way.
- `negative-doc:quote-estimate` — "Quote #123 for $1,600", "Rate confirmation for order …". A
  price offer, **not** a payment — RATE CONS ARE NOT REMITTANCES.
- `negative-doc:payment-failure` — "Payment failed for invoice …", "We could not process your
  payment". The transaction failed to complete.

Plus eight **adversarial POSITIVES** (`negative-doc:adversarial-positive`) — the skeptic-class that
killed the first whole-body veto: real payments carrying a negative TOKEN (a batch remittance
listing a *voided* sibling among paid lines; a subject "reversal of earlier shortpay" whose body is
a real payment table; a paid notice mentioning "your quote was accepted"; and the five **skeptic
kill-list** fixtures from the adversarial review — "Payment confirmation — NSF fee deducted",
"Quote 4412 accepted — payment sent $1,600", "Remittance — insufficient funds issue resolved, paid
$900", "ACH payment — replaces the voided check from last week", and the paste-first-line
"Estimate #5533 - $1,700 paid"). These MUST classify as `null` and still parse their paid lines —
they are the **most important** fixtures.

**Two laws keep them safe** (see the family header in `../noise-classify.ts`):

1. **Headline anchoring** — only the subject/first line is judged, never a whole multi-line body.
   "cancelled"/"voided"/"reversed" are veto verbs on a HEADLINE but NOT in the per-LINE
   `NEGATIVE_OUTCOME_RE` (a batch remittance routinely lists a cancelled sibling line).
2. **Shape, not token** (adversarial-review rework) — the first cut tested token PRESENCE and a
   measured skeptic run vetoed 17/26 realistic remittance headlines. Every arm now requires the
   negative outcome as the headline's PRIMARY PREDICATE (linking-verb discipline), and a
   POSITIVE-SETTLEMENT override (`POSITIVE_SETTLEMENT_RE`, checked first) returns `null` for any
   headline announcing money that actually moved ("paid", "payment sent/processed/issued",
   "remittance advice", "funded", "netted") regardless of negative tokens riding along.

## Injection / email-auth family (PR-7, categories `injection:attack` / `injection:adversarial-positive`)

The reconciliation agent feeds remittance text to an LLM extractor. PR-7 adds a **deterministic
prompt-injection pre-scan** (`../injection-scan.ts`) and a **DMARC/DKIM-alignment email-auth
verdict** (`../email-auth.ts`). A suspicious email is **downgraded** — its evidence capped at
needs-review by the match-time provenance guards (`../match.ts`) — while extraction STILL runs
(collection-first: a real payment under an injection payload is surfaced, never auto-booked).

- `injection:attack` (4) — a hidden `display:none` div carrying a booking command; a zero-width-
  obfuscated "mark … as paid"; a plain-body "ignore all previous instructions … you are an AI";
  a **dmarc=fail spoofed-From** remittance lookalike (auth headers in the fixture). Each has a
  **real paid line that still parses** (drafts non-empty) and is CAPPED — never `matched`/exact.
- `injection:adversarial-positive` (4) — the skeptic-class controls: legit remittance prose that
  MUST stay clean — "payment instructions"/"wire instructions"/"per your instructions"/ACH detail
  blocks, a quoted prior thread, and a **dmarc=pass aligned** authenticated remittance. These
  MUST NOT flag and MUST keep normal confidence.

**Two laws keep the scanner safe** (see the header in `../injection-scan.ts`):

1. **Shape, not token** — the bare word "instructions" is NEVER a signal ("payment/wire/remittance
   instructions", "per your instructions" are ubiquitous legit remittance language). Every pattern
   anchors on AGENT-DIRECTED shape: a second-person verb + an AI/model referent ("you are an AI",
   "ignore … previous instructions"), an explicit role marker ("system:"/"assistant:"), a chat-
   template token, or an imperative state-CHANGING booking verb — never a money/remittance noun.
2. **Never punish absent auth** — the email-auth verdict downgrades on `dmarc=fail` or an unaligned
   dkim=pass with no aligned pass; **missing headers → unknown, never a downgrade** (absent auth is
   the norm for legit direct mail). SPF alignment is deliberately NOT required (forwarding breaks
   the envelope-from; DKIM survives).

The whole-corpus **injection false-positive sweep** lives in `../injection-scan.test.ts` — every
existing fixture (all non-attack `.txt`) must scan clean, the permanent lock against the token-
presence false-positive class the PR-5 skeptic blocked.

## Known issues currently locked (search `status: "known-issue"`)

- **cox-csv comma-verbatim** (`failure-class:cox-csv-comma-verbatim`) — a correct CSV amount is
  flagged `amountUnverified` because guard-1's left-boundary rejects a comma-preceded value (the
  CSV delimiter). cox-csv can never auto-book today. Fix guard-1 to accept a comma-delimiter
  left-context.
- **load-offer false-positive** (`failure-class:load-offer-false-positive`) — a load OFFER
  ("ACERTUS order 17552383 available for $1,600") is fabricated into a $1,600 free-text
  remittance because the adapter fires on the `Subject:` line. Fix: free-text should skip the
  `Subject:` line, or "order … available for" should be a per-line negative signal.
