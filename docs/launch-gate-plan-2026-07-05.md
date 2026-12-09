# Exago — Launch Gate Plan (refined)

**Date:** 2026-07-05 · **Refines:** [`prelaunch-audit-2026-07-05.md`](./prelaunch-audit-2026-07-05.md) + [`tms-v2-roadmap-2026-07-05.md`](./tms-v2-roadmap-2026-07-05.md)
**Status:** ACTIVE — this is the execution plan of record until all gate PRs + Phase 1 ship. Findings referenced by audit number (#N = section N of the audit doc).

## Key re-prioritization decisions (vs. the roadmap's Phase 0)

1. **Gate ≠ "the 11 Highs."** Four Mediums promoted into the gate: #13 (QBO double-bill), #14 (double-draw driver money), #21 (fabricated Paid status — same corruption class as the 247 wrongly-Paid loads reconciled by hand), #23 (OAuth state replay = cross-tenant QBO binding).
2. **#6 (silent $0 loads) is bleeding TODAY** — PR one, not item six. Isolation trio fires only on tenant #2, which doesn't exist yet. Tracks run in parallel; corruption fix does not wait behind security.
3. **#12 (loads pagination): NO quick ROW_CAP** — silent truncation of the ledger UI is worse than a slow page. Deferred to a real v2 pagination project.
4. **#35–37 (LOC splits): cut from pre-launch.** Doc-only change now (add to standards' acknowledged-debt list); split opportunistically when feature work touches those files.
5. **Roadmap never scheduled link-1's top-leverage item** (`needsReview` money-verify pass) — added as Phase 1.5. B1 lays its rail.
6. **Delivery gap ships before eBOL**, and hard-depends on D1 + B5 (never auto-email invoices until billed-predicate pinned and $0 invoices impossible).

## Launch Gate — 4 parallel tracks, 12 PRs

Each row = one branch → one PR → adversarial review (Track A/B) → CI green → merge → owner smoke via per-PR checklist. Worker reads its finding sections in the audit doc for exact file:line + failure scenario + fix direction.

### Track A — Tenant isolation (must merge before tenant #2 signs up)

| PR | Findings | Scope | Model |
|----|----------|-------|-------|
| A1 | #1, #33 | Server-mint fileKeys in drivers/documents upload; strip fileKey from create/update schemas; crypto.randomUUID in storage.ts; latent `Load.sourceDocumentKey` guard | Opus |
| A2 | #2, #19 | Owner-ceiling check in invitations POST (mirror members/route.ts:73-76); unit tests for 4 validate-route branches; accept-invite e2e | Sonnet |
| A3 | #3 | **Hybrid:** secrets (GEMINI_API_KEY, OPENROUTER_API_KEY) → env-only, delete DB read/write path; non-secret tunables (MODEL_TIER) stay in DB behind `PLATFORM_ADMIN_EMAILS` env allowlist | Opus |
| A4 | #23, #40 | OAuth state: TTL + nonce in signed payload, nonce in HttpOnly cookie at connect, matched at callback; reject callback whose realmId already bound to another org | Opus |

### Track B — Money correctness (B1 first — active corruption)

| PR | Findings | Scope | Model |
|----|----------|-------|-------|
| B1 | #6, #41 | Telegram money boundary: throw (→ Failed job w/ lastError) when grossRate present-but-garbage instead of persisting $0; parseDocument validation failure sets needsReview instead of silent raw fallback; margin range-validation in getDriverMargin | Opus |
| B2 | #5 | Due-date clear: send `null` not `""` from billing-view; route writes explicit null | Sonnet |
| B3 | #7, #14, #27 | Settlement route: re-read status inside FOR UPDATE tx, 409 if not Draft (or conditional-claim updateMany); **#7 test suite in same PR** (void-reversal, concurrent-claim 409, staleDraw 409); array .max caps | Opus |
| B4 | #10, #20 | qbo/client.ts: pg_advisory_xact_lock per-org refresh, double-checked re-read inside lock, one-retry-on-400 grace; storeTokens atomic single tx | Opus |
| B5 | #13, #21, #22 | qbo/invoice-sync.ts: atomic claim (`updateMany where qboDocId:null`) before POST; `TotalAmt > 0 && Balance === 0` before marking Paid, skip voided; `amount <= 0` → Skipped not retry-forever; real ItemRef | Opus |
| B6 | #24, #30, #42 | Telegram hygiene: checkRateLimit on voice/text + text length cap; snooze idempotency; branch on updateMany count before claiming success | Sonnet |

### Track C — Cache coherence (root cause: raw fetch bypassing TanStack)

| PR | Findings | Scope | Model |
|----|----------|-------|-------|
| C1 | #11, #25 | settlements-section onto real useMutation hooks; success invalidates loadsKey + deductionPlansKey + recurringDeductionsKey together. **Land after B3** (e2e stability) | Sonnet |
| C2 | #4 | contact-book onto useQuery(customersKey)/useMutation (new use-customers.ts); kill local useState list | Sonnet |

### Track D — Regression rails

| PR | Findings | Scope | Model |
|----|----------|-------|-------|
| D1 | #8, #16 | Extract BILLED_STATUSES/isBilled into src/lib/invoice.ts, import from route + billing-view; unit test incl. prod shape (status=Paid, invoiceNumber NULL → billed); e2e /invoices/[loadId] billed vs pending | Sonnet |
| D2 | #9 | Extract day-bucketing + broker-grouping into src/lib/billing-cron.ts; boundary tests daysLeft = -1, 0, 3, 4; grouping test | Sonnet |

**GATE = A1–A4, B1–B6, C1–C2, D1–D2 merged + owner-smoked. Then tenant #2.**

Ordering edges (only these): B1 first overall · B3 → C1 · D1 + B5 → Phase 1a. Everything else parallel.

## Fast-follow week (post-gate)

- F1 (Sonnet): #17 + #38 + #43 + #28 — logoKey regression test, toCSVDecimal tests, csvEscape formula-neutralize, report-templates try/catch.
- F2 (Sonnet): #18 — smoke+axe e2e for /reports, /jobs, /settings, /invoices/[loadId].
- F3 (Sonnet): #15 + #26 — scoped per-row rollback in useUpdateLoad; app-shell reuses useRetryJob.
- F4 (Sonnet): #31 + #32 + #39 — money-display hygiene + destructive-foreground token.
- Doc-only now: add data-table.tsx / reports/page.tsx / app-shell.tsx to standards' acknowledged-debt list.

## Deferred (with reasons — not silently dropped)

- #12 pagination → v2 project: proper cursor pagination + client paging. No quick cap (truncation risk in a billing ledger).
- #29/#34 magic bytes → later; audit itself notes served-as-png isn't directly exploitable.
- #35–37 LOC splits → opportunistic only.

## Phases 1–3 (refined vs. roadmap)

- **1a Delivery gap (first, days):** (1) capture broker email from rate-con at ingestion; (2) auto-email invoice PDF at generation w/ owner opt-out; (3) email driver statement on finalize. Depends: D1 + B5 merged.
- **1b eBOL v1 (parallel, ships second):** photos + signature + signed PDF; damage diagram deferred. Real-device QA before done.
- **1.5 Ingestion trust:** needsReview money-verify second pass (grossRate/VIN/loadNumber) + provenance span highlighting. Pulled up from Phase 2.
- **2 Agents, in order:** AR collections agent (needs delivery gap live + #21 payment truth) → reconciliation exception agent → eBOL damage AI (needs 1b photo volume).
- **3 unchanged:** factoring first; decide post-eBOL.

## Worker execution protocol (paste into every worker prompt)

1. **Read first:** your finding numbers' sections in `docs/prelaunch-audit-2026-07-05.md`, plus `AGENTS.md` and `docs/ENGINEERING_STANDARDS.md`.
2. **Invariants:** money = integer cents via `src/lib/money.ts` only; date-day math via date-utils; no `prisma db push`; no new `any`; thin routes, logic in lib; no drive-by refactors beyond the fix's scope.
3. **Definition of done:** tsc 0 errors · vitest green (529 baseline + new tests) · build passes · for runtime-behavior changes, one live observation proving the fix (Iron Law).
4. **Adversarial review pass** on every Track A/B PR (money/auth/concurrency).
5. **Deliverables per PR:** branch `fix/<track-id>-<slug>`, PR description citing finding #s, 3–5-line owner smoke checklist.
6. **Deviation rule:** if the audit's fix direction is wrong against live code, stop and report — do not improvise silently.

Model split: Opus 4.8 = concurrency/auth/money semantics (A1, A3, A4, B1, B3, B4, B5). Sonnet 5 = pattern-following with an in-repo template to copy (all others).

## Progress tracker

Mark on merge. Gate: [x] A1 (#123 merged 7f4e81d) [x] A2 (#124 merged 4a6ed80) [x] A3 (#125 merged 48a9dc1) [x] A4 (#126 merged c140a9e) [x] B1 (#117 merged 9bfe3de) [x] B2 (#118 merged f305c8a) [x] B3 (#119 merged 7f7dae5) [x] B4 (#120 merged f08789b) [x] B5 (#121 merged 2834c49) [x] B6 (#122 merged 863df18) [x] C1 (#127 merged c9d9d93) [x] C2 (#128 merged 8b81722) [x] D1 (#135 merged b2ec847) [x] D2 (#136 merged db70f4f)

**✅ GATE COMPLETE (2026-07-05): all 14 PRs merged (A1-A4, B1-B6, C1-C2, D1-D2). Tenant #2 unblocked — `PLATFORM_ADMIN_EMAILS` set in Vercel (owner-confirmed).**
Fast-follow: [x] F1 (#138 merged e69bd55 — CSV formula-injection guard #43 + export/error tests #38/#28/#17) [x] F2 (#141 merged 77eb9f4 — e2e for /reports,/jobs,/settings,/invoices/[loadId] #18; caught + fixed a real WCAG-AA contrast bug on 3 faint /60 labels) [x] F3 (#139 merged d0f2330 — row-scoped rollback #15 + job-retry de-dup #26) [x] F4 (#140 merged 53b5e95 — money.ts single-truth exports #31/#39 + themed --destructive-foreground #32) [ ] debt-list doc edit

**✅ FAST-FOLLOW F1–F4 COMPLETE (2026-07-05): 10 audit findings closed + 1 real a11y-contrast bug caught by F2's new coverage. Next: Phases 1a (delivery gap — deps D1+B5 both merged) → 1b → 1.5 → 2 → 3.**
