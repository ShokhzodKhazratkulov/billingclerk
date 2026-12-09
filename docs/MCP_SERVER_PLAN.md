# BillingClerk MCP Server — Implementation Plan

**Status:** APPROVED (Fable 5 review 2026-08-02 — "approved with required changes"; all 10 blocking changes applied below)
**Implementer:** Codex — owns the full implementation
**Reviewer:** Claude (Opus) reviews the built system before merge
**Created:** 2026-08-02

---

## 0. What this is and why

The owner asked: *"can we create an MCP connection for BillingClerk so I can connect
Claude or ChatGPT and manage the TMS from those AI chatbots?"*

The literal ask is CRUD-from-chat. That is **not** the valuable thing — Telegram
ingest and the web UI already do CRUD, and they do it deterministically. The
valuable thing is the **query-and-judgment session**: the weekly "who actually
owes me money, and is it real" audit that today costs a multi-agent engineering
session (the 146-load paid/unpaid audit).

### The one asymmetry that justifies this build

MCP is the only shape where **BillingClerk data meets the owner's other context
inside a frontier model's reasoning**. In claude.ai with a Gmail connector plus a
BillingClerk connector, "match these bank deposits to my open loads" is a chat
message. The web UI can only answer questions someone coded a screen for; MCP
makes every ad-hoc question a free report.

Secondary: a Claude scheduled task calling the connector delivers a daily
morning brief with **zero cron code added to this app**.

If that asymmetry does not materialize in real usage, the correct move is to
stop and fold the tool registry into Telegram canned commands (§9 kill
criteria). This plan is written so that failing is cheap and visible.

### Explicitly rejected alternatives

| Option | Verdict |
|---|---|
| Local stdio MCP server (owner-only, on a dev machine) | **Rejected.** Serves an engineer, not the owner. No phone, no ChatGPT, no claude.ai. |
| In-app AI companion pane first | **Deferred to Phase 4.** Building it first makes us an LLM-app developer (chat UI, streaming, token billing, model lock-in) before we know which questions matter. It becomes another client of the same registry later. |
| Extend Telegram into open-ended conversational ops | **Deferred to Phase 4.** Telegram is excellent at structured ingest/notify, poor at open-ended analysis. Add the top 2–3 canned questions *after* MCP telemetry says what they are. |
| Generic database MCP / raw SQL tool | **Never.** Narrow business tools only. |

---

## 1. Architecture

```
  Claude.ai / Claude Code / ChatGPT / OpenAI Responses API
                      │  (Streamable HTTP + OAuth 2.1 bearer)
                      ▼
   src/proxy.ts  ← MUST allowlist /api/mcp + /.well-known/* (B1)
                      │
        https://<app>/api/mcp        ← Next.js route handler
                      │
              withMcpAuth (better-auth mcp plugin)
                      │  → { userId, clientId } from the OAuth access token
                      ▼
              resolveMcpSession()          ← NEW: token → { userId, orgId, role }
                      │  (org bound at CONSENT time, never inferred at request time)
                      ▼
              registry dispatcher          ← enforces minRole BEFORE any handler runs
                      │
              tool handler (thin wrapper, zero new domain logic)
                      │
              withOrg(orgId, tx => ...)    ← existing RLS floor, unchanged
                      │
                      ▼
              Neon Postgres (RLS: app.current_org GUC)
```

### Verified repo facts (checked 2026-08-02 — trust these, don't re-derive)

- `better-auth@1.6.23` **already ships the MCP plugin** at
  `node_modules/better-auth/dist/plugins/mcp`, exporting `mcp()`,
  `withMcpAuth`, `oAuthDiscoveryMetadata`, `oAuthProtectedResourceMetadata`.
  OAuth 2.1 is plugin config + a migration, **not** a hand-rolled auth server.
- `withMcpAuth(auth, handler)` gives the handler an `OAuthAccessToken` carrying
  `userId`, `clientId`, `scopes`. It authenticates a **user**, not an org.
- better-auth OIDC model names are `oauthApplication`, `oauthAccessToken`,
  `oauthConsent`.
- **The MCP plugin has its OWN authorize implementation**
  (`plugins/mcp/authorize.mjs`, 134 lines) that is **not**
  `plugins/oidc-provider/authorize.mjs`. It sets
  `requireConsent: query.prompt === "consent"` (line 97) and, at line 109,
  `if (query.prompt !== "consent")` redirects straight back to the client **with
  the authorization code and no consent screen**. It never checks
  `hasAlreadyConsented` at all. The consent page is reachable only when
  `prompt === "consent"` **and** `options.consentPage` is set (line 115) —
  and `consentPage` is an **`oidcConfig`** option, merged into the plugin's opts.
  Line 98 also drops `state` unless `prompt === "consent"`.
  **Consequence: without the §3.2a amendment, no grant is ever created and org
  binding never happens.** (Found by Codex 2026-08-02, verified; see §11.)
- **`src/proxy.ts` 401s every cookie-less `/api/*` request** and redirects
  cookie-less page routes to `/login`, via an explicit allowlist (~lines 55–73:
  `/api/auth`, `/api/telegram`, `/api/gmail/push`, `/api/webhooks/`, `/api/cron`,
  `/api/inspect/`, `/tma`, `/api/tma/`, `/api/invitations/validate`,
  `/accept-invite`, `/login`). Nothing MCP-related is on it.
- The login page is **`/login`** (`src/app/login/page.tsx`). There is no `/sign-in`.
- `requireOrgSession()` (`src/lib/require-auth.ts`) is cookie-bound twice: the
  better-auth session cookie **and** the `bc_active_org` cookie. Neither exists on
  an MCP request — it cannot be reused; a sibling resolver is required.
- `withOrg()` (`src/lib/with-org.ts`) sets `app.current_org` per transaction; RLS
  is deny-by-default. This is the floor and still applies to every MCP read.
- `requireRole()` (`src/lib/require-role.ts`) gates on `UserOrganization.role`,
  owner bypasses. MCP is a **fifth UI** — C-2 (guard drawn but not enforced) is
  this repo's #1 defect class.
- Domain logic for Phase 0 **already exists as pure functions**:
  `src/lib/dashboard-metrics.ts` (`arAging`, `outstandingAR`, `billingPipeline`,
  `pendingDriverPay`, `topOverdueByCustomer`, `loadsInAgingBucket`,
  `resolveDrill`); `src/lib/cockpit-engine.ts` (`topBrokers`, `topLanes`,
  `driverScorecard`, `dispatchPulse`, `perCarEconomics`, `loadUrgency`);
  `src/lib/customer.ts::customerARRollup`; `src/lib/load-money.ts::operationalMoney`
  (mandatory for load money sums); `src/lib/money.ts` (`formatUSD`, `toCents`,
  `settle`); `src/lib/ar-agent/*` (chaseability, risk, follow-up state).
  **No new domain logic in Phase 0.**
- `src/lib/audit.ts` → `logAction(actor, input, tx)`, fail-open, requires a tx.
- `src/lib/rate-limit.ts` → `checkRateLimit(kind, key)`, fail-open, Upstash.
- `src/lib/rls-coverage.test.ts` governs **every table with an `orgId` column**;
  `BOOTSTRAP_EXEMPT` (line 19) already exempts `TelegramUser`, `DriverInviteToken`,
  `GmailPushRoute` with written rationale. The better-auth OAuth tables have no
  `orgId` → out of scope automatically. **`McpGrant` has one** → §3.3.
- **An app base URL helper already exists**: `src/lib/telegram/format.ts:55`
  resolves `NEXT_PUBLIC_APP_URL` with a prod fallback of
  `https://billing-clerk.vercel.app`. **Reuse/extract it. Do not mint a second env var.**
- Three decide routes exist with **different semantics** —
  `src/app/api/agent-actions/[id]/decide/route.ts` (AR),
  `src/app/api/verify-agent/[id]/decide/route.ts` (money-verify),
  `src/app/api/recon-agent/[id]/decide/route.ts` (reconciliation). There is no
  single decide spine. See §4.
- `scripts/check-loc.mjs` → `MAX_LOC = 600`. One tool per file keeps this trivial.
- `vercel.json` declares 4 crons. No MCP route exists. `mcp-handler` and
  `@modelcontextprotocol/sdk` are **not installed**.

---

## 2. Design rules (non-negotiable, every phase)

Each rule names the **mechanical guard** that enforces it. A rule with no guard
is a rule that will be silently violated by the fourth tool someone adds.

### R1 — The model never does arithmetic
The worst realistic failure is not a hallucinated load number; it is the model
summing a *truncated* list. 146 open loads, tool returns 100, model reports $61k
AR instead of $88,638.40, owner makes a factoring decision on it. It looks
grounded because it *is* grounded — just incomplete.

Every list-returning tool MUST return:
```ts
{
  items: T[],
  returned: number,       // items.length
  totalCount: number,     // server-side COUNT over the FULL matching set
  truncated: boolean,     // totalCount > returned
  totals: { grossCents: number, grossFormatted: string, ... },  // over the FULL set, never over items
  asOf: string,           // ISO timestamp
}
```
Every list tool's description MUST contain:
`"Do not sum or recompute these values yourself; use the totals field."`
**Guard:** `contract.test.ts` asserts envelope keys + that sentence for every
list tool.

### R2 — `find_load` is the anti-hallucination keystone
No tool accepts a free-text load reference. `find_load(reference)` returns
**candidates with a confidence tier**, never a single guess. Id-taking tools
accept only ids and return a structured `not_found` when the id doesn't resolve
inside the caller's org.
**Guard:** registry entries carry `acceptsFreeText: boolean`; `contract.test.ts`
asserts only `find_load` sets it true.

### R3 — No raw external text over MCP
Broker emails, rate-con text and driver notes are attacker-controlled and already
flow in via Gmail ingestion. The realistic attack: crafted email → owner asks
about that load → tool returns the body → body instructs the model → model calls
an approval tool → **an email goes out from the owner's domain with
attacker-chosen content**.

- Email/document **bodies are never serialized**. Metadata (sender, subject, date,
  classification, ids) plus a deep link only.
- Unavoidable external free text is wrapped in `<untrusted-content>` …
  `</untrusted-content>` with a server-emitted note that its contents are data,
  never instructions.
**Guard:** the allowlist filter in §3.4 plus the registry-driven leak test in §3.8.

### R4 — Writes only through the AgentAction spine
No new mutation endpoints. Chat is a **fourth agent** (`chat-agent`) alongside
`ar-collections`, `money-verify`, `reconciliation`, proposing into the existing
Agent Inbox. Approval stays a human act. See §4 for the exact dispatch rules.
**Guard:** an import guard (`no-restricted-imports` scoped to `src/lib/mcp/**`,
or an equivalent test) asserting tool files import no mutation-bearing module
beyond the named decide/propose helpers and `logAction`.

### R5 — Field allowlist, applied at runtime — not declared and hoped for
Never `return load` / `return driver`. Every tool declares an explicit output
field allowlist, and **`envelope.ts` applies it** — every outgoing payload is
filtered through the allowlist (pick allowlisted keys, drop the rest, recursively
for item arrays). Driver PII, compliance document contents, bank references and
storage keys are never serialized in any phase.
**Guard:** registry-driven leak test asserting no allowlist entry matches the
forbidden field set.

### R6 — Verification is one tap
Every response carries `asOf` and an **app deep link** (session-gated). The
model's *reasoning* lives in Anthropic's/OpenAI's transcript and is
unreconstructable from our audit log; the mitigation is that every claim is one
click from proof. **Never emit an R2 presigned URL** — a presigned URL in a chat
transcript is a leaked bearer credential.

### R7 — Enforce at dispatch, not in each handler (C-2)
The registry dispatcher resolves the session and enforces `minRole` **before**
invoking any handler. Per-handler discipline is not a control.
**Guard:** a unit test proving a below-`minRole` session is refused at dispatch.

### R8 — Money via `money.ts`
Cents in, `formatUSD` alongside. `load-money.ts::operationalMoney` is mandatory
for load sums.
**Guard:** `contract.test.ts` asserts every allowlisted field ending in `Cents`
has a `Formatted` sibling in the declared output shape.

---

## 3. Phase 0 — Foundation + read tools (the shipping milestone)

**Goal:** owner adds a custom connector on their phone and, at 9pm, asks "who do
I chase this week and for how much" and gets a correct answer with last-contact
dates and one-tap verification links.

**Estimate:** 4–6 working days, honest only at the top of the range and only with
the §3.5 trims. See §3.10 for the pre-authorized cut.

### 3.1 Dependencies

```bash
npm i mcp-handler @modelcontextprotocol/sdk
```

`mcp-handler` is the Vercel Next.js adapter. **Read the installed package's own
README/types before writing the route** — its route-file convention
(`[transport]` segment vs `basePath`) determines the file path. This plan pins
the **public URL** (`/api/mcp`), not the file path; adjust the file layout to
whatever the installed version needs to serve that URL, and update §3.2's proxy
allowlist to match the real path.

If `mcp-handler`'s API proves unstable, fall back to a hand-rolled Streamable
HTTP route over `@modelcontextprotocol/sdk`. Do not add a third dependency.

### 3.2 Auth wiring

**Step 0 (B1) — proxy allowlist. Do this first or everything 401s mysteriously.**
Extend the sessionless allowlist in `src/proxy.ts` with exactly:
- `pathname === "/api/mcp"` (or `startsWith("/api/mcp/")` if the transport needs
  a segment — keep the trailing-slash discipline the file already documents)
- `pathname === "/.well-known/oauth-authorization-server"`
- `pathname === "/.well-known/oauth-protected-resource"`

`/api/mcp` authenticates internally via `withMcpAuth` (bearer, fail-closed); the
two well-known routes are public metadata by OAuth spec. better-auth's own OAuth
endpoints live under `/api/auth/*`, already allowed. Match the file's existing
comment style and explain the trust model inline.

**Step 1 — register the plugin** in `src/lib/auth.ts`:
```ts
import { mcp } from "better-auth/plugins";
// plugins: [
//   expo(),
//   mcp({
//     loginPage: "/login",                 // B8 — /sign-in does not exist
//     resource: `${appBaseUrl()}/api/mcp`, // N2 — audience-bind tokens (RFC 8707)
//     oidcConfig: {
//       allowDynamicClientRegistration: true, // B9 — required by claude.ai
//       consentPage: "/mcp/consent",          // A1 — REQUIRED, see §3.2a
//     },
//   }),
// ]
```

### 3.2a Force consent on `/mcp/authorize` (amendment A1, owner-approved 2026-08-02)

**The problem, measured:** the MCP plugin's own authorize implementation issues
the authorization code and redirects immediately whenever `prompt !== "consent"`
(`plugins/mcp/authorize.mjs:109`). No consent screen, no org picker, no
`McpGrant` row — so the plan's core invariant ("every grant is bound to an org at
consent time") never holds, and every connector would fail closed at the resolver
forever. This path never consults `hasAlreadyConsented`; it skips consent
*always*, not just on re-consent.

**The fix, in three parts — all three are required:**

1. **`oidcConfig.consentPage`** must point at our consent page (above). Without
   it, even a forced `prompt=consent` falls through to line 127 and redirects
   with the code anyway.
2. **A better-auth `before` hook scoped to `/mcp/authorize`** that sets
   `prompt=consent` when `prompt` is **absent or already `consent`**.
   **Verify first whether a `before` hook can *mutate* `ctx.query` or only read
   it.** If it cannot mutate, the fallback is our own `/mcp/authorize` wrapper
   route that appends the param and redirects into better-auth's endpoint. Either
   implementation is acceptable; pick the one the library actually supports and
   say which in the PR.
3. **`prompt=none` is NOT rewritten.** A client sending `prompt=none` is asking
   for no interaction; per OAuth spec it must receive a `consent_required` error,
   not a silently-substituted consent screen. Return the error.

**Why this is safe:** forcing consent is strictly safer than the plan as written,
and the real safety net is unchanged — `resolveMcpSession` fails closed when no
grant exists. If this hook ever regresses on a library upgrade, the failure mode
is **no access**, never wrong-tenant access. The hook converts a bricked
connector into a working one; it is not the thing standing between a caller and
another tenant's data.

**Mandatory regression test** (§3.8): an authorize request carrying **no**
`prompt` parameter lands on our consent page. That is the test that catches a
future `better-auth` bump silently reopening this hole.

**B9 consequences to handle, not just enable:**
- DCR `client_name` is **attacker-controlled text**. The consent page and the
  revocation UI must render it as plain text next to the raw `clientId`, never as
  trusted branding. A hostile registrant can name itself "BillingClerk Internal".
- Each registration mints a new `clientId`, so "one live grant per client per
  user" does **not** bound the number of grants. The revocation UI must list all.

**Step 2 — migration.** Add the better-auth OIDC models (`OauthApplication`,
`OauthAccessToken`, `OauthConsent` — **confirm exact model and field names
against the installed oidc-provider schema, do not guess**) plus `McpGrant`
(§3.3) to `prisma/schema.prisma`, then `prisma migrate dev`. The OAuth tables
have no `orgId`, so `rls-coverage.test.ts` does not govern them — correct and
intentional.

**Step 3 — discovery routes.**
- `/.well-known/oauth-authorization-server` → `oAuthDiscoveryMetadata(auth)`
- `/.well-known/oauth-protected-resource` → `oAuthProtectedResourceMetadata(auth)`

**Step 4 — consent UI** (§3.3), showing the requesting client (raw name +
clientId), the scopes, and **the org being granted**.

### 3.3 Org binding — the correctness crux

`withMcpAuth` yields `userId` + `clientId`. Resolving the org as "first active
membership" is **wrong** and will eventually read the wrong tenant.

```prisma
model McpGrant {
  id         String    @id @default(cuid())
  userId     String
  orgId      String
  clientId   String              // OAuth client consented to
  clientName String?             // DCR-supplied, UNTRUSTED display text
  createdAt  DateTime  @default(now())
  lastUsedAt DateTime?
  revokedAt  DateTime?
  @@index([orgId])
  @@index([userId, clientId])
}
```

**B2 — no `@@unique` in the model.** The migration hand-writes a **partial**
unique index:
```sql
CREATE UNIQUE INDEX "McpGrant_live_unique"
  ON "McpGrant"("userId", "clientId") WHERE "revokedAt" IS NULL;
```
One **live** grant per client per user; revoked rows keep history. This is the
`GmailConnection` precedent (`docs/DEFECT_LOG.md` C-1: every unique on a
soft-terminal table must be partial). A plain `@@unique` would let a revoked row
permanently occupy the slot, forcing either a permanent failure on re-consent or
an in-place `orgId` mutation under a live token — a silent mid-session tenant
flip. **Re-consent = revoke the old row + insert a new one. Never update `orgId`
in place.** Pin the WHERE predicate with a comment in the migration.

**RLS:** `McpGrant` has an `orgId` column, so `rls-coverage.test.ts` will demand
FORCE RLS + a `tenant_isolation` policy. It cannot have one — it is read *before*
`app.current_org` can be set; it is what *establishes* the org. Same
chicken-and-egg as `TelegramUser` / `DriverInviteToken`. **Add `"McpGrant"` to
`BOOTSTRAP_EXEMPT` with exactly this rationale as a comment**, and mirror it in
the migration. Never add it silently.

**B4 — the resolver and consent-write, pinned.** `src/lib/mcp/session.ts`:

```ts
export interface McpSession {
  userId: string; email: string; orgId: string; role: Role;
  clientId: string; grantId: string;
}
export async function resolveMcpSession(token: OAuthAccessToken): Promise<McpSession | McpError>
```

1. Look up the live grant by **`(token.userId, token.clientId, revokedAt: null)`**.
   Never `findFirst({ userId })` — claude.ai and ChatGPT are two clientIds, and
   two live grants for one user is the *intended* case.
2. **Re-read `UserOrganization` on every call** for `(userId, grant.orgId)`,
   requiring `status === "active"`, and use the **live** role. This is what makes
   member removal, suspension and role downgrade take effect on the next tool call.
3. Fail closed on: no grant, revoked grant, missing membership, non-active
   membership. Return a structured error, never a stack trace.

**Consent write:** better-auth's `/oauth2/consent` body is `{accept, consent_code}`
only — it **cannot** carry an org. The org selection posts to **our own
session-authenticated endpoint**, which validates server-side that the posting
user has an **active membership in the posted orgId** before writing the grant.
Never trust a posted orgId. Ordering: write `McpGrant` first, then post accept —
a consent that succeeds without a grant fails closed at the resolver, which is
the correct failure direction.

**Single-membership shortcut:** if the user has exactly one active membership,
skip the picker UI — but **still write a grant row at consent time**. Resolution
always reads the grant table and never infers from membership count at request
time. More than one membership → picker required.

### 3.4 Tool registry

```
src/lib/mcp/
  session.ts        # resolveMcpSession, McpSession, fail-closed errors
  envelope.ts       # list/detail envelopes (R1), asOf, deep links, untrusted wrapper (R3),
                    # and the RUNTIME allowlist filter (R5)
  registry.ts       # name → { schema, description, allowlist, auditAction, minRole,
                    #          acceptsFreeText, handler }; dispatcher enforces minRole
                    #          BEFORE invoking handler (R7)
  remittance-cookbook.ts   # static per-broker remittance knowledge (B10)
  tools/
    morning-brief.ts  cash-position.ts  chase-list.ts
    broker-dossier.ts find-load.ts      load-packet.ts
```

One tool per file, each well under `MAX_LOC = 600`. Handlers are thin: role
already gated at dispatch → `withOrg` fetch → call the existing pure function →
shape through `envelope.ts` (which applies the allowlist) → `logAction` → return.

### 3.5 The six Phase 0 tools

**`minRole` for all six (B6): `["owner", "admin", "accountant"]`.** Mirror
`require-role.ts` semantics — owner bypasses; anything else gets a structured
`forbidden`, not an error string. Any active org member can complete the OAuth
flow, so `dispatcher` / `driver` / `readonly` connectors must fail closed at
every tool. Revisit per-tool in Phase 4's accountant-scoped grant.

| Tool | Contract | Backed by |
|---|---|---|
| `get_morning_brief()` | One screenful: cash position, AR aging buckets, delivered-not-invoiced, settlements due, COD outstanding, Agent Inbox Proposed count, anomalies. **"Anomalies" is pinned (B10) = `dispatchPulse` output + the Inbox Proposed count. Nothing invented.** | `dashboard-metrics`, `cockpit-engine.dispatchPulse` |
| `get_cash_position()` | Expected in 0–7 / 8–30 / 30+ days, COD out, settlements payable, net. | `arAging`, `outstandingAR`, `pendingDriverPay`, `CodCollection` |
| `get_chase_list()` | Ranked: broker, amount, days overdue, last contact, promise status, suggested next move. | `topOverdueByCustomer`, `ArFollowUp`, `DunningEvent`, `ar-agent/risk` |
| `get_broker_dossier(customerId)` | Open loads, aging, avg days-to-pay, payment history, remittance method, contacts, last chase. | `customer.ts::customerARRollup`, `Load`, `PaymentEvidence`, `remittance-cookbook.ts` |
| `find_load(reference)` | Fuzzy resolve → **candidate list with a confidence tier**, never one guess (R2). | extracted matcher, below |
| `get_load_packet(loadId)` | Money via `operationalMoney`, status timeline, document **app deep links** (never presigned), payment evidence, email **metadata only** (R3), inspection summary. | `Load`, `Document`, `PaymentEvidence`, `LoadInspection` |

**B10 — three contracts pinned so they aren't invented:**

- **`find_load`**: the current matcher lives **inline in
  `src/app/api/search/route.ts`** (not importable) and matches only
  `loadNumber` / customer name / origin / destination — **no VIN, no broker ref,
  no date, no confidence concept**. Required: extract the matcher to
  `src/lib/search.ts` so the route and MCP both call it (route behavior must not
  change — same ranking, same `PER_GROUP`), then add OR-clauses for **VIN** and
  **orderId / paymentReference**. "Confidence" is a **deterministic tier**:
  `exact` on `loadNumber` equality, `partial` otherwise. Never an invented
  numeric score. Date/lane fuzziness is out of Phase 0.
- **`get_morning_brief` anomalies**: as pinned in the table above.
- **`get_broker_dossier` remittance cookbook**: this knowledge (Syngin
  `VENDPYMT`, Manheim SDL, ACV voucher, CarsArrive, TriumphPay, Posey CORP-PAY)
  exists in docs/session notes, **not in code** — there is nothing to read it
  from. Create `src/lib/mcp/remittance-cookbook.ts`: a static map keyed by broker
  family, transcribed from the 146-load audit cookbook, plus the stored
  `paymentReference` examples per customer. If transcription blocks the
  milestone, **defer the cookbook field to Phase 3** and ship the rest of the
  dossier (which `customerARRollup` genuinely backs).

### 3.6 Cross-cutting Phase 0 work

- **Rate limit:** add an `"mcp"` kind to `src/lib/rate-limit.ts`, pinned at
  **60 requests / 60 s**, keyed on **`McpGrant.id`** (per-token, not per-org — one
  runaway client must not starve the owner's own session). Fail-open, consistent
  with the existing helper; the limiter is not the auth boundary.
- **Audit:** every tool call → `logAction` with `action: "mcp.<tool_name>"`,
  `route: "/api/mcp"`, **including the tool's input args through `maskSecrets`**,
  inside the same `withOrg` tx as the read. **Audit-on-read is a deliberate new
  pattern for this repo** — GETs currently log nothing, and `/api/search`
  documents that on purpose. Say so in a comment so a future reviewer doesn't
  "fix" it. These rows are the §9 kill-criteria telemetry, and knowing *what was
  asked* makes that analysis far stronger than knowing only which tool ran.
  Also stamp `McpGrant.lastUsedAt` for the revocation UI.
- **Deep links:** reuse/extract the existing `NEXT_PUBLIC_APP_URL` helper from
  `src/lib/telegram/format.ts:55` (N1). **Do not mint `APP_BASE_URL`** — a second
  variable makes Telegram links and MCP links diverge.
- **Feature flag:** `MCP_ENABLED` (default **off**), checked in the route before
  auth. **Scope caveat (N3):** once the plugin is registered, `/oauth2/register`,
  consent and token endpoints are live under `/api/auth/*` regardless of the flag
  — it gates only `/api/mcp`. Acceptable for a dark deploy; have the two
  discovery routes also check the flag so the connector isn't discoverable
  before launch.
- **Errors:** structured MCP errors, never stack traces or raw Prisma errors over
  the wire. `captureError` to Sentry as elsewhere.

### 3.7 Revocation (ships **with** Phase 0)

A bearer token in a consumer chat client is a credential to the whole business.

Settings page section listing live `McpGrant` rows (client name as **plain
untrusted text** + raw clientId, org, created, last used) with a revoke button.

**B3 — revoke is one transaction over three things:**
1. set `McpGrant.revokedAt`;
2. **delete the `oauthConsent` row** for that `(userId, clientId)`;
3. **delete/expire the `oauthAccessToken` rows** for that `(userId, clientId)`.

**Rationale corrected 2026-08-02.** The original B3 text cited
`oidc-provider/authorize.mjs:133` (`requireConsent = !skipConsentForTrustedClient
&& (!hasAlreadyConsented || prompt=consent)`) — **the wrong file for this flow.**
The MCP plugin routes through `plugins/mcp/authorize.mjs`, which never consults
`hasAlreadyConsented`. What forces the consent + org-picker flow on re-connect is
the §3.2a amendment, **not** deleting the `oauthConsent` row.

The three-part revoke stands anyway, on its own merits:
- `McpGrant.revokedAt` is what the resolver reads — this is the actual access cut.
- Deleting `oauthAccessToken` rows **kills live and refreshable tokens now**
  rather than at expiry. This is the part that matters most; a revoke that leaves
  a valid bearer token alive for its full TTL is not a revoke.
- Deleting the `oauthConsent` row is hygiene: it prevents a stale consent record
  from outliving the grant it documented, and keeps the two stores from drifting.

**Org switching is exactly this flow:** revoke, reconnect, pick the other org.

### 3.8 Tests (Phase 0 exit gate)

- Unit tests per tool for the **shaping** functions (pure, no DB).
- `src/lib/mcp/contract.test.ts` — registry-wide, asserting for every tool: a zod
  input schema; a declared output allowlist; an audit action name; a `minRole`;
  `acceptsFreeText` true only for `find_load` (R2); the R1 sentence in every list
  tool's description; every `*Cents` allowlist field has a `*Formatted` sibling
  (R8). **A new tool that forgets any of these fails CI.**
- **Registry-driven leak test** (R3/R5): iterate every tool's allowlist and assert
  no entry matches the forbidden set — email/document body fields, driver PII,
  bank references, storage keys.
- **Force-consent regression test** (A1, §3.2a): an authorize request carrying
  **no** `prompt` parameter lands on our consent page, not on a redirect back to
  the client with a code. Plus: `prompt=none` returns `consent_required`. These
  two are what catch a future `better-auth` bump reopening the hole.
- **Dispatch test** (R7): a below-`minRole` session is refused before the handler
  runs.
- **Truncation test** (R1): `totalCount` / `truncated` / `totals` present, and
  `totals` computed over the full set rather than over `items`.
- **Import guard** (R4): tool files import no mutation-bearing module.
- `rls-coverage.test.ts` green with the documented `McpGrant` exemption.
- Full ritual per `docs/ENGINEERING_STANDARDS.md`: `tsc` + `lint` + `vitest` +
  `npm run build` + `npm run check:loc`.

### 3.9 Phase 0 exit criteria

1. `MCP_ENABLED=true` on prod; owner completes the OAuth flow from claude.ai on
   their phone and the connector lists exactly the six tools.
2. `get_chase_list` returns numbers that **match the app UI** for the same day —
   live-DB measurement per the Iron Law, not a fixture.
3. A revoked grant returns 401 on the next call (proven, not assumed).
4. Audit rows appear with `action LIKE 'mcp.%'`, carrying masked input args.
5. **After a revoke, reconnecting from claude.ai re-presents the consent page
   with the org picker** (proves B3's three-part revoke actually works).

### 3.10 Pre-authorized scope cut

If day 4 ends without a green end-to-end OAuth flow from a phone,
**`get_broker_dossier` moves to a fast-follow PR and Phase 0 ships with five
tools.** Everything else in §3 stays. This cut is pre-approved — take it rather
than improvising a different one or extending the milestone.

---

## 4. Phase 1 — The Agent Inbox in chat (writes)

**Goal:** "manage the TMS" becomes true, with zero new mutation endpoints.

- `list_pending_proposals(agent?, status?)` — wraps the existing
  `/api/agent-actions` read logic.
- `propose_action(type, payload, reasoning)` — writes an `AgentAction` with
  `agent: "chat-agent"`. Add `"chat-agent"` to `LISTABLE_AGENTS` in
  `src/app/api/agent-actions/route.ts` and to the Inbox UI tabs.
  **N6:** the idempotency key (so a retried tool call cannot double-propose)
  needs a schema change — a nullable key column plus a partial unique on
  `AgentAction`, or a sibling table. Phase 1's estimate must include that migration.

**B5 — `decide_proposal(id, verdict, note)`, pinned.**

There is no single decide spine. Three routes, three executors, different
semantics: AR (`ar-agent/execute.ts` — kill-switch, stale-content, edit-schema and
idempotency gates), money-verify (approve = `Acknowledged`, mark-seen only),
reconciliation (a decision×actionType **legality matrix** plus a live re-derive
gate; approving `recon_mark_paid` **marks loads Paid — money state**).

A literal `update AgentAction set status` bypasses every one of those gates —
textbook C-2. Therefore:

- `decide_proposal` **dispatches on the row's `agent` field to the same lib
  helpers the three decide routes call.** It never writes `AgentAction.status`
  directly.
- **`MCP_APPROVABLE` is defined now** as exactly the three money-verify types —
  `verify_vin_mismatch`, `verify_parse_unconfirmed`, `verify_gross_mismatch` —
  whose approve is `Acknowledged` (mark-seen, no side effect). **Every other
  approve** returns the structured "approve this in the app" refusal with a deep
  link, including all `recon_*` (mark_paid moves money state) and all
  `ar-collections` types (send-dunning sends external email; `reply-*` mutate the
  dunning ladder).
- **Dismiss is not uniformly safe.** Recon/verify/dunning cards re-derive on the
  next agent run (recoverable), but `reply-*` cards are one-shot — dismissing a
  `reply-promise` permanently drops a broker's parsed payment promise while the
  ladder keeps dunning them. **Dismiss allowlist = everything except `reply-*`**;
  `reply-*` dismissal gets the deep-link refusal.
- **No bulk-dismiss tool in any phase.** The R3 injection scenario's cheapest
  payoff is a model mass-dismissing the chase inbox.

Gates: writes are `owner`/`admin` only; audit with before/after via
`moneyEditChanges` where money-bearing.

**Exit:** owner clears an Inbox backlog from chat, and a money-moving approval is
correctly *refused* with a deep link.

---

## 5. Phase 2 — ChatGPT compatibility + data-handling decision

- Add `search(query)` and `fetch(id)` tools — the pair ChatGPT's connector and
  deep-research paths expect. Thin aliases over `find_load` / `get_load_packet`
  plus customer/driver resolution.
- Verify the OAuth flow against ChatGPT developer-mode connectors and the OpenAI
  Responses API MCP tool block.
- **Owner decision required before enabling:** consumer ChatGPT data handling is
  not an API DPA. The paid-Gemini-key precedent covered an API key, not a
  consumer chat client. Record the decision in this file.
- Optional: a read-only scoped grant type (no write tools) for lower-trust clients.

**Exit:** owner asks BillingClerk a question from ChatGPT and gets the same answer
Claude gives.

---

## 6. Phase 3 — Reconciliation, the Tier-1 asymmetry

The payoff phase. Everything before it is scaffolding for this.

- `reconcile_deposits(rows)` — owner pastes bank rows; **server** matches against
  open AR (amount + date window + broker family) and returns matched / ambiguous /
  unmatched with confidence and evidence, then **proposes** `mark_paid` batches
  into the Inbox. Server matches; the model judges.
- `get_dispute_packet(loadId)` — inspection damage + photo deep links + ratecon
  link + email metadata + money trail, assembled for a broker dispute.
- `get_payment_history(customerId)` — days-to-pay distribution, remittance format,
  short-pay history. Fold in the remittance cookbook if it was deferred from
  Phase 0.

**Exit:** the 146-load-audit class of work completes in one chat session with
numbers verified against the live DB.

---

## 7. Phase 4 — Additional hosts over the same registry

Only on proven Phase 0–3 usage.

- In-app companion pane: a chat client bound to the same registry, no new tools.
- Telegram intents: the top 2–3 questions MCP telemetry shows the owner actually
  asks, as structured commands — not an open-ended agent loop.
- Accountant connector: scoped read-only grant, P&L + reconciliation tools,
  driver PII excluded by allowlist, per-tool `minRole` revisited.

---

## 8. Phase 5 — Hardening and ops

- Per-tool latency + error metrics; slow-tool budget.
- `asOf` staleness surfacing when a read straddles a cron boundary.
- Scheduled morning brief via a Claude scheduled task (owner-side, no app cron).
- Append every defect found during Phases 0–4 to `docs/DEFECT_LOG.md` with the
  "why didn't our process catch this?" line, per the repo's immune-system rule.
- Revisit: does any tool deserve promotion into a real UI screen? High MCP usage
  on one question is evidence a screen is missing.

---

## 9. Kill criteria

Measured from the audit log (`action LIKE 'mcp.%'`), two weeks after the owner
flips `MCP_ENABLED`:

- **Proven:** owner-initiated tool calls in week 2 **without being prompted to try
  it**, and at least one decision made from a chat answer.
- **Disproven:** usage decays because every answer still requires opening the app
  to verify. → **Stop at Phase 1.** Fold the registry into Telegram canned
  commands and the companion pane; do not build Phases 2–3.

Write the outcome into this file either way.

### Measured outcome — 2026-08-20: gate closed

The production audit does **not** satisfy the proven criterion:

- 12 tool calls total, from one user in one organization, all between
  2026-08-03 22:59Z and 23:18Z.
- Zero tool calls in the seven days ending 2026-08-20, and zero in the preceding
  seven-day window.
- One live Claude grant remains read-only; there are zero live write grants and
  zero `McpInboxProposal` rows.

This proves usage decayed; it does **not** prove why. Per this section's gate,
stop after Phase 1 and do not build Phases 2–3 from an untested assumption.
Reconnect the existing host with explicit write consent, measure ordinary
owner-initiated Phase 1 use, and reopen Phase 3 only after fresh sustained usage
and a real decision made from a connector answer—or an explicit owner decision
to supersede this evidence gate.

---

## 10. Never (any phase)

- Direct mutation tools (no `update_load`, no `send_invoice`).
- Bulk-dismiss of agent proposals.
- Load creation via chat — Telegram ingest and Gmail parse do it better and
  deterministically.
- Raw SQL or generic DB access.
- Driver-facing chat — drivers have the TMA and the mobile app; adding an LLM
  adds hallucination to a currently-deterministic workflow.
- Raw email/document bodies over the wire; presigned R2 URLs over the wire.
- Model-side arithmetic on money.

---

## 11. Review record

- **2026-08-02 — Fable 5:** APPROVED WITH REQUIRED CHANGES. 10 blocking issues
  (B1 proxy allowlist, B2 partial-unique on `McpGrant`, B3 three-part revoke,
  B4 resolver key + consent validation, B5 `decide_proposal` dispatch +
  `MCP_APPROVABLE` + dismiss allowlist, B6 `minRole`, B7 runtime allowlist
  enforcement, B8 `/login`, B9 dynamic client registration, B10 three unpinned
  tool contracts) and 8 non-blocking notes — **all applied to this document.**
  Every blocking claim was independently verified against the repo and the
  installed `better-auth` package before folding in.

- **2026-08-02 — Codex, pre-implementation finding (A1).** Found that
  `plugins/mcp/authorize.mjs` issues an authorization code with no consent screen
  whenever `prompt !== "consent"`, defeating consent-time org binding. Verified
  independently; the finding is correct and was **worse than first reported** —
  the MCP authorize path never checks `hasAlreadyConsented`, so it skips consent
  on *every* request, not only on re-consent, and the plan had additionally never
  specified `oidcConfig.consentPage` (required, or a forced `prompt=consent`
  still falls through to a bare code redirect). **Owner approved the amendment**
  the same day: force consent server-side (§3.2a), set `consentPage`, return
  `consent_required` for `prompt=none`, and add the regression test in §3.8.
  Correction issued to §3.7: B3's original rationale cited the wrong authorize
  implementation; the three-part revoke stands on token-killing grounds instead.
  **Process note:** both the original review and its verification checked
  `oidc-provider/authorize.mjs` because that is where the symbol appeared in a
  repo-wide grep — neither confirmed which authorize implementation the MCP
  endpoint actually calls. Verify the *call path*, not just the symbol.
