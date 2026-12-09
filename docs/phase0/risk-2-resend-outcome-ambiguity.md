# Phase 0 — Risk 2: Resend transport ambiguity and the fabricated "sent"

**Risk as stated (plan §0.1 item 2):** "Resend transport ambiguity appears to collapse into
`bounced` or later inferred `sent`, while no Resend-specific attempt ledger proves the outcome."

**Verdict: CONFIRMED, and worse than stated in two respects.**

1. The collapse is real in both directions. Three materially different provider situations
   collapse into one `bounced` value, and a *known* `bounced` can subsequently be rewritten as
   `sent` by the reconcile path with no crash required.
2. There is no Resend attempt ledger at all — not even the `Unknown` state that the sibling
   Gmail path already has (`GmailSendAttempt`, `prisma/schema.prisma:2533-2557`).

**Method.** Every claim below is either a file:line I opened, or output I produced by running
code. Two live probes were run against the local throwaway database `na_clean`
(`postgresql://rls_probe:probe@localhost:5433/na_clean`, `NOSUPERUSER NOBYPASSRLS`) using the
**unmodified** production modules. No repository file under `src/`, `prisma/`, `scripts/`,
`e2e/` or `apps/` was created, edited or deleted; no git command was run; production was never
contacted. The probe scripts live outside the repository, in this session's scratchpad
(`/private/tmp/claude-501/.../scratchpad/risk2-probe.ts`, `risk2-ladder.ts`, `risk2-ladder2.ts`,
`seed-risk2.sql`). Throwaway fixture rows are namespaced under org id `orgp0r2` so they cannot
collide with the Risk-3 agent's rows in the same database.

---

## 1. The transport, and what it does and does not know

`src/lib/email.ts` is the *entire* Resend integration. **There is no Resend SDK in this
project** — `node_modules/resend` does not exist and `resend` appears in neither `package.json`
nor `package-lock.json` (verified: `ls -d node_modules/resend` → "No such file or directory";
`grep '"resend"' package.json package-lock.json` → no matches). The only call site anywhere in
`src/` is a hand-rolled `fetch`:

```
src/lib/email.ts:85-93
    const res = await fetchWithTimeout("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs: 10_000,
    });
```

`grep -rn "api.resend.com" src/` returns exactly one hit: `src/lib/email.ts:85`.

### 1.1 Idempotency key: not sent today; supported by the provider

- **Today: no key is sent.** The header block above carries `Authorization` and `Content-Type`
  and nothing else. `grep -rn "Idempotency-Key\|idempotencyKey" src/ prisma/schema.prisma`
  returns no hit on the outbound email path (the hits that exist are the Needs-attention schema
  §10.4 header discussion in `src/lib/needs-attention/schemas.ts:141`, the Telegram update
  ledger, and QBO/mobile claims — none of them Resend).
- **Provider support: yes.** Resend documents an `Idempotency-Key` request header on
  `POST /emails` (fetched 2026-08-04 from `resend.com/docs/api-reference/emails/send-email` and
  `resend.com/docs/dashboard/emails/idempotency-keys`): up to 256 characters, must be unique per
  request, **keys are retained 24 hours**, and a retry with the same key "will give the same
  response, without actually sending the email again". Resend's documentation does *not* specify
  the behaviour when the same key is reused with a *different* payload.
- **Consequence for Phase 4:** because there is no SDK, adding the key is a one-line header
  addition in `email.ts` plus a stable server-derived `requestId` from the caller — no dependency
  work, no version constraint. **But the 24-hour retention is a hard bound on the design.** The
  only automatic caller of the recovery path is the daily cron (`vercel.json`:
  `/api/cron/billing` at `0 8 * * *`), so the gap between a crash and the recovery attempt is up
  to ~24 hours and can exceed it after a missed run. An idempotency-key-based "safe replay" is
  therefore *not* a general solution for this path; it protects a fast retry only. This is
  evidence for the plan's §6.4 position that an ambiguous attempt must terminate at `Unknown`
  rather than be blindly replayed.

### 1.2 The transport already computes the ambiguity signal — and the AR path throws it away

`email.ts` returns `{ ok, messageId, attempted }`, and its own docstring
(`src/lib/email.ts:43-47`) states the contract precisely: `attempted:false` means "no bytes ever
left this process", `attempted:true` after a failure "may still have delivered".

| Situation | `ok` | `attempted` | line |
|---|---|---|---|
| `RESEND_API_KEY` unset — definitive non-send | false | **false** | `email.ts:68` |
| Resend returned non-2xx — definitive non-acceptance | false | true | `email.ts:113` |
| fetch threw / 10s timeout — **genuinely ambiguous** | false | true | `email.ts:118` |
| 2xx | true | true | `email.ts:107` |

Two other callers consume `attempted` and act on it: `src/app/api/invoices/resend/route.ts:63-66`
releases an idempotency claim only when `attempted` is false, and `src/lib/report-email.ts:70`
does the same. **The AR agent does not.** The full AR send site is:

```
src/lib/ar-agent/execute.ts:544-551
      const sent = await sendEmail(to, payload.subject, payload.body, replyTo ? { replyTo } : undefined);
      const count = coveredInvoices.length;
      channel = "email";
      toEmail = to;
      outcome = sent.ok ? "sent" : "bounced";
      messageId = sent.ok ? sent.messageId : null;
```

`sent.attempted` is never read. All three failure rows in the table above become the single
value `"bounced"`.

That value is a lie about the business fact. `prisma/schema.prisma:1970-1973` defines the
column: `"bounced" (a hard bounce came back)`. **No hard bounce is ever recorded here.**
`grep -rn 'bounced' src --include='*.ts'` shows `outcome = "bounced"` is written at exactly one
place — `execute.ts:548` — and there is no Resend webhook or bounce handler that writes it.
The UI (`src/app/agents/agent-inbox-cards.tsx:127-128,152-153`) and the Telegram callback
(`src/lib/telegram/agent-callbacks.ts:170-172`) both render it to the owner as
"Approved — send failed (bounced)". An owner reading "bounced" concludes the broker's mailbox
rejected the message; the actual meaning is "our POST did not return 2xx, or threw, or the API
key was unset".

---

## 2. The reconcile path and its "locked design"

The docstring the plan already names is real and reads as a deliberate, defended decision:

```
src/lib/ar-agent/execute.ts:707-719
 * RECONCILIATION (FIX A): complete any row stuck in "Sending" — the claim committed
 * (decision recorded, and on the trusted path the email is presumed OUT) but the
 * finalize tx failed, so the ledger is missing and the status is non-terminal.
 * Re-runs ONLY the finalize from the STORED payload: rebuilds the covered-invoice
 * fan-out, re-resolves the recipient to reconstruct the outcome, and NEVER touches
 * the mailer — a Sending row is treated as sent-but-unrecorded (locked design: a
 * crash in the tiny claim→send window records a conservative "sent" rather than
 * ever risking a double email). Called at the top of every runArAgentForOrg pass.
```

And the write itself:

```
src/lib/ar-agent/execute.ts:774-780
        } else {
          channel = "email";
          toEmail = to;
          outcome = "sent";
          reasoning =
            `Level-${payload.level} dunning to ${customer?.name ?? payload.context.brokerName} — ` +
            `send assumed delivered; ledger completed by reconcile after a recording failure. [reconciled]`;
        }
```

It is invoked unconditionally at the head of every pass — `src/lib/ar-agent/run.ts:130`
(`base.reconciled = await reconcileSendingActions(orgId);`), reached from the daily cron
(`src/app/api/cron/billing/route.ts:491`) and from the Inbox "Run now" button
(`src/app/api/ar-agent/run/route.ts:57`).

The query it scans has **no age bound and no heartbeat**:

```
src/lib/ar-agent/execute.ts:722-727
    tx.agentAction.findMany({
      where: { orgId, agent: AR_AGENT, status: "Sending" },
      orderBy: { createdAt: "asc" },
      select: { id: true, payload: true, decidedBy: true },
    })
```

A row that has been `Sending` for one second and a row that has been `Sending` for three months
are treated identically.

### 2.1 Live proof that the assumption is written with zero provider contact

Probe `risk2-probe.ts` seeded one `AgentAction` in status `Sending` for a customer whose
`emailSource` is NULL (trusted), replaced `globalThis.fetch` with a tripwire that throws if
called, left `RESEND_API_KEY` unset, and called the production `reconcileSendingActions`.
Real output:

```
{"step":"before","dunningEvents":0,"resendApiKeySet":false}
{
  "step": "after",
  "completed": 1,
  "outboundFetchCalls": 0,
  "action": { "status": "AutoExecuted", "decidedBy": "agent:auto" }
}
{
  "step": "dunningEvents",
  "rows": [
    {
      "level": 2,
      "channel": "email",
      "toEmail": "ap@risk2broker.test",
      "outcome": "sent",
      "messageId": null,
      "sendId": "0ab185eb-41bd-4420-83b3-178f496554c4",
      "agentReasoning": "Level-2 dunning to Risk2 Broker LLC — send assumed delivered; ledger completed by reconcile after a recording failure. [reconciled]"
    }
  ]
}
```

`outboundFetchCalls: 0`, no API key configured, and the ledger now asserts a level-2 dunning
email was sent to `ap@risk2broker.test`.

---

## 3. Exactly which crash points produce a fabricated "sent"

`executeAction` (`execute.ts:379-582`) is three phases: claim tx (`:397-471`), network send
outside any transaction (`:485-551`), finalize tx (`:556-572`). The windows, enumerated:

| # | Window | Reachable how | Bytes on the wire? | What reconcile writes | Fabricated? |
|---|---|---|---|---|---|
| **W0** | Before the claim tx commits | any failure | no | nothing — row still `Proposed`/`Edited` | no |
| **W1a** | Claim **committed server-side, commit ACK lost** (pooler/socket drop) — the `withOrg` promise rejects, the caller sees an error, the row is `Sending` in the database | ordinary network flake on Neon's pooled endpoint | **no** | `"sent"` | **YES** |
| **W1b** | Claim committed, process terminated before `sendEmail` is entered (`:471`→`:544`) | function timeout, instance recycle, deploy rollout, OOM | **no** | `"sent"` | **YES** |
| **W2** | Host termination *during* the provider fetch | Vercel `maxDuration` reached while awaiting a 10s Resend call | unknown | `"sent"` | unprovable either way |
| **W3a** | `sendEmail` returned `ok:true`, then the finalize tx fails | pooler timeout, RLS error, connection exhaustion — **no crash needed** | yes | `"sent"`, but `messageId` **null** | outcome correct, evidence lost |
| **W3b** | `sendEmail` returned `ok:false` (any of the three cases in §1.2), then the finalize tx fails | same — **no crash needed** | maybe none at all | `"sent"` | **YES — a known failure is rewritten as a success** |
| **W4** | Finalize committed, commit ACK lost | network flake | yes | nothing — the guarded `updateMany` at `execute.ts:673` finds `status != "Sending"`, `FinalizeLostRace` rolls back | no (correctly handled) |

Two things about this table matter more than the rest.

**W1a and W1b are the windows the docstring calls "tiny", and the code between the claim commit
and the send is indeed pure and non-throwing** — I read `execute.ts:485-544`: an array `.map`,
variable declarations, a level comparison, a `.trim()`, an `emailSource` comparison, and a
`process.env` read. There is no `await` between the claim's resolution and `sendEmail`. So a
*JavaScript* exception cannot land there. But W1a does not require a JavaScript exception: a
Postgres transaction can commit on the server while the client never receives the
acknowledgement, and `db.ts:16-20` configures a `pg.Pool` against a pooled endpoint with a
10-second connect timeout — precisely the deployment where a lost ACK is a routine event, not an
exotic one. The "tiny window" argument is an argument about *elapsed time*, and W1a's exposure
is not governed by elapsed time.

**W3b requires no crash at all.** The catch block:

```
src/lib/ar-agent/execute.ts:573-580
  } catch (e) {
    // The decision executed (and a trusted-path email may already be OUT), but the
    // ledger/status recording failed. The row stays "Sending" — non-terminal and
    // visible — and reconcileSendingActions completes the recording next run
    // WITHOUT re-sending. Never swallow silently: capture + a greppable reason.
    captureError(e, { scope: "ar-agent.execute.finalize", extra: { orgId, actionId, outcome } });
    return { actionId, status: "Sending", outcome, skippedReason: "finalize_failed_pending_reconcile" };
  }
```

The process survives, returns normally, and the in-memory `outcome` — which may be the
definitively-known `"bounced"` from an unset API key — is discarded. It reaches Sentry and a
`console.error` JSON line (`src/lib/observe.ts:20-28`), and nowhere else. The database has never
heard of it. On the next pass, reconcile re-derives the outcome from the *recipient only* and
writes `"sent"`.

### 3.2 The inverse fabrication: a real send recorded as a skip

Reconcile re-resolves the customer live (`execute.ts:757-773`). If the broker's email was
removed, or its `emailSource` was changed to `"parsed"` between the interrupted execute and the
recovery pass, the same row reconciles to `"skipped-no-email"` or `"skipped-untrusted-email"` —
for a send that may genuinely have gone out. Because `run.ts:325` counts only `"sent"` events,
that invoice then carries no ladder trace at all, and will be proposed again (see §5.2).

### 3.3 What the existing tests do and do not pin

`src/lib/ar-agent/execute.test.ts:721` is titled *"reconcile re-derives a SKIP outcome (no email
on file) — **never fabricates a 'sent'**"*. Read the body (`:721-736`): it seeds a customer with
`email: null` and asserts `skipped-no-email`. It proves the *no-recipient* branch does not
fabricate. It says nothing about the trusted-recipient branch, which fabricates by design and is
pinned by the test at `:673-706` (`expect(dunningEvents.every((e) => e.outcome === "sent")).toBe(true)`).
A Phase 4 implementer skimming test titles will conclude this risk is already covered. It is not.

---

## 4. What `DunningEvent` ends up holding, and whether anything can tell the difference

`DunningEvent` (`prisma/schema.prisma:1952-2004`) has twelve columns. What each holds after a
fabrication, and what a real auto-send holds:

| Column | Real trusted-path send | Reconcile-assumed send | Distinguishable? |
|---|---|---|---|
| `outcome` | `"sent"` | `"sent"` | **no** |
| `channel` | `"email"` | `"email"` | **no** |
| `toEmail` | recipient | recipient (re-resolved *now*, may differ) | no |
| `level` | per-invoice level | per-invoice level | no |
| `sendId` | fresh UUID | fresh UUID | no |
| `sentAt` | send instant | **recovery instant, up to a day late** | not from the row alone |
| `messageId` | provider id, or **null** if the 201 body did not parse (`email.ts:100-106`) | always null (`execute.ts:664-667` documents this) | **near-miss only** |
| `agentReasoning` | template sentence | same, suffixed `"[reconciled]"`, containing `"send assumed delivered"` | **yes — free text only** |

So there is exactly one durable tell, and it is prose in a nullable free-text column.
**Nothing reads it.** `grep -rn 'agentReasoning' src --include='*.ts'` outside tests returns four
hits: `execute.ts:662` (the write) and `execute.ts:753,766,772,779` (the strings), plus an
unrelated recon-agent field. No `select` anywhere in the codebase includes `agentReasoning` from
`DunningEvent`. There is no `AND agentReasoning NOT LIKE '%[reconciled]%'` anywhere.

The structured filter one might reach for — `outcome='sent' AND channel='email' AND messageId IS NULL`
— returns a **superset**: it also matches every genuine send whose Resend 201 body failed to
parse, and every genuine send made before the reply substrate existed or with `AR_REPLY_TO`
unset (`prisma/schema.prisma:1988-1991` says so explicitly). It cannot be used to correct a
ledger after the fact.

Every consumer therefore reads a fabricated send as fact:

- `src/lib/ar-agent/run.ts:304-337` — the escalation ladder (see §5).
- `src/lib/ar-agent/execute.ts:325-338` — `countSendsToday`, the daily blast caps.
- `src/lib/mcp/tools/broker-dossier.ts:119-130` — surfaces `outcome` as the broker's last touch.
- `src/lib/mcp/tools/chase-list.ts:350-358` — surfaces `outcome` per customer.
- `src/lib/mcp/tools/load-packet.ts:505`.
- `src/app/agents/agent-inbox-cards.tsx:127` — the owner's screen.

**This is the finding that makes Risk 2 dangerous rather than merely untidy: the ledger entry
for an email that was never sent is byte-for-byte indistinguishable, in every field any code
reads, from the entry for one that was.** There is no post-hoc audit that can separate them, so
there is no remediation path for a ledger that has already been written this way — only a
schema change that starts recording the difference going forward.

The `AuditLog` row does not help. `finalizeSend` writes one audit entry
(`execute.ts:677-698`) with `action: "ar_agent.dunning_executed"` and `route` from
`input.route`. Reconcile passes `systemActor(orgId, "ar-agent")` (`execute.ts:729`) and
`route: "GET /api/cron/billing"` (`execute.ts:794-795`), which is *identical* to what a genuine
cron auto-send passes (`run.ts:540` and `run.ts:603`). For a reconciled **manual** approve it is
worse than uninformative: the audit
trail attributes the send to the system and the cron route, while the human who approved it
survives only in `AgentAction.decidedBy`.

---

## 5. Blast radius — measured, not reasoned

Both directions were run through the real, unmodified `proposeForInvoice`
(`src/lib/ar-agent/propose.ts:148`), fed the `PriorSend[]` exactly as `run.ts:324-333` builds it
(`if (ev.outcome !== "sent") continue;` — `run.ts:325`).

### 5.1 A fabricated "sent" suppresses a real send — the customer is never chased

`propose.ts:193` (`if (recent && daysSince(recent.sentAt, todayDay) < SEND_COOLDOWN_DAYS) return null;`)
and `propose.ts:209` (`if (level <= alreadySent) return null;`) both key on that filtered set.
Output of `risk2-ladder.ts` (invoice 45 days past due, on-time broker):

```
{"case":"no prior events (baseline)","proposal":{"level":4,...}}
{"case":"fabricated 'sent' 1 day ago (reconcile assumption)","proposal":null}
{"case":"fabricated 'sent' 30 days ago (level 2)","proposal":{"level":3,...}}
{"case":"fabricated 'sent' 30 days ago (level 4)","proposal":null}
```

- **Immediate suppression:** for `SEND_COOLDOWN_DAYS = 4` (`propose.ts:89`) the invoice is not
  proposed at all. A daily cron therefore skips it for four consecutive runs.
- **Permanent suppression at level 4:** a fabricated level-4 touch caps the ladder — nothing can
  exceed 4, so `level <= alreadySent` is true forever and that invoice never re-enters the
  queue. (Level 4 is an internal call-note, so this particular case is defensible; it is listed
  for completeness of the suppression mechanics.)

The sharper consequence is the **chain**. `risk2-ladder2.ts`, running the real proposer over a
sequence in which *every* touch is a fabrication:

```
--- A: chain on fabricated sends ---
{"at":"d+3 no history","p":{...,"level":1,"reasoning":"3d past due, 3d past their 0d norm; → level 1 gentle reminder."}}
{"at":"d+10 after fabricated L1@d+3","p":{...,"level":2,"reasoning":"10d past due, ...; escalating from level 1 (prior touch unanswered); → level 2 firm reminder."}}
{"at":"d+18 after fabricated L2@d+10","p":{...,"level":3,"reasoning":"18d past due, ...; escalating from level 2 (prior touch unanswered); → level 3 final notice."}}
{"at":"d+26 after fabricated L3@d+18","p":{...,"level":4,"reasoning":"26d past due, ...; escalating from level 3 (prior touch unanswered); → level 4 flag for a human call (no email)."}}
```

The ladder climbs to completion and terminates at level 4 — "flag for a human call (no email)" —
having never emailed the broker once. The reasoning strings the owner reads say "prior touch
unanswered" about touches that never happened. This is the concrete money outcome: an unpaid
invoice ages 26+ days through a full dunning ladder with zero customer contact, and the system
reports it as fully chased.

**Caps compound it.** `countSendsToday` (`execute.ts:325-338`) counts distinct
`COALESCE(sendId, id)` over rows with `outcome="sent" AND channel="email"` since UTC midnight.
A reconciled assumption satisfies both predicates, so it consumes the day's blast budget
(`maxAutoSendsPerDay` default 10, `maxPerBrokerPerDay` default 1 — `config.ts:50-55`). A
fabricated send for broker X on the recovery day blocks the *genuine* auto-send for broker X
that same day.

### 5.2 The collapsed "bounced" permits duplicates — the customer is chased repeatedly

Because `run.ts:325` drops every non-`"sent"` event, a `"bounced"` leaves **no ladder trace at
all**: no cooldown, no never-downgrade, no `priorLevel3Cycles`. `risk2-ladder2.ts`:

```
--- B: bounced leaves no ladder trace ---
{"dayPastDue":8,"priorSends":0,"level":2}
{"dayPastDue":9,"priorSends":0,"level":2}
{"dayPastDue":10,"priorSends":0,"level":2}
{"dayPastDue":11,"priorSends":0,"level":2}
```

The only thing standing between this and a daily duplicate is the per-day proposal dedupe in
`existingProposalBlocks` (`run.ts:639-689`), which blocks a *second* proposal on the *same UTC
day* and nothing beyond that. So the loop is: day N proposes level 2, auto-executes, the fetch
times out at 10 s *after Resend already accepted the message*, `ok:false` → `"bounced"`, no
ladder trace, no cap consumed (caps count only `"sent"`); day N+1 proposes level 2 again. **A
broker whose mail host is merely slow gets the identical firm-reminder email every single day**,
and the org's own blast caps never engage because the caps also count only `"sent"`.

This is the exact scenario `email.ts:116-117` warns about in a comment — "the request body may
have reached Resend before the 10s client-side timeout fired" — and which the AR path then
ignores by discarding `attempted`.

### 5.3 The human is told the send succeeded when the ledger is empty

`decideAgentAction` maps the finalize failure through unchanged: `execute.ts:1196` reaches
`{ kind: "executed", status: result.status, outcome: result.outcome, level }` because
`result.outcome` is non-null. `skippedReason: "finalize_failed_pending_reconcile"` is **dropped
on the floor**. The route returns HTTP 200:

```
src/app/api/agent-actions/[id]/decide/route.ts:96-97
      case "executed":
        return NextResponse.json({ ok: true, status: result.status, outcome: result.outcome });
```

So on a finalize failure after a failed send the operator sees `ok: true, status: "Sending",
outcome: "bounced"` — and the database, a day later, says `sent`. The operator was shown one
fact and the ledger records the opposite, with nothing linking the two.

---

## 6-ANSWERED — measured against production, 2026-08-04

The five questions in §6 below were left open when this report was written. They have since been
answered by running the §6 queries against the production Neon database
(`ep-lingering-violet-ai6nu2hl-pooler`, read-only, SELECT statements only). The answers change the
severity of this risk, so they are recorded here rather than in a separate document.

| Question | Measured answer |
|---|---|
| Has the fabrication already happened? | **No.** `agentReasoning LIKE '%[reconciled]%'` matches **0 rows**. |
| Rows stuck in `Sending` right now? | **0.** No pending fabrication anywhere. |
| Is the `"bounced"` path live? | **No.** `outcome='bounced'` has **never** been written. |
| Has any dunning email ever been sent? | **No.** `outcome='sent'` has **never** been written — 0 rows, any channel. |
| Total `DunningEvent` rows, all time | **3**, across **1 org**, all `skipped-untrusted-email`, all `messageId` NULL, 2026-07-23 → 2026-08-04. |
| `RESEND_API_KEY` / `RESEND_FROM` | Key **SET**; **`RESEND_FROM` UNSET**, `AR_REPLY_TO` UNSET. |

Corroborating: `AgentAction` for `ar-collections` is 98 Expired / 5 Proposed / 3 Approved / 2 Dismissed
and **0 Sending**. The 3 approvals map exactly onto the 3 `skipped-untrusted-email` events — the
trusted-address gate held every time, so the trusted branch that fabricates has never been entered.

**What this changes.** §4 argued that a fabricated ledger row is indistinguishable from a real one and
therefore has "no remediation path". That remains true of the mechanism, but the measurement shows there
is **nothing to remediate**: the ledger is clean, and the fix needs no backfill, no data repair, and no
historical correction arm.

**What it does not change.** The defect is not benign, it is *unarmed*. It arms itself the moment AR
sending is switched on — which today requires only that `RESEND_FROM` be set and the autonomy ceiling be
raised above 0 (Risk 5 measured `draft-only`, `autoSendCeiling=0`). Every window in the §3 table is still
open in the code. The correct conclusion is that this fix must land **before** activation, not that it is
less urgent: fixing it now costs a schema change, and fixing it after activation costs a schema change
plus an unauditable ledger.

---

## 6. What is UNVERIFIABLE-WITHOUT-PROD (as written before the measurement above)

Everything above is code and local execution. The following require the production system and
are stated as questions, not as numbers:

1. **Has this already happened, and how often?** Run against the production database:
   ```sql
   SELECT date_trunc('day', "sentAt") AS day, count(*) AS assumed_sends, count(DISTINCT "sendId") AS emails
   FROM "DunningEvent"
   WHERE "agentReasoning" LIKE '%[reconciled]%'
   GROUP BY 1 ORDER BY 1 DESC;
   ```
   and the same predicate split by `outcome`. This is the only query that can find them, and it
   only works because of the free-text suffix — treat the result as a lower bound, since a row
   whose `agentReasoning` was ever null or rewritten is invisible.
2. **Are there rows stuck in `Sending` right now?**
   ```sql
   SELECT id, "orgId", "decidedBy", "decidedAt", "createdAt", now() - "createdAt" AS age
   FROM "AgentAction"
   WHERE agent = 'ar-collections' AND status = 'Sending'
   ORDER BY "createdAt";
   ```
   Any row older than one cron interval means the recovery path is not running for that org
   (kill switch off, or the cron not reaching it).
3. **Is the `"bounced"` path live at all?**
   ```sql
   SELECT outcome, count(*), min("sentAt"), max("sentAt")
   FROM "DunningEvent" GROUP BY outcome ORDER BY 2 DESC;
   ```
   A non-zero `bounced` count is the collapsed-transport signal; each one is one of the three
   §1.2 situations and the row cannot say which.
4. **Is `RESEND_API_KEY` / `RESEND_FROM` actually configured in production?** Memory of prior
   sessions records `RESEND_FROM` as an open item, and an unset `RESEND_API_KEY` makes
   `email.ts:66-69` return `ok:false, attempted:false` for **every** send — i.e. every AR
   dunning outcome in production would be `"bounced"`, and any finalize failure among them would
   become a `"sent"` for an email that provably never left the process. Read the Vercel project
   environment (dashboard, not `vercel env pull` — see the known-blank-CLI note) and confirm.
5. **Sentry retention.** Whether the `ar-agent.execute.finalize` breadcrumbs from past W3b events
   still exist determines whether any historical fabrication can be attributed at all.

---

## 7. What this means for the plan

The plan's §6.4 `OutboundSendAttempt` and its §9 rule ("never Sent/Delivered from acceptance or
recipient trust alone") are **necessary, and this report supplies the entrenchment the gate asked
for**: the code they must override says "locked design" at `src/lib/ar-agent/execute.ts:714`.
That comment is not wrong about the trade-off it names — it correctly chose "never double-email"
over "never over-claim". It is wrong that those are the only two options; a third state
(`Unknown`, resolved by provider lookup) was simply not available when it was written, because
no attempt ledger existed.

Concretely, Phase 4 must:

1. **Add the attempt ledger** (`OutboundSendAttempt`, §6.4). The Gmail path already has the
   shape — `GmailSendAttempt` with `Processing | Sent | Unknown | Failed`
   (`prisma/schema.prisma:2533-2557`). Resend has nothing.
2. **Write `PreDispatch` before the provider call and `Processing` at dispatch**, so the
   recovery path can tell W1 (no bytes) from W2/W3 (bytes) instead of assuming. This is what
   collapses the seven-row table in §3 into two decidable cases.
3. **Stop discarding `sent.attempted` at `execute.ts:548`.** `attempted:false` is a *provable*
   non-send and must never reconcile to `"sent"`; `attempted:true` with `ok:false` is `Unknown`,
   not `bounced`.
4. **Stop discarding the known outcome at `execute.ts:579`.** If the finalize tx fails after a
   send whose result is known, that result must survive in durable storage, not only in Sentry.
5. **Send `Idempotency-Key`** on `email.ts:85` (provider-supported, no SDK change needed) — but
   design for its 24-hour expiry, which the daily-cron recovery cadence exceeds.
6. **Feed the ladder from attempts, not from `outcome === "sent"`** — §9 already requires this
   for `run.ts:325` and `propose.ts:43-46,193,209`. §5.2 above is the measured proof that
   *omitting* an ambiguous attempt from the ladder is not the safe default: it produces
   unbounded duplicate chasing, and the caps do not stop it because the caps count `"sent"` too
   (`execute.ts:325-338` must move to the same signal).
7. **Rename or delete the misleading test title** at `execute.test.ts:721`, and add a test that
   states the trusted-recipient behaviour honestly.

One thing the plan does not currently say and should: **`"bounced"` is a misnomer in the live
schema.** `prisma/schema.prisma:1972-1973` promises "a hard bounce came back" and no code ever
delivers on it. Whatever Phase 4 does with the ambiguity, the vocabulary needs a value that
means "our provider call failed" distinct from a value that means "the recipient's server
rejected the message", or the owner-facing copy will keep asserting a delivery fact the system
has never observed.
