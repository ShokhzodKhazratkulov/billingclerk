# Hand-off — 2026-09-10 · Web Inbox wave (driver messages on the web; decision queue → /decisions)

Branch `feat/web-inbox-wave` (base `origin/main` 8eb8e67f). PR: **#471** (https://github.com/ums222/BillingClerk/pull/471). Coordinated by Claude Fable 5.1; built by Sonnet (rename, UI) and Opus (backend); reviewed by four Opus adversarial lenses; adjudicated by measurement.

## 1. State

| Field | Value |
| --- | --- |
| What shipped | (a) the decision queue moved from `/inbox` to `/decisions` (+ `/decisions/evidence`); (b) driver↔dispatch messages got a web API, a per-user read cursor table and a `/inbox` page; (c) nav, badges, redirects, MCP deep links + copy, the INBOX_CONTRACT ledger (D10a) and the defect log updated |
| Owner rulings | D2/D3 (this session): `/emails` already existed (the Gmail mailbox), so the queue moved to `/decisions`, `/inbox` = driver messages (same word as the mobile Inbox tab), bare `/inbox` deliberately NOT redirected; gstack decision `1d440b5c` supersedes `9a044f71` |
| Gates at tip | tsc 0 · lint 0 errors · LOC OK · wave DB suites + targeted 118 files / 877 tests · `npm test` 1085 files / 9973 tests · `next build` exit 0 (routes `/inbox`, `/decisions`, `/decisions/evidence`, four `/api/operations/inbox*`) · migrate diff no drift · live RLS probes as `rls_app` pass |
| Review | four Opus lenses (tenancy/auth, migration/DB/concurrency, UI cache/bundle/refusal, rename completeness/repo law): every verdict SHIP-WITH-FIXES, zero HOLD; all findings fixed in the same wave (defect log C-89/C-90/C-91 + eleven instances D-2026-0910-29…39) |
| Prod smoke | PASSED 2026-09-10 18:46–18:49Z on deployment `billing-clerk-9mow2i7zl` (release push `4f3aeda8`): Maruf's Simulator message reached web `/inbox` (badge 1, bold row, thread); the web reply (row `authorRole owner`, key `web:<userId>:<uuid>`, audit `POST /api/operations/inbox`) pushed to Maruf's physical device (`MobilePushReceipt` 15 → 16) and the phone answered "Hello"; owner cursor = the reply's createdAt; `/inbox/evidence?x=1` 308 → `/decisions/evidence?x=1`; 0 × 5xx in 25 min of prod logs. Full table: PR #471 comment |
| Mobile | untouched (`apps/mobile/**` unchanged; the mobile route `/api/mobile/v1/operations/inbox` is byte-identical in behaviour — its refusal mapper moved to a shared module and now also carries `code`, which the native client ignores) |

## 2. What changed for the user

- **Dispatch sees driver messages on the web.** `/inbox` lists every Active conversation of the org (driver, load, last message, unread count), opens a thread, replies (the driver's phone gets the existing "Dispatch message" push), starts a new thread with a driver, and shows an unread badge in the sidebar. Owner/admin/dispatcher only; accountant/readonly/driver web sessions get an explicit 403.
- **The decision queue is now called Decisions** (`/decisions`, `/decisions/evidence`). `/agents*` and `/inbox/evidence` still redirect there. A bookmark to bare `/inbox` opens messages; the messages page carries a one-release "Looking for the decision queue? It moved to Decisions." notice (also on its 403 copy for accountants).
- **Connector copy** (claude.ai Haulspan MCP tool titles/descriptions, consent screen, tool messages) says "decision queue" / "Decisions", never "Inbox", for the queue. Tool names and schemas unchanged.

## 3. How it works (for the next engineer)

- Storage: `OperationsConversation` / `OperationsMessage` (unchanged) + new `OperationsConversationRead` (orgId, conversationId, userId, lastReadAt; RLS enabled+forced; composite same-tenant FK; membership FK; seeded at migration time for office members × existing conversations so "unread" starts at deploy).
- Read cursor semantics (C-89): the cursor advances to the newest message the transaction can SEE (`max(createdAt)`), never to the wall clock, in one atomic `INSERT … ON CONFLICT … GREATEST` — an in-flight (minted-but-uncommitted) driver message can never be swallowed, and the cursor is monotonic without a lock.
- Unread predicate exists ONCE (`src/lib/operations-inbox/read.ts`): `createdAt > COALESCE(lastReadAt, -infinity) AND authorUserId <> reader`. The list's per-row counts use the 100-conversation window; the list `unreadTotal` and the badge are org-wide over Active conversations (C-73); the list exposes `hasMore`.
- Send: the web adapter (`src/lib/operations-inbox/send.ts`) namespaces the idempotency key `web:<userId>:<requestId>` (C-7) and, for a thread-addressed reply, appends into THAT conversation via `sendOperationsMessageToConversation` (driver must be Active; subject untouched; Archived → Active) instead of re-deriving the target from the load (C-26). The native driver/load path is unchanged.
- Push: `deliverOperationsMessageNotification`'s office→driver branch now also requires `memberships.some.driverId = targetDriverId` (C-31: the device row's driverId is a denormalized copy).
- Web send is rate-limited (`operationsMessage`, 30/min per org, fail-open like every limiter here); the native route is not (an outbox drain must not be throttled).
- Client: TanStack hooks in `src/lib/hooks/use-operations-inbox.ts` with a tested invalidation table; the read-through effect dedupes on the LAST SEEN MESSAGE ID (C-90), the composer is keyed per conversation (C-91), the requestId is regenerated on the first edit after a failed send (C-26), refusal copy keys on the wire's `code` (C-16), a stale `?c=` renders an explicit state (C-4), the badge query is gated by role.

## 4. Verified on production before merge (read-only)

- Neon prod PostgreSQL 18.6; migrate role `neondb_owner` has BYPASSRLS (the migration's preflight passes); `pg_default_acl` grants `rls_app=arwd` on new tables (no explicit GRANT needed, precedent tables checked); the one unfinished `_prisma_migrations` row (`20260821220000_trip_settlement_integration`) is marked rolled back.
- Baseline: 2 conversations in org_default (Maruf's test thread `cmtvqqcy6…`, Umidjon's 3-message thread), 15 push receipts, Maruf's install holds the only driver push token; `Driver.status` values in prod are exactly `Active` / `Inactive`.
- Decision queue: 232 open cards, 129 attachable to a Billing invoice row, decisions per week 303 / 66 / 3 / 2 — dormant. The owner is considering replacing the page with AI quick-action labels on Billing rows (separate wave; see §7).

## 5. Environment recipe

- Gate DB: `docker run -d --name bc-inbox-pg18 -p 127.0.0.1:5561:5432 -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=inbox_gate postgres:18-alpine`; role `rls_app` (NOBYPASSRLS) bootstrapped per README; DB tests: `DATABASE_URL=postgresql://postgres:pg@127.0.0.1:5561/inbox_gate RLS_APP_DATABASE_URL=postgresql://rls_app:local-rls-app@127.0.0.1:5561/inbox_gate npx vitest run src/lib/operations-inbox src/app/api/operations src/lib/rls-coverage.test.ts`. CI is billing-blocked: these DB suites run ONLY when a human runs that command.
- Fresh worktrees: `npm install` skips postinstall scripts (npm install-scripts policy) → run `npx prisma generate` before `tsc`/`next build`, or you get ~2,000 phantom errors. `next build` needs `node --max-old-space-size=8192 node_modules/next/dist/bin/next build` on this machine.
- zsh trap: never name a shell variable `path` (it is `$PATH`).

## 6. Process notes (what to do differently)

- The plan named a rename target (`/emails`) that already existed as another page. Probe the namespace before a plan names a route/model/key (gstack learning `plan-route-names-need-namespace-probe`).
- A follow-up edit was dispatched into a worktree a lens was still reviewing (lens 1 F5). Freeze means freeze: no edits to a tree under review; spin a sibling branch for follow-ups.
- The LOC ratchet applies to test files; the second commit of a stack needs the same gate list as the first (a 592→698-line test file slipped past a "tests only" assumption and was caught by `check:loc` on the merged tree).

## 7. Open items

- **Owner:** release push (`origin/main` → `release/mobile-pti-push-20260812`) after merge; it also deploys #468 (`src/lib/compliance/alert-marker.ts`) and #469. Prod cleanup of the two test loads and Maruf's test message (recipes in checkpoint `20260910-124620-…`).
- **Owner (product):** the decision-queue page's fate — AI quick-action labels on Billing rows (129 of 232 open cards fit an invoice row; 103 do not: pipeline alarms, unmatched/needs-review evidence).
- **Known scaling characteristic, not changed:** the unread scan is O(messages in the window) — measured 4–16 ms at 30k messages on the gate DB; a conversation-grain badge would change the count's meaning (threads vs messages). Revisit if an org passes ~100k messages.
- **Pre-existing, not this wave:** `src/lib/inbox/bulk.db.test.ts` and `src/lib/inbox/actions/handlers/recon-money.db.test.ts` fail identically on `origin/main` 8eb8e67f against a fresh gate DB (`PostPaymentError: Payment posting is briefly paused while the ledger cutover finishes` — the payment-ledger cutover gate is not activated in a fresh database). They are not in this wave's gate list.
- **Not measured:** the `/inbox/evidence` → `/decisions/evidence` redirect's query-string forwarding was verified as config (test) only; `curl -I` it after deploy.
- Office installs still have no push token (mobile app registration on a physical office device) — the web badge covers the gap for now.
