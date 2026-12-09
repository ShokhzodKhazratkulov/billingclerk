# §23 Owner Decision Brief — Needs Attention, Phases 1–2

**Status: SIGNED 2026-08-04 by Umidjon Saidkhujaev. Policy version `na-policy-v1` is active.**

> **All three decisions signed.** The four open judgment calls were answered as follows:
>
> | # | Question | Signed answer |
> |---|---|---|
> | 1 | Operating timezone | **`America/New_York`** |
> | 2 | Ladder levels 3–4 tier | **Now** (as recommended) |
> | 3 | `accountant` may acknowledge non-money exceptions | **Deny** (matches shipped behaviour) |
> | 4 | Legacy cron dunning loop | **Delete outright** (as recommended) |
>
> Ratified as written: calendar clock (UTC-indexed), no synthesized deadlines, Monitor produces no queue
> row, **no `suppress` verb is created**, and autonomy stays `draft-only` with an effective auto-send
> ceiling of **0**.
>
> Signing did **not** enable any autonomous send. Item 4 is now an outstanding work item: the legacy loop
> at `cron/billing/route.ts` + `delivery-prefs.ts` must be deleted, not merely left off.
>
> This block is the record of what was signed. `na-policy-v1` is frozen from here — amendments land as a
> new version module, never as an edit to this file (see *Policy version*, below).

---

**Original status:** draft for signature. Read-only research pass; no files created or changed.
**Branch under study:** `feat/needs-attention-phase1` @ `4689a17`…`0b83c5f` (scaffolding), against shipped `main` behaviour.
**Citation scope:** every `src/lib/needs-attention/*` path below exists **only on that branch, not on `main`** (PR #308, unmerged). A verifier checking these against `main` will find nothing and should not read that as fabrication.

---

## How to use this

Every row below is pre-filled and marked **RATIFY** (the system already behaves this way — file:line given, you are confirming shipped reality) or **NEW CHOICE** (nothing in the codebase decides this — a recommendation and its tradeoff are given). Read down each table, strike or edit anything you disagree with, and sign; nothing here needs to be written from a blank page.

### Two facts that shape everything below — read these first

1. **This is a one-organization, effectively one-role system today.** Six roles exist in code, but *every* agent-decide route in the repo is `requireRole(["admin"])` (`src/app/api/agent-actions/[id]/decide/route.ts:31`, `src/app/api/verify-agent/[id]/decide/route.ts:26`), and owner bypasses all checks (`src/lib/require-role.ts:28`). Nobody but owner/admin can decide anything, ever. **Measured against production 2026-08-04:** the single org is `org_default` / *JKX Logistics LLC*, with **3 members — 1 `owner` and 2 `admin`**, and nobody in `dispatcher`, `accountant`, `driver` or `readonly`. So all three people can currently approve dunning and money decisions, and no member today is affected by any row of the matrix below. **Decision 2 is therefore ~90% forward-looking**: it is a contract for the org's second and third employee, not a description of current daily friction. Sign it fast; do not over-engineer it.
2. **Almost nothing in Decision 1 is ratifiable.** One shipped agent (AR collections) has real deadline math. Verify and recon — **78 of the 85 open items** in the plan's own baseline (plan line 81–84) — carry *zero* time-based urgency anywhere in the code (`src/lib/verify-agent/run.ts:83-91`, `src/lib/recon-agent/run.ts:240-321` expire on *condition change*, never on age). Decision 1 is mostly genuine authorship. Decision 3 is the opposite — almost pure ratification, with one live hazard.

---

## Decision 1 — Priority tiers (Now / Today / Review / Monitor)

### 1a. The tier table (the signable spine)

| Tier | What lands here | Business event that starts the clock | Deadline | Status | Evidence / rationale |
|---|---|---|---|---|---|
| **Now** | (1) A real deadline already breached; (2) an external effect mid-flight awaiting confirmation; (3) unbooked money with a unique trusted candidate; (4) a broker asserting payment or disputing (`reply-claims-paid`, `reply-dispute`); (5) dunning ladder level 3–4 | Per source — table 1b | Already past, or same operating day | **NEW CHOICE** | Plan §11 names the three Now conditions (plan line 955). No shipped code assigns any item a tier. The *ladder level* is shipped (`src/lib/ar-agent/propose.ts:273-276`); the level→tier mapping is invented here. |
| **Today** | Dunning ladder level 1–2; recon short-pay / over-pay exception acknowledgements; `reply-promise` (create the follow-up before the promised date passes) | Per source — table 1b | End of the current operating day | **NEW CHOICE** | Same. Recommended because these have a real cutoff but no money moves if they slip one day. |
| **Review** | Ambiguity and incomplete evidence (`recon_ambiguous`, `recon_unmatched`, `recon_needs_review`), all verification mismatches, MCP `chat_proposal`, and **every item with no real deadline** | n/a — no clock | none | **NEW CHOICE** (but see 1d) | `noDeadlineTier` is already an injected policy field, deliberately not hardcoded: `priority.ts` `PriorityPolicy.noDeadlineTier`, doc'd "Injected rather than hardcoded to `Review` — a signed policy may choose differently." |
| **Monitor** | Cooled-down invoices; invoices still inside the broker's norm grace; promise/dispute-paused ladders. **Never a queue row** — a health fact only | n/a | n/a | **RATIFY** (no-card behaviour) + **signed forward** (health surface) | The *no-card* half is exactly what ships; the *health-fact* reading is forward-looking — no Monitor surface exists today and the scaffolding's `AttentionTier` deliberately excludes it. Shipped: `propose.ts:193` returns `null` inside `SEND_COOLDOWN_DAYS` (4d, `:89`); `propose.ts:257` returns `null` inside `NORM_GRACE_DAYS` (3d, `:86`); `reply-approve.ts:228,248` sets `ArFollowUp.pausedUntil` (promise +2d, dispute +14d, `:58,:65`) and the scan skips it (`prisma/schema.prisma:2152-2154`). Today these produce **no card at all** — the correct Monitor semantics, already shipped. |

**Note on Now:** condition (2), "external effect mid-flight," has no producer today — the Resend attempt ledger is a Phase 4 build (plan §9). It is signed forward, not ratified.

### 1b. The business event that starts each SLA, per source

| Source | Clock-start event | Status | Evidence |
|---|---|---|---|
| AR dunning (`send-dunning-email`, `flag-for-call`) | `Financials.dueDate` — itself stamped at the instant a human flips the load to **Delivered** | **RATIFY** | `src/lib/load-status.ts:85-91` — `applyDeliveredPatch` calls `calculateDueDate(now, terms)` on `isBecomingDelivered`. Note precisely: the clock starts at *the moment the status was saved*, not at `deliveryDate`. Downstream, `daysPastNorm = daysPastDue − brokerNorm` drives the ladder (`propose.ts:273-276`). |
| Invoice → Overdue promotion | `dueDate < startOfDayUTC(now)`; COD (`paymentMethod != "BILL"`) never enters AR | **RATIFY** | `src/lib/billing-cron.ts:55-73` (`deriveOverdueUpdate`). "Due today" is explicitly *not yet* overdue. Reversible: `deriveOverdueDemoteUpdate` at `:101-110` un-breaches an item. |
| Broker reply (`reply-*`) | The reply's receipt instant | **NEW CHOICE** | No deadline exists on any reply row today. Recommended because a human wrote to you and is waiting — that is a genuine external cutoff, not an invented one. Recommended deadline: **receipt + 1 calendar day**. |
| Recon (`recon_*`) | **None. Recommend: no clock at all.** | **NEW CHOICE** | Nothing shipped. The tempting choice — "evidence received + N days" — is a manufactured urgency; a remittance PDF does not expire. Recommend recon items carry no `businessDueAt` and land in Review, *except* `recon_mark_paid` with a unique trusted candidate, which is Now on impact (unbooked money), not on a clock. |
| Verify (`money-verify`) | **None.** | **NEW CHOICE** | `verify-agent/run.ts:83-91` has no age concept. A discrepancy between a document and the ledger has no deadline. Review. |
| MCP `chat_proposal` | **None.** | **NEW CHOICE** | Review. |

### 1c. Staleness / expiry

**RATIFY:** one flat 7-day expiry, uniform across every AR ladder level — `STALE_PROPOSAL_DAYS = 7` (`src/lib/ar-agent/run.ts:69`, comment at `:68`), applied at `run.ts:202-207`. Verify and recon have no age expiry at all. **Recommendation: keep it flat; do not add per-tier expiry windows.** A Now item that expires *faster* than a Review item is how consequential work silently disappears, and the measured ratio is already alarming — 98 Expired vs 5 Proposed / 3 Approved / 2 Dismissed for `ar-collections` (this session's prod read; the plan's own trailing-30-day figure was 403 expired vs 17 decided, plan line 87). Expiry is already the dominant outcome. Making it sharper for urgent items makes it worse.

### (a) Business clock or calendar clock — **RECOMMEND: calendar days, UTC-indexed, everywhere in tier math.**

**Today:** all recurring comparisons are pure calendar days on a UTC day index. `dayNumberUTC` is documented as "the SINGLE authority for day-granular date math across the app" (`src/lib/date-utils.ts:12-14`); `propose.ts`, `billing-cron.ts` and `execute.ts:327` carry no business-day parameter at all. Business-day math exists in exactly **one** place: `calculateDueDate`'s `"X Business Days"` / `"quick"` terms branch (`date-utils.ts:234-294`), a one-time clock-*start* calculation. **RATIFY the calendar clock; leave `calculateDueDate` untouched.**

Why this is the right pick and not just the incumbent: the business-day path depends on `US_HOLIDAYS_2025_2027`, a hand-maintained array whose own comment reads *"EXTEND ANNUALLY: a year missing from this list silently treats its holidays as business days"* (`date-utils.ts:220-229`). It runs out at the end of 2027. Wiring tier urgency to it buys a silent, dateable failure. Calendar days have no such dependency.

### (b) Organization timezone — **no such field exists. RECOMMEND: sign a literal zone string in the policy; do not add the column yet.**

**RATIFY the absence:** `Organization` in `prisma/schema.prisma` has no timezone column; grep for `timeZone` across `src/lib` + `src/app` returns exactly one non-test hit, a hardcoded `{ timeZone: "UTC" }` display formatter (`date-utils.ts:44`). The plan asks you to sign a policy against a field that does not exist.

**Recommendation:** `PriorityPolicy.timezone` is already a required, eagerly-validated IANA string injected by the caller (`priority.ts` `assertUsableTimeZone`) — so the v1 policy fixture carries the literal **`"America/New_York"`**, hardcoded, no migration. Add `Organization.timezone` when organization #2 onboards, and make that migration part of the multi-tenant work rather than this one.

- *Cost of this pick:* one string to change when a second org arrives, and a wrong guess about your operating zone silently shifts the Today/Review boundary by a few hours.
- *Cost of the alternative (UTC now, defer):* free, but the "same calendar day" boundary flips at 7–8pm your local evening, so a genuinely-due-today item rolls into a different tier while you are still working. Worse for one user.
- *Cost of adding the column now:* a migration, an onboarding field, a backfill, and an RLS-covered column, to serve one row. Not worth it.

**This is the one item requiring a business fact I cannot measure — confirm your operating zone.**

### (c) Tie-breakers within a tier — **RECOMMEND: adopt the plan's literal total order; accept that this flips today's queue from newest-first to oldest-first.**

Encode exactly: **`priorityRank ASC, priorityAt ASC, createdAt ASC, id ASC`.**

- Already built and enforced: `compareAttentionOrder` (`priority-order.ts:63-70`), with `id` compared by UTF-16 code unit, never `localeCompare` (`:49-57`), and `sortAttentionOrderStrict` throwing on any tie or non-finite key (`:80-110`). Totality is not optional: keyset pagination over a non-total order silently skips or repeats rows.
- **Visible behaviour change, stated plainly:** today's live queue is `orderBy: { createdAt: "desc" }` (`src/app/api/agent-actions/route.ts:93`) — newest first, no secondary key at all. The new order is oldest-first within a tier. **This is a feature, not a regression.** Newest-first plus a flat 7-day expiry is precisely the mechanism that produced 98 expired to 5 open: the oldest item is the least visible and the closest to vanishing. FIFO within a tier puts aging pressure where it belongs.

### (d) Items with NO real deadline — **RECOMMEND: `noDeadlineTier = "Review"`, `priorityAt = availableAt`, and never synthesize a deadline.**

Encode: when both `businessDueAt` and `slaDueAt` are null, the item is Review with `priorityReason: "no-deadline"`, and it sorts FIFO by when it became actionable. This is already the scaffolding's shape — `priority.ts` `computePriority` sets `priorityAt = operativeDueAt ?? input.availableAt`, and `classifyTier` returns `policy.noDeadlineTier` with reason `"no-deadline"`.

**The trap, named:** deriving a deadline from `createdAt` to make an item sortable. The plan forbids it in one line (plan line 960: *"Do not derive 'overdue' from `createdAt`"*), and `priorityAt` already exists precisely so an item can be *ordered* without being *deadlined*. Do not add a synthetic `businessDueAt` anywhere.

**Consequence you should see coming and accept:** under this rule, all verify + all recon-review + all chat proposals land in Review — roughly **78 of 85** open items in the measured baseline. Review will be, by a wide margin, the biggest bucket, and Now/Today will often be empty. **That is the honest and correct outcome.** The remedy for a large Review bucket is per-kind filtering and better evidence (plan §12's `kind` query param), never manufactured urgency. If, six weeks in, Now is empty every morning, that is a true report about the business, not a bug in the tiering.

---

---

### ✍️ Decision 1 sign-off

☐ **Sign as written**  ☐ **Sign with the amendments marked above**

Timezone string: `____________________`  (recommended `America/New_York`)
Ladder L3/L4 tier: ☐ Now (recommended)  ☐ Today

---

## Decision 2 — Role × action × consequence

**Read this paragraph before the matrix.** Six roles exist in code (`src/lib/role-types.ts:2`: owner, admin, dispatcher, accountant, driver, readonly — two more than the plan names), stored per *org membership*, not per user (`prisma/schema.prisma:307-311` — `UserOrganization.role String @default("owner")`, doc-commented `owner | admin | dispatcher | accountant | driver | readonly`), and genuinely enforced across 90+ routes. But for agent decisions the system collapses to two states: **owner/admin decide, dispatcher/accountant view, driver/readonly cannot see the queue at all.** With one live organization, this matrix is a forward-looking contract. Sign it as such.

### 2a. The matrix

| Role | view | acknowledge | approve | dismiss | suppress |
|---|---|---|---|---|---|
| **owner** | allow · RATIFY | allow · RATIFY | allow · RATIFY | allow · RATIFY | allow · **NEW CHOICE** |
| **admin** | allow · RATIFY | allow · RATIFY | allow · RATIFY | allow · RATIFY | allow · **NEW CHOICE** |
| **dispatcher** | allow · RATIFY | **deny** · RATIFY | **deny** · RATIFY | **deny** · RATIFY | **deny** · NEW CHOICE |
| **accountant** | allow · RATIFY | **deny** · RATIFY | **deny** · RATIFY | **deny** · RATIFY | **deny** · NEW CHOICE |
| **driver** | **deny** · RATIFY | deny · RATIFY | deny · RATIFY | deny · RATIFY | deny · NEW CHOICE |
| **readonly** | **deny** · RATIFY | deny · RATIFY | deny · RATIFY | deny · RATIFY | deny · NEW CHOICE |

**Evidence.** view: `requireRole(["admin","dispatcher","accountant"])` at `src/app/api/agent-actions/route.ts:57`. approve/dismiss: `requireRole(["admin"])` at `src/app/api/agent-actions/[id]/decide/route.ts:31` and `bulk-dismiss/route.ts`. acknowledge: `requireRole(["admin"])` at `src/app/api/verify-agent/[id]/decide/route.ts:26` — a genuinely distinct verb (`decision: "acknowledge" | "dismiss"`). owner bypass: `require-role.ts:28`. Plan §8.1 independently specifies "owner/admin" for every money and email row — plan and code agree, so this is a clean ratification, not a coincidence.

**Two things I will not launder as ratifications:**

- **`suppress` does not exist.** Nothing in `src/lib` or `src/app` implements suppression as an authorization verb. The nearest thing is `bulk-dismiss`, which is N dismissals at once and structurally excludes money-bearing action types from its `WHERE` clause (`bulk-dismiss/route.ts:35-39` for the excluded-type const and `:55-62` for the `WHERE`; the doc comment is at `:10-15`), and `POST /api/recon-agent/noise`, a per-sender noise list. **Recommendation: do not create a `suppress` verb in this rollout.** Sign it as owner/admin-only-if-ever-built, and let `dismiss` carry the whole load. A second, subtly-different hiding verb is how work disappears twice.
- **`readonly` cannot see the queue.** That reads wrong for a role of that name. **Measured: no member holds it** (the live org is 1 owner + 2 admins), so nobody is affected today — but widening `view` is a real disclosure decision the moment somebody is. **Recommendation: leave denied for v1.**

### 2b. Non-role principals — the headline of Decision 2

| Principal | view | acknowledge | approve | dismiss | Status |
|---|---|---|---|---|---|
| **Telegram allowlist** (`ALLOWED_TELEGRAM_IDS`) | allow | allow | **allow** | **allow** | **RATIFY — and this is a hole** |
| **MCP session** | allow (read tools) | deny | deny | deny | RATIFY (by structural absence) |

**The Telegram inline-button path calls the identical `decideAgentAction()` executor as the web route, and `requireRole` is never called on it.** The actor is built by `systemActor(orgId, "telegram", from.id)` which hardcodes `role: "system"` (`src/lib/audit.ts:99-107`); authorization is entirely an env-var phone-number allowlist, documented as such at `src/lib/telegram/org-context.ts:29-40`. Concretely: **whoever's Telegram ID is in that env var can approve or dismiss AR dunning regardless of what org role, if any, their account holds** — and revoking their org role does not revoke that ability.

> **Recommended signed rule (encodable in one line):** the Needs Attention decide endpoint accepts `Actor.channel` of `"web"` only in v1; Telegram's existing legacy `AgentAction` buttons are left untouched and are *not* extended to Needs Attention items until the Telegram sender is resolved to a live `UserOrganization` row and run through this same matrix. The mapping input already exists — the userId is stored as `system:telegram:<id>`.

Do not sign "approve is admin-only" without this carve-out. As shipped, that sentence is false.

**MCP** is denied by construction, not by convention, and this is worth ratifying explicitly: `MCP_TOOL_DEFINITIONS` is a frozen six-tool read-only list (`src/lib/mcp/registry.ts:47-55`); handlers receive only `read()`; `McpReadDatabase` is typed from an 8-method read allowlist and the runtime facade is `Object.create(null)` + `Object.freeze`, so mutation members *do not exist on the type or the object* (`src/lib/mcp/read-context.ts:60-128`). **Sign: MCP proposes and reads; MCP never decides. Add the test.**

### 2c. Denial codes — **NEW CHOICE. There is no code vocabulary today.**

Every denial today is an HTTP status plus a hand-written `{error: "..."}` string, keyed only by a TypeScript `result.kind` switch. The plan already names the *statuses* it wants (plan lines 897–900: `403` role/policy, `409 stale`, `409 already_decided`, `409 unknown`, `422 blocked`) and reserves a `denialCode: string | null` DTO field (plan line 820) — but the closed set is unwritten.

Recommended minimal closed set (RATIFY column = the shipped response this formalizes):

| `code` | HTTP | Meaning | Shipped shape it formalizes |
|---|---|---|---|
| `unauthenticated` | 401 | no session | RATIFY — `require-auth.ts:22` |
| `no_active_org` | 403 | authenticated, no active membership | RATIFY — `require-auth.ts:92` |
| `role_denied` | 403 | role not in the signed set | RATIFY — `require-role.ts:31-34` (already returns `need`/`have`) |
| `membership_revoked` | 403 | membership/role lost between check and effect | NEW (see 2d) |
| `channel_denied` | 403 | this actor channel may not take this decision | NEW (Telegram/MCP) |
| `not_found` | 404 | no such item in this org | RATIFY |
| `already_decided` | 409 | another actor won | RATIFY — `execute.ts` result kind |
| `stale_content` | 409 | the underlying finding changed | RATIFY — `verify-agent/decide.ts:63` |
| `stale_version` | 409 | version/fingerprint CAS lost | NEW (plan §11) |
| `agent_disabled` | 409 | kill switch | RATIFY |
| `blocked_by_policy` | 422 | evidence or action-contract refusal | NEW (plan §10.4) |
| `malformed_payload` | 400 | schema rejection | RATIFY |

> **Rule an implementer can encode:** every refusal returns `{ code: <one of the closed `DENIAL_CODES`>, error: <human sentence>, need?, have? }`; clients branch **only** on `code`, the sentence is display-only, and adding or renaming a code requires a policy-version bump.

### 2d. Effect-time re-validation — **NEW CHOICE (partially ratifiable).**

**RATIFY what is real:** membership *is* re-read from the database on every decide request, uncached — `requireRole` → `requireOrgSession` runs a fresh `userOrganization.findFirst({ status: "active" })` per call (`src/lib/require-auth.ts:55-68`); there is no session-cached role anywhere. **NEW CHOICE for what is missing:** nothing re-reads `UserOrganization` *inside the write transaction*. `grep userOrganization` across `execute.ts`, `reply-approve.ts`, `verify-agent/decide.ts` returns zero hits. The codebase already has the right pattern for *content* staleness — `verify-agent/decide.ts:113-145` re-derives the live finding fingerprint inside the guarded update and returns `stale_content` — it has simply never been applied to *actor* staleness.

> **Rule an implementer can encode:** inside the same transaction as the effect and before the guarded write, re-read `UserOrganization` for `(actor.userId, orgId)` with `status = 'active'` **taking `SELECT … FOR SHARE` on that row**, and re-evaluate the signed matrix for this exact decision; any miss, role change, or status change aborts with `membership_revoked` (403) and writes nothing.

Plan §8 asks Phase 0 to *choose* a linearization mechanism (row lock, membership-version CAS, or equivalent). **Recommendation: the share lock, not a version column.** The membership mutation path must take that row's exclusive lock to change or delete it, so the two serialize with no migration, no new column, and no new invariant to keep in sync.

### 2e. Concurrent downgrade / revocation

> **Rule an implementer can encode:** a decision authorized at request time whose actor loses membership or role before commit fails closed with `membership_revoked` (403); the item remains open and completely unchanged; the audit row records the attempt with the role observed at *both* check points.

Traced honestly: **between page load and the POST** revocation is already fully caught today (fresh DB read per request — `require-auth.ts:55-68`). **Within a single POST's execution window**, between the role read and the guarded `updateMany` committing, it is not — `org.role` is captured once in memory and threaded through as a plain object. The window is milliseconds, but it is exactly what §24's "effect-time membership/role validation" exists to close, and the rule above closes it. **On the Telegram path, revocation is irrelevant entirely** — that path never consults `UserOrganization`. The 2b carve-out is what fixes that; do not describe it as covered by this rule.

---

---

### ✍️ Decision 2 sign-off

☐ **Sign as written**  ☐ **Sign with the amendments marked above**

Reminder: measured today = 1 owner + 2 admins, so no row below binds anyone yet. Sign it fast.

`accountant` may acknowledge non-money exceptions: ☐ deny (recommended, matches shipped)  ☐ allow

---

## Decision 3 — Autonomy

Mostly ratification. **The headline is not a footnote: nothing in the codebase prevents an admin from flipping this org to `full-auto` in one HTTP request. No feature flag, no env gate, no deploy-time ceiling exists.** "Draft-only" is a *current configuration value*, not an enforced invariant. If your signature is meant to mean "human-controlled," Phase 1 must add the lock.

### 3a. The five protected categories

| Category | Can it happen without a human today? | What actually stops it | Recommended signed rule |
|---|---|---|---|
| **Money** | **AR agent: no.** The auto-execute path writes only `AgentAction` + `DunningEvent`, never the ledger. **QBO sync: YES** — it autonomously sets `invoiceStatus = "Paid"` and `paidDate` daily | AR: `autoSendCeiling(autonomy)` = 0 under draft-only (`config.ts:56-67`, gate at `run.ts:538`). QBO: `isQboConfigured()` only — no autonomy tier, no kill switch | No agent may mutate payment state. **Name QBO payment sync as an explicit standing exception**, scoped out as a system-of-record mirror: it never invents an amount (`paidAmountCents` deliberately left NULL, `src/lib/qbo/invoice-sync.ts:471-480`) and audits every row (`:490-505`). Ratify it by name — do not sign a sentence a future reader can falsify in one grep |
| **Recipient selection** | No | Structural, and stronger than "derived at propose time": the payload stores only `customerId`, and the recipient **email is re-resolved server-side at execute time** from the live customer row, behind an `emailSource` trust check (`execute.ts:438-441`, GATE 3). A recipient cannot even be frozen into a stale payload. No free-text recipient surface exists anywhere | No model, tool, or reply may select or alter a recipient. Recipient is a protected field. **RATIFY** |
| **Free-form external communication** | No | Templates only (`ar-agent/templates.ts`); recon's LLM writes an internal `payload.aiSuggestion` a human reads and nothing else (`llm-adjudicate.ts:516`); reply-approve imports no mailer at all (`reply-approve.ts:8-9`) | No generated prose reaches an external party. Editable draft fields are subject/body/note only; recipient, org, invoice, amount, level, entity identity immutable (plan §8.1). **RATIFY** |
| **Dismissal** | No | `requireRole` on every dismiss route; no cron or agent code path calls a dismiss write. `Expired` (automated, age-out) is a *different status* from `Dismissed` and is never read as a suppression decision | Dismissal is human-only, owner/admin, and always audited. **RATIFY** |
| **Suppression** | n/a — does not exist | — | Not built in this rollout (see 2a) |

**One naming defect found in passing, worth carrying forward:** AR level 4 sets `channel = "telegram-digest"` and writes `outcome: "sent"` — but `grep -rln "telegram-digest" src` returns exactly one **non-test** file, `execute.ts` itself (the other hit is its own test). **There is no dispatch machinery behind that channel.** No external communication occurs (so it is not a Decision-3 violation, and the internal-only intent is correct), but a "sent" outcome for a send with zero implementation is indistinguishable from a real send in every field a consumer reads. Fix it in whichever phase builds the real call-note surface.

### 3b. Every lever that can expand autonomy without a code change

**Signed rule (§23 Decision 3, fourth clause — "future autonomy is a separate opt-in project"):** any autonomy above `draft-only` is a separate, future, opt-in project requiring its own signed policy version. **Nothing in Phases 1–2 may raise the effective auto-send ceiling above 0 for any organization.** Lever 1's server-side rollout ceiling is the *enforcement* of this sentence, not an independent idea.

☐ Signed  ☐ Amended: ________________

| # | Lever | Where | Recommended control |
|---|---|---|---|
| **1** | **`PUT /api/agent-config` sets `autonomy: "full-auto"`.** One click by any owner/admin. No flag, no env, no deploy, no second approval, no server ceiling anywhere in the repo | `src/app/api/agent-config/route.ts:34-45`, gated only by `requireRole(["owner","admin"])` | **Add a server-side rollout ceiling.** Compute `min(autoSendCeiling(config.autonomy), rolloutCeiling())` at `run.ts:538`, where `rolloutCeiling()` reads an env var absent in production and therefore returns 0 — **and re-derive it inside `executeAction`**, which today re-checks only `enabled`, not `autonomy` (`execute.ts:384`), so the autonomy gate is currently single-point. Additionally, have the config route reject any value but `"draft-only"` with `422` while the rollout flag is off, so the value cannot even be stored |
| **2** | **`dunning_emails:<orgId>` — a second, weaker send path entirely outside the agent.** An org can be `draft-only` and still emit unattended broker email, with **no ladder, no cap, no cooldown, no untrusted-email trust check** | Toggle `src/lib/delivery-prefs.ts:76-78`; send loop `src/app/api/cron/billing/route.ts:361-375`. Flippable from web Settings **or** the Telegram bot (`bot.ts:522-533`) | **Retire it.** Currently OFF by default (`isEnabledOptIn`, `delivery-prefs.ts:32-37` — the only inverted-default toggle in that file), and the measured org has never sent a dunning email in its life (3 `DunningEvent` rows all time, all `skipped-untrusted-email`). Deleting the loop costs nothing and closes the one path that would make "every participating org is draft-only" a false statement to anyone who only reads `ar_agent_config` |
| **3** | QBO connection status silently enables autonomous `Paid` flips | `src/lib/qbo/invoice-sync.ts:467-482` (audit block at `:490-508`), `sync-qbo/route.ts:55` | Name it in the signed table as a standing exception (see 3a). Do not leave it undiscovered |
| **4** | `RESEND_FROM` / `AR_REPLY_TO` unset — one dashboard edit from making sends possible | Env | **No new control; state the invariant.** Unset env vars are a *coincidence*, not a safety mechanism, and must never be cited as one in any handback. `autonomy` + the ceiling are the gate |
| **5** | `McpToolKind` already types a `"write"` variant, unused | `src/lib/mcp/tool-definition.ts:18` | Dormant — a real write tool needs a write-capable context member that does not exist. Add a test asserting no registered tool declares `kind: "write"` |
| **6** | Five one-off `scripts/audit/*.mjs` runnable against prod by anyone with a shell | Not reachable from any route/cron/UI | Out of the application's frame; one line in the sign-off so it is not rediscovered as a surprise |

---

---

### ✍️ Decision 3 sign-off

☐ **Sign as written**  ☐ **Sign with the amendments marked above**

Legacy cron dunning loop: ☐ delete outright (recommended)  ☐ keep dark behind the off-by-default toggle

---

## What I could not decide for you

Four items. Each is a business judgment, not missing research.

1. **Your operating timezone string.** Recommended `"America/New_York"`; I cannot verify where you work from. One word. (Decision 1b)
2. **Whether dunning ladder level 3 (final notice) and level 4 (flag-for-call) belong in Now or Today.** I recommend Now. This is a collections-aggressiveness call — how hard you want the queue to push you toward the last touch before a broker relationship goes bad.
3. **Whether the legacy cron dunning loop is deleted outright or merely kept dark.** I recommend deletion; keeping dead send code behind an off-by-default toggle is exactly the shape that produces a surprise send in eighteen months. Counter-argument is that it is a working fallback if the agent is ever disabled.
4. **Whether `accountant` should be able to acknowledge non-money exceptions once a second human joins.** Currently deny, matching shipped behaviour. Revisit at hire, not now.

---

## Policy version

**Proposed identifier:** `na-policy-v1`

It is already load-bearing in three places: `PriorityPolicy.policyVersion` is required and non-empty (validated in `assertValidPriorityPolicy`), it is echoed into every `PriorityResult` for storage as `NeedsAttentionItem.policyVersion`, and the cursor carries `priorityPolicyVersion` so a page token minted under one version is rejected under another (plan §11: *"policy/ranking changes require a new policy version and a fresh traversal"*).

**How a v2 lands — exactly:**

1. **v1 is frozen, never edited in place.** The three tables above become a literal fixture module (e.g. `src/lib/needs-attention/policy/na-policy-v1.ts`) exporting one `PriorityPolicy` plus one `RoleActionAuthorizationMatrix` — the named seam already declared, un-implemented, in `registry.ts` with the standing instruction that a handler with no ratified table must fail closed and return no decisions. A v2 is a **new** module; both ship simultaneously.
2. **The active version is a deploy-time module constant, not a database row.** A policy that can be swapped by an admin click is the same hazard as Decision 3's lever #1.
3. **No retroactive reclassification.** Rows keep the `policyVersion` they were written under. A v2 changes classification only for items projected after activation.
4. **Every in-flight cursor is invalidated** at activation (`400`, per plan §11) and the UI restarts its traversal at page 1. This is the intended, documented behaviour, not a regression.
5. **Server authorization tests are parameterized by version, and a v1 fixture test is never deleted** — it is the durable machine-readable record of what was signed, and it is what makes "no UI-only authorization" (§24) checkable rather than asserted.
6. **A v2 requires your signature.** Implementers may not amend a signed table; an implementation that needs a value this document does not supply must stop and ask, exactly as `priority.ts`'s own header instructs.


---

## Transport note (added 2026-08-04, after this brief was drafted)

Two rows above refer to the **Resend** attempt ledger as a Phase 4 build. The owner has since decided that
AR dunning sends through the **existing Gmail substrate** (`src/lib/gmail/send-attempt.ts`, which already
implements claim-before-send with an explicit `Unknown` state), with Resend retained for invoice email,
report email and its other existing callers. This does not change any row of Decisions 1–3; it changes only
which module supplies the "external effect mid-flight" signal that Decision 1's **Now** condition (2)
depends on. That signal now exists in code rather than being a future build.

Relevant to Decision 3: routing AR through Gmail requires an authorizing-actor record for unattended sends
(the `GmailCustomerUpdatePolicy` pattern — the authorizing user's immutable snapshot, with their live
membership and mailbox grant re-checked before every delivery). That record is the concrete implementation
of Decision 3's "recipient selection and free-form external communication remain human-authorized".

---

## Final signature

I have read the three decisions above and the levers in 3b.

Signed: ______________________________   Date: ______________

Policy version activated: `na-policy-v1`

☐ I understand that signing does **not** enable any autonomous send — the effective auto-send ceiling
remains 0 and raising it is a separate, future, opt-in project (signed rule, 3b).
