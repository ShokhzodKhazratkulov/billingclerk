# Projection strategy — the 29 `AgentAction` write sites

**Gate:** plan line 48 — Phase 2 may not begin until every `AgentAction` writer has an explicit projection strategy. The static guard shipped (PR #308, `eslint.config.mjs:171-198`, already extended to the R2 files with per-file strategy notes). This is the other half.

## How to use this

Every site below is pre-assigned; read down the table and strike or edit anything you disagree with. Only three rows are marked **NEW CHOICE** — those are collected in *The decisions that are actually yours*, and they are the only part that needs your judgment rather than your signature.

### Count correction, up front

The inventory says 26 sites / 13 files. The current tree has **28 live sites / 17 files** (`grep -rn "agentAction\.\(create\|update\|updateMany\|upsert\)" src/`), plus one declared-but-unbuilt writer (MCP `propose_action`, plan line 1105) = **29 rows below**. The delta is entirely the R2 rewrite, which split `execute.ts` into four files. Relocations:

| Inventory said | Now lives at |
|---|---|
| `execute.ts` reply-approve claim | `src/lib/ar-agent/decide.ts:169` |
| `execute.ts` edit persist | `src/lib/ar-agent/decide.ts:288` |
| `execute.ts` terminal flip | `src/lib/ar-agent/finalize.ts:207` |
| `execute.ts` `reconcileSendingActions` (plan §18/Phase 4 cites `execute.ts:720` — **stale**) | `src/lib/ar-agent/finalize.ts:301` |
| `run.ts:791` stale-content expiry | `src/lib/ar-agent/proposal-hygiene.ts:202` |
| *(new, no inventory entry)* | `src/lib/ar-agent/send-dispatch.ts:188`, `:239` — lease CAS, **no `status` written** |

The five non-ar-agent files have not moved: every line number the inventory recorded for them still matches, re-read this pass.

---

## The assignment table

**A** = dual-write in the same tenant transaction · **B** = sweep/repair reconciles afterwards · **C** = not projected, no touch of any kind
**A\*** = A, but the writer must first be restructured so the affected ids are visible (see Decision 1)

| # | Site (file:line, function) | Writes | Strategy | Lifecycle | Mark | Why |
|---|---|---|---|---|---|---|
| **`src/lib/ar-agent/run.ts`** ||||||
| 1 | `run.ts:234` `runArAgentForOrg`, stale-by-age sweep | `Expired` | **A\*** | retire | **NEW CHOICE (D1)** | Predicate-scoped `updateMany` (`where: {status:"Proposed", createdAt:{lt}}`) — Prisma returns `{count}` only, no ids. Largest **AR** producer of Expired rows; system-wide, recon's sweeps (264 Expired) dominate in aggregate. |
| 2 | `run.ts:240` same tx, old-grain supersede | `Expired` | **A\*** | retire | **NEW CHOICE (D1)** | Same shape (`where: {entityType:"Financials"}`), same tx, same fix. Comment at `:228` says it drains to zero rows, but a match is still an open item that must retire. |
| 3 | `run.ts:558` `runArAgentForOrg`, propose loop | `Proposed` | A | **create** | RATIFY | The work item itself. `row.id` captured at `:570`; one `withOrg` (`:553`) batches the org. A create that isn't projected is invisible work — §4.3 hard invariant, target zero. |
| **`src/lib/ar-agent/execute.ts`** ||||||
| 4 | `execute.ts:444` `executeAction`, send claim | `Sending` | A | **update** → `Processing` | RATIFY | §7 line 625 maps `Sending → Processing` explicitly. Id-scoped CAS inside the claim tx (`:291-457`); nothing to decide. |
| 5 | `execute.ts:648` `dismissAction` | `Dismissed` | A | retire | RATIFY | Human rejection; own `withOrg` (`:644`), id known, audit shares the tx. §7: `Dismissed → Dismissed`. |
| **`src/lib/ar-agent/decide.ts`** *(new, R2)* ||||||
| 6 | `decide.ts:169` `approveReplyDecision`, claim flip | `Approved` | A | retire → Resolved | RATIFY | The §7 "resolved only after verification" caveat is satisfied in-tx: the `ArFollowUp` effect is written by `approveReplyAction` on the same `tx` (`:178`). Commit = verified. |
| 7 | `decide.ts:288` `decideAgentAction`, edit persist | `Edited` | A | **update** | **RATIFY strategy; D4 = lifecycle** | §7: `Edited → Open` — same bucket, row stays open. `applyEdit` (`execute.ts:686-709`) preserves `financialsId`/`customerId`/`level`/`context`, so an edit cannot change a decision-relevant fingerprint input. Plan line 413 makes bumping `version` here a gate violation. |
| **`src/lib/ar-agent/finalize.ts`** *(new, R2)* ||||||
| 8 | `finalize.ts:207` `finalizeSend`, terminal flip | `Approved` \| `AutoExecuted` | A | retire → Resolved **or** Blocked | **NEW CHOICE (D2)** | Two call paths — inline (`execute.ts:567`) and cron recovery (`finalize.ts:361`, no HTTP request in flight). Shares its tx with N `DunningEvent` creates, so the provider evidence needed to decide is right there. |
| **`src/lib/ar-agent/send-dispatch.ts`** *(new, R2)* ||||||
| 9 | `send-dispatch.ts:188` `renewArSendLease` | *(no status)* | **C** | none | RATIFY | `data: { sendLeaseExpiresAt: next }` — read the object; `status` appears only in the `WHERE`. No source state changes, so the projection has nothing to learn. |
| 10 | `send-dispatch.ts:239` `takeArSendLease` | *(no status)* | **C** | none | RATIFY | Identical shape. Pure concurrency plumbing. |
| **`src/lib/ar-agent/proposal-hygiene.ts`** *(new, R2 — was `run.ts:791`)* ||||||
| 11 | `proposal-hygiene.ts:202` `expireStaleContentCards` | `Expired` | A | retire | RATIFY | Already a **per-row guarded flip** on `c.id` inside one `withOrg` (`:146-229`), with the lost-race handling a dual-write needs. This is the pattern rows 1/2/12 should copy. |
| **`src/lib/ar-agent/reply-approve.ts`** ||||||
| 12 | `reply-approve.ts:460` `writePause`, leftover supersede | `Expired` | **A\*** | retire | **NEW CHOICE (D1)** | Predicate-scoped by broker, ids invisible. Also the one **collateral** retire: it fires inside row 6's tx and retires a *different* row than the one the request targeted. |
| **`src/lib/ar-agent/inbound.ts`** ||||||
| 13 | `inbound.ts:564` `ingestInboundReply` | `Proposed` | A | **create** | RATIFY | Broker reply needing triage. Shares its tx with the `BrokerReply` create (`:519-535`). Only AR writer with no decide/Telegram path — inbound webhook only. |
| **`src/lib/recon-agent/run.ts`** ||||||
| 14 | `run.ts:368` `expireRefetchedNoiseCards` | `Expired` | A | retire | RATIFY | Per-card id, own small `withOrg` per card. The dual-write goes **inside that same per-card tx** — never widen it, there is R2 fetch + MIME parse between the read and the write. |
| 15 | `run.ts:421` `expireNoiseCards` | `Expired` | A | retire | RATIFY | Per-card id-scoped flip (`id: card.id`, `:422`) inside one batch `withOrg`. No network I/O in the tx. |
| 16 | `run.ts:699` `expireStaleCards` | `Expired` | A | retire | RATIFY | Same shape, scoped to the swept evidence-id set. |
| 17 | `run.ts:736` `proposeCards` | `Proposed` | A | **create** | RATIFY | The recon work item. Projection insert must sit **inside the SAVEPOINT** (see cross-cutting rule 4). |
| **`src/lib/recon-agent/decide.ts`** ||||||
| 18 | `decide.ts:309` `flipGuarded` (5 callers) | `Dismissed` \| `Acknowledged` \| `Expired` \| `Approved` | A | retire | RATIFY | Strongest A site in the tree: `decideReconAction`'s whole body is one `withOrg` (`:114-277`) that already holds `markPaidTx` + `consumeEvidence`. §8.1's outcome truth for `recon_mark_paid` is written in that same tx, so commit = verified for all four values. |
| **`src/lib/recon-agent/gmail-poll.ts`** ||||||
| 19 | `gmail-poll.ts:1023` `surfaceNeedsReview` | `Proposed` | A | **create** | RATIFY | "Payment-shaped email, nothing extracted — go read it." Savepoint-wrapped; own `withOrg` (`:952`). |
| **`src/lib/recon-agent/llm-adjudicate.ts`** ||||||
| 20 | `llm-adjudicate.ts:516` `writeSuggestion` | *(payload only, no status)* | **C** | none | **NEW CHOICE (D3)** | `data: { payload: … }` — no `status` key. Changes what a human reads, not whether the item is actionable. |
| **`src/lib/gmail/recon-bridge.ts`** ||||||
| 21 | `recon-bridge.ts:305` `surfaceExhaustedMessage` | `Proposed` | A | **create** | RATIFY | OAuth-push equivalent of row 19. Shares its tx with the `gmailReconIngestion` terminal write. (Its `entityType:"GmailMessage"` is a sweep-visibility issue, not a projection-identity one — see cross-cutting rule 5 and *What I could not decide*.) |
| **`src/lib/verify-agent/decide.ts`** ||||||
| 22 | `decide.ts:91` dismiss branch | `Dismissed` | A | retire | RATIFY | One `withOrg` (`:79`) covers all three sites below; audit shares it. |
| 23 | `decide.ts:125` stale-content refusal | `Expired` | A | retire | RATIFY | System-detected staleness at decide time; returns 409, acknowledges nothing. |
| 24 | `decide.ts:149` acknowledge success | `Acknowledged` | A | retire → Resolved | RATIFY | The agent never mutates money (`decide.ts:3-4`), so there is no downstream effect to verify — resolution is immediate by construction. (Census: 0 `Acknowledged` rows to date; reachable, never fired.) |
| **`src/lib/verify-agent/run.ts`** ||||||
| 25 | `run.ts:273` `expireStaleCards` | `Expired` | A | retire | RATIFY | Per-card id-scoped flip (`id: card.id`, `:274`) inside one batch `withOrg` (`:255`). Highest-volume verify writer — 47 rows, ever (see cross-cutting rule 3). |
| 26 | `run.ts:329` `proposeCards` | `Proposed` | A | **create** (Review tier) | RATIFY | The only creator in this file. Per `na-policy-v1`, verification findings have no deadline → Review, `priorityAt = availableAt`, `priorityReason:"no-deadline"`, **no synthesized `businessDueAt`** (`SEC23_DECISION_BRIEF.md:64`). Savepoint rule applies. |
| **`src/app/api/agent-actions/bulk-dismiss/route.ts`** ||||||
| 27 | `route.ts:55` bulk dismiss (recon cards) | `Dismissed` | A | retire (≤100) | RATIFY | Ids come from the request and are org- and status-guarded in the `WHERE`; one `withOrg` (`:52`) with the audit row. Phase 2 line ~1224 requires this legacy bulk path be integrated transactionally — it already is. |
| **`src/app/api/recon-agent/noise/route.ts`** ||||||
| 28 | `route.ts:82` sender-noise sweep | `Dismissed` | A | retire (sender-scoped) | RATIFY | Ids computed in JS first (`matchIds`, `:78`) then `id: {in: matchIds}` — **already id-visible**, unlike rows 1/2/12. Note its tx is deliberately separate from the noise-list config write (`:55`); the dual-write rides the sweep tx, not both. |
| **not built — MCP** ||||||
| 29 | `propose_action` (does not exist; `src/lib/mcp/tools/` is read-only today) | `Proposed` | A | **create** | RATIFY (pre-declared) | Plan line 1105 already assigns it: "writes `AgentAction`; after projection dual-write ships, it also writes `NeedsAttentionItem` in the same tenant transaction." Line 1106: a duplicate returns the same open proposal and **never creates a second projection**. The eslint allowlist has no entry for it, so CI will stop it landing without a reviewed strategy. |

---


---

## ADOPTED 2026-08-04 (owner granted full autonomy; recommendations adopted unless objected to)

| Decision | Adopted |
|---|---|
| **D1** id-blind expiry writers (rows 1, 2, 12) | **A — restructure**, copying the per-row guarded loop already extracted into `proposal-hygiene.ts:194-213` |
| **D2** AR terminal flip (row 8) | **Branch on outcome.** `unknown` → `Blocked` + `executionState: Unknown`, keep the queue row. Everything else → `Resolved` |
| **D3** LLM suggestion write (row 20) | **C — not projected**, plus a registry rule that the suggestion block is NOT a declared fingerprint input |
| **D4** does a human edit bump `version`? | **YES, BUMP — this reverses the brief's recommendation. See below.** |
| **Rule 3** batch writers | **A wherever ids are in-tx**, overriding the measurements' B-leaning (83 open cards, 509 rows ever, one org — write amplification is trivial) |

### Why D4 reverses the recommendation

The brief recommends *no bump*, reasoning that `applyEdit` confines edits to prose/subject/note and plan §6's
example fingerprint inputs exclude prose. That is sound about the plan. It is wrong about the risk.

The stake, in the gate's own words: with no bump, **admin B can approve a card whose prose admin A just
rewrote, and send content B never read.** This organization has one owner and two admins, all of whom can
approve dunning (measured), so the race has real participants. The output is a customer-facing collections
email to a broker who owes money.

A `409` here is not a cost to be avoided — it is the entire feature. The CAS exists so that what you approve
is what you read. The brief's argument against bumping (avoiding spurious `409`s) is the correct argument
about *background* writers, which is exactly what D3 settles for the LLM suggestion sweep. A deliberate
human rewrite is the opposite case: it *should* invalidate a second reviewer's stale view.

Cost accepted: an edit-then-approve flow by the same person must refetch before approving. That is one
client refetch, against a broker receiving prose nobody approved.

**Owner: this is the one adopted answer that departs from the brief's own recommendation. Say the word and
I will flip it back to no-bump.**

## The decisions that are actually yours

### D1 — The three id-blind expiry writers (rows 1, 2, 12)

**The question:** `run.ts:234`, `run.ts:240` and `reply-approve.ts:460` flip rows by predicate, so Prisma hands back `{count}` and a dual-write has nothing to key on. Restructure them so the ids are visible (A), or leave them and let the repair sweep reconcile (B)?

**Recommendation: A — restructure, by copying the loop the R2 split already extracted into `proposal-hygiene.ts:194-213`.** Same subsystem, same race semantics (`count === 0` ⇒ someone else won the row ⇒ don't retire), roughly ten lines per site. `reply-approve.ts:460` is bounded to ~0-1 rows per broker by the `existingProposalBlocks` guard, so its loop is trivial.

**What breaks if you choose B:** expiry is 80% of every `AgentAction` row ever written (409 Expired of 509 total; for AR alone, 98 of 108), and `run.ts:234` is its single largest producer. Under B the most common transition in the system is the one the projection learns last — so between sweeps the queue is wrong in exactly the direction that matters: it shows dunning work that no longer exists. B also turns the Phase 2 gate ("zero unexplained source/projection drift", plan line ~1240) into a claim about the sweep's cadence rather than about the writers, which is the weaker thing to be able to prove.

**What it costs you:** an edit to `run.ts`, which the R2 fix just rewrote, and N single-row statements instead of one `updateMany`. Measured N is single digits.

### D2 — What an AR send's terminal flip resolves to (row 8)

**The question:** `finalize.ts:207` flips `Sending → Approved`/`AutoExecuted` whether or not the provider ever answered. Does the projection resolve the item on that flip, or branch on the `DunningEvent.outcome` written in the same transaction?

**Recommendation: branch.** `outcome === "unknown"` → `state = Blocked`, `executionState = Unknown`, **keep the queue row**. Every other outcome is a determined fact → `Resolved`, with `outcomeCode` = the outcome and `outcomeRef` = the `DunningEvent`/`sendAttemptId`. The union already draws this line for you: `outcome.ts:31-33` documents `unknown` as "possibly dispatched; no provider answer. NEVER upgraded by assumption," and `decideReconciledOutcome` (`finalize.ts:434-490`) genuinely returns it. Plan line 633 requires it: stuck `Sending`, provider timeout and missing ledger evidence "become `Blocked + Unknown`, never success."

**What breaks if you resolve unconditionally:** the queue tells you a reminder was sent when nobody can prove it was — the precise fabrication `send-dispatch.ts:206-213` says the R2 change exists to remove. You would re-open it one layer up.

**The cheap half you get for free:** `failed` and `not-sent` are safe to resolve, because neither is in `OUTCOMES_POSSIBLY_REACHING_BROKER` (`outcome.ts:85`) — no cooldown trace, so the next cron pass re-proposes the broker on its own.

**Worth knowing:** plan line 1290 schedules "unlock `reconcileSendingActions`" as Phase 4 work and cites `execute.ts:720` writing `outcome = "sent"` / "send assumed delivered". That code no longer exists — the R2 fix already deleted it, `"sent"` is not in the union, and an eslint rule forbids the literal. This decision is the projection-side half of a change that has already landed.

### D3 — The LLM suggestion write (row 20)

**The question:** `llm-adjudicate.ts:516` writes only `payload` on an already-open recon card, adding an AI-suggested match. Project it (A/update) or ignore it (C)?

**Recommendation: C — and add an explicit registry rule that the suggestion block is *not* a declared fingerprint input for `recon_unmatched`.** The projection stores no payload by design (plan line 408) and `version` increments only when `sourceFingerprint` changes — plan line 413 calls that a gate, because bumping on every background write "would `409` every open decision on the page." A Bedrock sweep touching up to 25 cards per cron tick is exactly that background writer.

**What breaks if the suggestion is treated as decision-relevant:** an operator reading a card gets a stale-decision 409 because a model wrote a hint, and the "stale-at-decision rate" release metric (plan line 234) starts measuring the model instead of the business.

**What breaks if C is wrong:** the queue index does not know a suggestion exists. Acceptable — the detail panel reads the source row, not the projection, and the suggestion changes nothing about whether the item is actionable or who may act.

---

## Cross-cutting rules

1. **Strategy C is far narrower than its description sounds — and this is the one place this document could get you hurt.** "Produces no queue row" is not the same as "the projection may ignore it." An expiry writer creates nothing *and must still retire something*; if it doesn't, the queue shows work that is already done, which is plan line 240's drift failure. Only **3 of 29** sites are C, all for the same measured reason: they write no `status` at all (`send-dispatch.ts:188`, `:239`, `llm-adjudicate.ts:516`). Every expiry and dismiss writer is **A with a retire lifecycle**. Given that 409 of 509 rows ever written are Expired, marking the expiry writers C would make the queue mostly stale within days.

2. **The transaction rule is already satisfied everywhere; the real discriminator is id-visibility.** Inventory §3.2 plus `src/lib/with-org.ts:47-77`: every one of the 28 live sites runs inside `withOrg`, which unconditionally opens a `$transaction`, even for a single statement. **No writer is disqualified from A for lack of a transaction.** Exactly three are disqualified for lack of ids (D1). The rest can dual-write with zero restructuring.

3. **Batch size is not a reason to prefer B here, and the numbers say so.** Six sites write N rows per call. N is bounded by the open-card count at every one of them, and the measured open-card count across all three agents is **83**. The entire production history is 509 rows in one organization. Recommend a single rule: **A wherever the transaction already holds the affected ids; B only where it does not** — which, after D1, is nowhere.

4. **Savepoint discipline for the four creators.** Rows 17, 19, 21 and 26 wrap their insert in a `SAVEPOINT` to survive a concurrent `P2002` (`verify-agent/run.ts:327,344` is the clearest example). The projection insert must sit **inside** the savepoint. Outside it, a rolled-back create leaves an orphan projection row, and `@@unique([orgId, sourceType, sourceId])` (plan line 396) then makes the *next* legitimate attempt fail.

5. **Key the projection on `AgentAction.id`, never on `(entityType, entityId)`.** Plan line 396's unique key is `(orgId, sourceType, sourceId)` — that *is* Phase 1's "every source identity maps to at most one projection" (line 1202). Keying this way also disarms the `entityType` split at `recon-bridge.ts:310` (`"GmailMessage"`) versus `gmail-poll.ts:1028` (`"Document"`): it stays a sweep-visibility question, not a duplicate-projection one.

6. **One write retires a row the request never named.** `reply-approve.ts:460` expires the broker's leftover dunning proposals inside the *same* transaction in which `decide.ts:169` approves a completely different row. A helper keyed on "the row this decide call targeted" misses it silently. The Phase 2 projection helper must take a **set** of affected ids, not one id.

7. **`na-policy-v1`'s Monitor tier is not strategy C — it never reaches a write site.** A cooled-down or grace-period or promise-paused broker gets `null` back from the proposer (`propose.ts:245`, `:320`), so no `AgentAction` is written at all. Monitor is the *absence of a writer*; C is a write that happens and is deliberately ignored. Conflating them would invite someone to "implement Monitor" by suppressing a projection row for work that does exist — and `na-policy-v1` explicitly creates no `suppress` verb.

8. **After this, a projection bug can abort a money write.** Every A site rides an existing transaction, including `recon-agent/decide.ts:309`'s (which holds `markPaidTx`), `inbound.ts:564`'s (which holds the `BrokerReply` create) and `finalize.ts:207`'s (which holds N `DunningEvent` creates). That is the correct trade for consistency, but it makes the projection helper's totality a safety property: no throw on an unmapped status (map to `Blocked` per §7's catch-all), no network I/O, no unbounded payload copy, no clock reads that can differ from the caller's frozen `now`.

---

## What I could not decide for you

1. **Edited AR drafts never expire.** `run.ts:234`'s age predicate is `status: "Proposed"` only, but an edit sets `"Edited"` (`decide.ts:288`) and `EXECUTABLE_STATUSES = ["Proposed","Edited"]` (`execute.ts:170`). `proposal-hygiene.ts` does cover `Edited`, but only on content drift, never on age — so a hand-edited draft that stays factually valid is immortal, and under the signed FIFO-within-tier order it parks at the top of its tier forever. The census reports no `Edited` rows today, so this is latent, not live. **Should an edited draft age out at 7 days like a proposed one?** If yes, it is a one-word predicate change in the exact statement D1 already rewrites.

2. **The push-bridge cards have no automatic exit.** `recon-bridge.ts:305` writes `entityType: "GmailMessage"`, while all three recon auto-expiry sweeps and the noise route filter on `"Document"`. Those cards can only be cleared by an explicit per-card decide or the entityType-agnostic bulk-dismiss. Harmless for the projection, but it means the queue will accumulate a class of item nothing ever retires. **Do you want them swept like the others, or is "a human must look at this, permanently" the intent?**

3. **Should a provably `failed` send come back as new work?** I recommend resolving it (the system self-heals — no cooldown trace, so the next pass re-proposes). But "the reminder to your slowest-paying broker bounced" may be something you want on the same day rather than tomorrow.

4. **Whether Phase 2 backfills the 426 terminal rows or only the 83 open ones.** The plan says open first, then terminal history labeled "legacy outcome not retroactively verified." I have no measurement showing the terminal half earns its storage or its query cost, and it is 84% of the table.