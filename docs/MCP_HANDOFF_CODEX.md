# Handoff — Haulspan TMS MCP Server → Codex

**Spec:** `docs/MCP_SERVER_PLAN.md` (approved 2026-08-02, Fable-reviewed, all
blocking changes applied)
**You own:** the entire implementation, verification, and PRs — **Phases 0, 1 and 3**
**Claude (Opus) reviews** at each phase boundary; the owner merges and flips the
prod flag
**Phase 2** is blocked on an owner decision; **Phases 4–5** are gated on evidence
(plan §9). See §1.1.
**Handoff date:** 2026-08-02

---

## Current status — 2026-08-21

This file preserves the original phased handoff below. The implementation has
since moved onto the canonical `InboxItem` / `InboxCommand` spine, so the old
`AgentAction` instructions in §4.1 are historical rather than the current write
design.

- Phase 0 is live with the original six bounded read tools.
- The current release adds `get_access_context`, `list_pending_proposals`,
  `propose_action`, `decide_proposal`, and `preview_billing_audit` (eleven
  registered tools total). The Billing Audit preview accepts bounded structured
  Gmail/bank evidence, returns exact connector correlation ids, and performs no
  writes. The
  access-context tool returns the exact organization id, live membership id,
  role key, and selected connector level; Haulspan stores role on the
  membership row rather than in a separate role table.
- `McpInboxProposal` is a tenant-scoped, inert action intent attached to one
  producer-verified `InboxItem`. It cannot mint findings or mutate domain facts.
- `InboxCommand` plus `executeInboxAction` remains the only effect path. Consent
  offers View only, View + proposals, Limited actions, and Full TMS actions.
  Limited actions can execute only `pipeline.acknowledge_alarm`. The Full TMS
  actions tier requires a separate high-risk acknowledgement and the immutable
  internal `full_inbox_v1` capability; it covers the frozen set of all 14 Inbox
  actions registered on 2026-08-20, including money changes and drafted outbound
  email, but no account, membership, settings, or connector administration.
  Future actions require a new versioned capability and re-consent rather than
  widening existing grants.
- Existing grants remain read-only. A connector receives write access only
  after a fresh OAuth consent that explicitly includes the `write` scope.
- Owner authorization recorded 2026-08-20 permits current Inbox finding
  summaries (including payer, customer, load references, and exposure amounts),
  opaque Inbox IDs/versions/fingerprints, and exact Billing/Gmail source links
  to be returned to authenticated MCP connectors the owner explicitly connects,
  including Claude or ChatGPT. Raw email/document bodies and claimed payment
  references remain outside this connector output surface.
- The owner separately authorized the selectable Full TMS actions tier on 2026-08-20,
  including execution of every action in the frozen v1 Inbox action set. No
  existing connector is upgraded implicitly; the owner must choose Full TMS actions
  and acknowledge its money/email warning during a fresh consent.
- Every MCP request resolves the immutable grant, selected organization, active
  membership row, and live role again. Tool discovery is filtered by both that
  role and the connector capability, and every listed tool emits complete MCP
  safety annotations. View-only clients therefore receive only explicitly
  read-only, non-destructive, closed-world TMS tools.
- Server instructions define the current role-filtered tool catalog as the
  complete capability boundary. Clients must not claim, imply, or offer
  capabilities that are absent from that catalog.
- Production measurement on 2026-08-21 confirmed the proposal and Gmail-source
  migrations are applied, the tenant tables have forced RLS, and the authenticated
  Full TMS grant receives all eleven role-filtered tools directly from Haulspan. A
  direct read-only `preview_billing_audit` call completed end to end without changing
  Billing. After the portable payer-name and date descriptor fixes reached production,
  ChatGPT's installed-app Refresh exposed all eleven actions. A fresh Haulspan-enabled
  chat then executed the zero-write preview and returned zero candidates, one
  unattributed entry, and `bookingAuthorized=false`; the target-client gate is closed.
- The §9 usage gate is closed: all 12 historical tool calls occurred in one
  19-minute session on 2026-08-03, with zero calls in either of the two most
  recent seven-day windows. The observation proves decay, not its cause.

Phase 3 must not start under §1.1 and §9 until fresh sustained Phase 1 usage
reopens the gate, or the owner explicitly supersedes it. Shipping this safe
Phase 1 write spine does not silently imply Phase 3.

---

## 1. Mission

Build a remote MCP server for Haulspan at `/api/mcp` so the owner can connect
claude.ai (and later ChatGPT) and ask real questions about their freight business
— starting with "who do I chase this week and for how much." Phase 0 is six
read-only tools behind OAuth 2.1, org-scoped, audited, revocable, shipped dark
behind `MCP_ENABLED`.

This is **not** a CRUD-over-chat feature. Writes in Phase 0: zero. The value
being tested is whether Haulspan TMS data in a frontier model's context replaces
a multi-hour manual audit. §9 of the plan defines how we find out it didn't.

## 1.1 Scope and gates

You implement **Phase 0 → Phase 1 → Phase 3**, in that order, with a review
checkpoint at each boundary.

| Phase | Status | Gate to start |
|---|---|---|
| **0** — foundation + 6 read tools | **Assigned** | none — start now |
| **1** — Agent Inbox writes | **Assigned** | **Hard gate:** Claude's Phase 0 review closed. Phase 1 is the write path built on Phase 0's org binding; an org-binding defect found late invalidates everything downstream. Do not start Phase 1 with the Phase 0 review open. |
| **2** — ChatGPT compatibility | **Not assigned** | Owner decision required: consumer ChatGPT data handling is not an API DPA (plan §5). Nobody can assign this until the owner rules. |
| **3** — reconciliation | **Assigned** | Phase 1 merged. This is the payoff phase — the 146-load-audit class of work in one chat session. |
| **4** — companion pane / Telegram / accountant | **Not assigned** | Evidence gate, plan §9. Building host #2 and #3 before host #1 shows real usage is building on an untested bet. |
| **5** — hardening + ops | **Not assigned** | Follows 4. |

If the §9 kill criteria come back **disproven** after Phase 1 ships, **stop after
Phase 1** — do not build Phase 3. That is the plan working as designed, not a
failure.

---

## 2. Read before writing any code

In this order:

1. `docs/MCP_SERVER_PLAN.md` — the spec. §2 (rules R1–R8) and §3 are binding.
2. `AGENTS.md` — money = integer cents via `money.ts`; date math via
   `date-utils.ts`; thin routes, logic in `lib/`; no file >600 LOC; no new `any`.
3. `docs/ENGINEERING_STANDARDS.md` — the per-change ritual you must run.
4. `docs/DEFECT_LOG.md` — the 10 recurring classes. This change touches
   **C-1** (partial unique on a soft-delete table), **C-2** (guard drawn not
   enforced), **C-5** (money boundary), and **C-8** (client/server bundle
   boundary). Check the diff against all four before you open the PR.
5. `node_modules/next/dist/docs/` for anything Next-version-specific — this is
   not the Next.js you have memorized.
6. The installed `mcp-handler` package's own README/types **after** you install
   it. Its route convention determines your file path; the plan pins the public
   URL, not the path.

---

## 3. Decisions already made — do not relitigate

| Question | Decision |
|---|---|
| Local stdio server? | No. Remote HTTP only. |
| Companion pane / Telegram agent first? | No. Phase 4, over the same registry. |
| Auth mechanism | better-auth `mcp()` plugin + `withMcpAuth`. Not hand-rolled. |
| Login page for the plugin | `/login` (there is no `/sign-in`) |
| Dynamic client registration | **Enabled** — claude.ai requires it |
| Org resolution | `McpGrant` table, bound at consent, re-read membership every call |
| `McpGrant` uniqueness | **Partial** unique index `WHERE revokedAt IS NULL`, hand-written in the migration |
| `McpGrant` RLS | Exempt, added to `BOOTSTRAP_EXEMPT` with written rationale |
| `minRole` for all six Phase 0 tools | `["owner", "admin", "accountant"]` |
| Rate limit | `mcp` kind, 60 req / 60 s, keyed on `McpGrant.id` |
| App base URL | Reuse the `NEXT_PUBLIC_APP_URL` helper in `src/lib/telegram/format.ts:55`. Do **not** add a new env var. |
| Audit on reads | Yes — deliberate departure from repo convention. Comment it. |
| `find_load` confidence | Deterministic tier (`exact` / `partial`), never a numeric score |
| Phase 0 write tools | **None** |

If you believe one of these is wrong, **say so before implementing** — do not
silently pick differently. A disagreement is cheap now and expensive after the
migration lands.

---

## 4. Order of operations

Build in this sequence. Each step is verifiable before the next.

**1 — Proxy + plumbing (do this first).**
Allowlist `/api/mcp` and the two `/.well-known/*` routes in `src/proxy.ts`
(plan §3.2 step 0). Skipping this produces a mystery 401 later that will eat
hours. Match the file's existing comment style; explain the trust model inline.

**2 — Auth + migration.**
Register `mcp()` in `src/lib/auth.ts` with `loginPage`, `resource`, and
`allowDynamicClientRegistration`. Add the better-auth OIDC models (confirm exact
names/fields against the installed package — do not guess) plus `McpGrant`.
`prisma migrate dev` locally. Hand-write the partial unique index. Add
`"McpGrant"` to `BOOTSTRAP_EXEMPT` with the chicken-and-egg rationale.
**Verify:** `rls-coverage.test.ts` green.

**3 — Consent + org binding + resolver.**
Consent page (client name as untrusted plain text + raw clientId, scopes, org
picker or single-membership auto-bind). Our own session-authenticated endpoint
writes the grant after validating the posted orgId against active membership.
`resolveMcpSession` keyed on `(userId, clientId, revokedAt: null)`, membership
re-read every call.
**Verify:** unit tests for every fail-closed path in plan §3.3.

**4 — Revocation, with the three-part transaction.**
Settings UI + the revoke that also deletes the `oauthConsent` row and the
`oauthAccessToken` rows. Build this now, not "after the tools" — without it, a
re-consent test is impossible and you'll ship a bricked-connector bug.
**Verify:** revoke → reconnect → consent page reappears with the org picker.

**5 — Registry + envelope + dispatcher.**
`registry.ts` (minRole enforced at dispatch, before any handler),
`envelope.ts` (R1 list envelope, `asOf`, deep links, untrusted wrapper, and the
**runtime allowlist filter**). Write `contract.test.ts` and the leak test **now**,
against an empty registry — then every tool you add is born compliant.

**6 — Extract the search matcher.**
`src/app/api/search/route.ts` → `src/lib/search.ts`, route behavior unchanged
(same ranking, same `PER_GROUP`). Add VIN and orderId/paymentReference clauses.
**Verify:** the ⌘K palette still behaves identically — this is a live user surface.

**7 — The six tools**, one file each, in this order:
`find_load` → `get_load_packet` → `get_cash_position` → `get_chase_list` →
`get_morning_brief` → `get_broker_dossier`.
(`find_load` first because R2 makes every other tool depend on it.)

**8 — The route.** `/api/mcp` behind `MCP_ENABLED`, `withMcpAuth`, rate limit,
structured errors, `captureError` to Sentry.

**9 — Full ritual + live measurement.** §6 below.

### Day-4 checkpoint

If day 4 ends **without a green end-to-end OAuth flow from a phone**, take the
pre-authorized cut: `get_broker_dossier` moves to a fast-follow PR, Phase 0 ships
with five tools. Everything else stays. Take *this* cut — do not invent a
different one, do not extend the milestone.

---

## 4.1 Phase 1 build order (after the Phase 0 review closes)

Plan §4 is the spec. Sequence:

**1 — Idempotency migration first.** `propose_action` must not double-propose on
a retried tool call. Nullable key column + **partial** unique on `AgentAction`
(C-1: partial, not plain — the table has terminal/void states), or a sibling
table. Decide and justify in the PR body.

**2 — `list_pending_proposals`.** Wraps the existing `/api/agent-actions` read
logic. Register `"chat-agent"` in `LISTABLE_AGENTS` there and in the Inbox UI tabs.

**3 — `propose_action`.** Writes `AgentAction` with `agent: "chat-agent"`.
`owner`/`admin` only. Audit with `moneyEditChanges` where money-bearing.

**4 — `decide_proposal` — the dangerous one.** Dispatch on the row's `agent`
field to the **same lib helpers the three decide routes call**
(`ar-agent/execute.ts` and the verify/recon equivalents). Never write
`AgentAction.status` directly. `MCP_APPROVABLE` = exactly
`verify_vin_mismatch`, `verify_parse_unconfirmed`, `verify_gross_mismatch`.
Dismiss allowlist = everything **except** `reply-*`. Every other verdict returns
the structured "approve this in the app" refusal with a deep link.

**5 — Tests that prove the refusals**, not just the happy path: a `recon_mark_paid`
approve is refused; an `ar-collections` send approve is refused; a `reply-promise`
dismiss is refused; each returns a deep link rather than an error string.

**Exit:** owner clears an Inbox backlog from chat, **and** a money-moving approval
is correctly refused. Both proven live.

---

## 4.2 Phase 3 build order (after Phase 1 merges, if §9 says continue)

Plan §6 is the spec. This is the phase the whole build exists for.

**1 — `reconcile_deposits(rows)`.** The **server** matches pasted bank rows
against open AR (amount + date window + broker family) and returns
matched / ambiguous / unmatched with confidence and evidence. The server matches;
the model judges. Matching logic goes in `lib/`, unit-tested against the real
shapes from the 146-load audit — not invented fixtures. Output **proposes**
`mark_paid` batches into the Inbox; it never marks anything paid itself.

**2 — `get_dispute_packet(loadId)`.** Inspection damage + photo **app deep links**
(never presigned) + ratecon link + email **metadata** + money trail.

**3 — `get_payment_history(customerId)`.** Days-to-pay distribution, remittance
format, short-pay history. If the remittance cookbook was deferred from Phase 0,
land it here.

**Exit:** a real reconciliation session completes in one chat, numbers verified
against the live DB (Iron Law — measured, not fixtured).

---

## 5. PR shape

Each PR independently green. Phase 0 is three; Phases 1 and 3 are two each.

| Phase | PR | Contents |
|---|---|---|
| 0 | **1 — Foundation** | proxy allowlist, plugin registration, migration (OIDC models + `McpGrant` + partial index), `BOOTSTRAP_EXEMPT`, discovery routes, consent flow, resolver, revocation UI |
| 0 | **2 — Registry** | `registry.ts`, `envelope.ts`, `contract.test.ts`, leak test, dispatch test, import guard, `rate-limit` `mcp` kind, search matcher extraction |
| 0 | **3 — Tools + route** | the six tools, `/api/mcp`, `MCP_ENABLED` gating, audit wiring, per-tool tests |
| 1 | **4 — Write spine** | idempotency migration, `"chat-agent"` registration, `list_pending_proposals`, `propose_action` |
| 1 | **5 — Decide** | `decide_proposal` dispatch, `MCP_APPROVABLE`, dismiss allowlist, refusal tests |
| 3 | **6 — Reconcile** | `reconcile_deposits` + server-side matcher in `lib/` |
| 3 | **7 — Evidence** | `get_dispute_packet`, `get_payment_history`, remittance cookbook if deferred |

Keep PR 1 → 2 → 3 in order so a security review of the auth foundation isn't
tangled with tool shaping. If PR 1 review surfaces an auth change, PRs 2–3 haven't
been written against the wrong foundation. PRs 4–5 split writes from the decide
dispatch for the same reason.

Do not merge. The owner merges.

---

## 6. Gates — every PR

Per `docs/ENGINEERING_STANDARDS.md`:

```bash
npx tsc --noEmit && npm run lint && npm test && npm run build && npm run check:loc
```

`npm run build` is not optional — it is the **only** thing that catches C-8
(a `"use client"` component transitively importing `db`/`with-org`; tsc and
vitest both stay green). The consent and revocation UI are client components
touching auth-adjacent modules, so this class is live in this change.

Plus, before PR 3:
- **Live-DB measurement** (Iron Law): `get_chase_list` output compared against
  the app UI for the same day, on the real database. Not a fixture. Paste the
  numbers in the PR body.
- `rls-coverage.test.ts` green with the documented exemption.
- A run of the six tools through an actual MCP client, not just unit tests.

---

## 7. When you're blocked

- **Spec ambiguity:** the plan says what to do in most corners. If it genuinely
  doesn't, state your reading and your chosen default in the PR body — don't
  silently guess on anything auth-, org-, or money-shaped. Those three, ask.
- **`mcp-handler` API differs from expectation:** follow the installed package,
  adjust the file path, update the proxy allowlist to match the real path, and
  note the deviation. The public URL `/api/mcp` is the fixed point.
- **better-auth OIDC model/field names differ:** follow the installed package.
  The plan explicitly refuses to pin names it didn't verify field-by-field.
- **A decision in §3 turns out to be wrong:** stop and say so. Do not implement
  around it.

---

## 8. Owner-only — do not attempt

- Setting prod env vars (`MCP_ENABLED`, `NEXT_PUBLIC_APP_URL`). **Via the Vercel
  dashboard, not the CLI** — `vercel env add`/`pull` is unreliable on this machine
  and lands blank. Verify by live prod behavior.
- Merging PRs, promoting to prod, flipping `MCP_ENABLED=true`.
- Completing the OAuth flow from their phone (exit criterion 1) and the
  post-deploy smoke.
- Any prod data mutation.

Prepare exact instructions for each of these in the PR body so the owner can act
without reconstructing context.

---

## 9. Do not

- Add write tools or mutation endpoints in Phase 0. Writes start in Phase 1, and
  only through the AgentAction spine — never a new mutation endpoint, in any phase.
- Add a bulk-dismiss tool in **any** phase (plan §10). The R3 injection scenario's
  cheapest payoff is a model mass-dismissing the chase inbox.
- Serialize email/document bodies, driver PII, bank references, storage keys, or
  presigned R2 URLs.
- Return a raw Prisma row from any tool.
- Let a tool compute money outside `money.ts` / `load-money.ts::operationalMoney`.
- Write `AgentAction.status` directly (Phase 1 concern, but the temptation starts
  here).
- Run `prisma db push` against prod — it bypasses migration history.
- Change `/api/search` behavior while extracting its matcher.
- Add a second app-base-URL env var.
- Exceed 600 LOC in any file.

---

## 10. Review contract

Hand back **at every phase boundary**, not once at the end. Each handback:

1. The PR links for that phase.
2. The live-DB measurement required by that phase's exit criteria.
3. Which exit criteria are proven, and how each was proven.
4. Any deviation from the plan, with the reason.
5. Anything you'd flag as under-tested.

**Phase 0 handback is a hard gate** — Claude's review must close before Phase 1
starts. Phase 0 exit criteria are plan §3.9 (all five, including the
revoke → reconnect → consent-page-reappears proof), plus the `get_chase_list`
vs app-UI measurement.

Claude reviews adversarially, weighted by phase:

- **Phase 0** — the auth/org-binding surface (plan §3.3). Expect the review to
  attack it specifically: multi-org user, re-consent to a different org,
  membership removed after consent, role downgraded mid-session, two clients one
  user, token replay after revoke, and whether the consent endpoint validates the
  posted orgId server-side.
- **Phase 1** — the write boundary. Expect every refusal path to be probed:
  can any `recon_*` or `ar-collections` type reach approve; can a `reply-*` card
  be dismissed; does `decide_proposal` ever touch `AgentAction.status` directly;
  does a retried `propose_action` double-write.
- **Phase 3** — money correctness. Expect the matcher to be run against real
  audit data, and every aggregate checked for the R1 truncation failure.

Plus, every phase: the four defect classes named in §2 above (C-1, C-2, C-5, C-8).

Every defect found gets appended to `docs/DEFECT_LOG.md` with a "why didn't our
process catch this?" line, per the repo's immune-system rule.

Every defect found gets appended to `docs/DEFECT_LOG.md` with a "why didn't our
process catch this?" line, per the repo's immune-system rule.
