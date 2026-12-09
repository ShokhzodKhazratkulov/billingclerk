# Phase 0 — Risk 5: "current AR configuration already supports `auto-level-1` and `full-auto`, so a human-only rollout is not true until participating organizations are inventoried and explicitly placed in `draft-only`"

**Verdict: UNVERIFIABLE_WITHOUT_PROD — but with the code half CONFIRMED and one component of the risk DISPROVEN.**

Three separable claims live inside Risk 5. They do not all land the same way.

| Claim | Verdict | Basis |
|---|---|---|
| The deployed code supports `auto-level-1` and `full-auto`, and either one sends a real broker email with no human approving that specific message | **CONFIRMED from code** | `src/lib/ar-agent/config.ts:57-67`, `src/lib/ar-agent/run.ts:538-611`, `src/lib/ar-agent/execute.ts:508-552`; 150 tests re-run green |
| A "human-only rollout" is not established until every org is inventoried | **CONFIRMED** | The cron fans out over **every** `Organization` (`src/app/api/cron/billing/route.ts:96-106`), so the surface is all tenants, not one canary. There is no feature flag, env var, or deploy-time switch anywhere that forces `draft-only` — the only control is the per-org stored value |
| A never-configured organization is at risk | **DISPROVEN** | An absent, empty, or unparseable config resolves to `draft-only` (`config.ts:98-112`, `75-95`). Fail-safe is correct in **all four** degradation modes I could construct, and I proved the unparseable case against a live database |

Everything below was reached by opening the file cited or by running the command shown and quoting its real
output. Nothing is inferred from naming, and no production system was touched — `.env` is read-denied to this
agent, so every number in the §7 SQL section is a query **to be run**, never a result I am claiming.

---

## 1. The setting, its storage, and its values

There is exactly **one** setting. It is `autonomy`, a field inside a single JSON blob.

`src/lib/ar-agent/config.ts:26-47`:

```ts
/** OrgConfig key holding the AR-agent config JSON blob. */
export const AR_AGENT_CONFIG_KEY = "ar_agent_config";

export type Autonomy = "draft-only" | "auto-level-1" | "full-auto";
const AUTONOMY_VALUES: readonly Autonomy[] = ["draft-only", "auto-level-1", "full-auto"];

export interface ArAgentConfig {
  /** KILL SWITCH. false = agent fully off (checked at cron entry AND executor). */
  enabled: boolean;
  autonomy: Autonomy;
  maxAutoSendsPerDay: number;
  maxPerBrokerPerDay: number;
}
```

**Storage.** One row in `OrgConfig`, `key = 'ar_agent_config'`, `value` = `JSON.stringify(config)`,
`isSecret = false` (`config.ts:119-124`). `OrgConfig` is `@@unique([orgId, key])`
(`prisma/schema.prisma:383-393`), so there is at most one row per organization. The value is written through
`setOrgConfig(orgId, key, value, false)` (`src/lib/org-config.ts:29-41`), which opens its own `withOrg`
transaction.

**Meaning of each value** — `config.ts:29-34` states it, and `config.ts:56-67` implements it:

```ts
/** The auto-send ceiling per autonomy tier. Level 4 is NEVER auto in any tier. */
export function autoSendCeiling(autonomy: Autonomy): 0 | 1 | 3 {
  switch (autonomy) {
    case "auto-level-1":
      return 1; // level 1 only
    case "full-auto":
      return 3; // levels 1–3 (never 4)
    case "draft-only":
    default:
      return 0; // propose only, auto-send nothing
  }
}
```

| Value | Ceiling | What the agent DOES |
|---|---:|---|
| `draft-only` | 0 | Writes `AgentAction` rows with status `Proposed`. `executeAction` is never called. No email leaves the system without a human clicking Approve. |
| `auto-level-1` | 1 | Everything above, **plus** it auto-sends every level-1 ("gentle reminder") broker statement itself. Levels 2–4 still wait for a human. |
| `full-auto` | 3 | Auto-sends levels 1, 2 and 3 — gentle, firm, and **final notice** — with no human step. Level 4 is a `flag-for-call` internal note and never emails in any tier. |

Confirmed by test, not only by reading. `src/lib/ar-agent/config.test.ts:41-45`:

```ts
it("draft-only → 0 (propose only)", () => expect(autoSendCeiling("draft-only")).toBe(0));
it("auto-level-1 → 1",              () => expect(autoSendCeiling("auto-level-1")).toBe(1));
it("full-auto → 3 (never 4)",       () => expect(autoSendCeiling("full-auto")).toBe(3));
```

## 2. Where the value is read, and by whom it can be written

**Read — two call sites, both server-only.**

1. `src/lib/ar-agent/run.ts:120` — `const config = await getArAgentConfig(orgId);` at the top of the cron
   stage. Its `autonomy` field is consumed once, at `run.ts:538`:
   `const ceiling = autoSendCeiling(config.autonomy);`
2. `src/lib/ar-agent/execute.ts:384` — a second, independent read inside the executor. **The executor reads
   the config again but uses only `enabled` and the two caps; it does not re-check `autonomy`.** The level
   ceiling is enforced solely by the caller (`run.ts:539` and `run.ts:593`). That asymmetry is deliberate
   (`execute.ts:383` — "KILL SWITCH … independent of autonomy") but it means autonomy is a **single-point**
   gate, unlike the kill switch and the caps which are double-checked.

**Write — exactly one path in the entire repository.**

```
$ grep -rn "ar_agent_config" --exclude-dir=node_modules --exclude-dir=.next --exclude-dir=.git .
docs/phase0/inventory-source-states-and-health.md:358: …
docs/phase0/inventory-source-states-and-health.md:417: …
src/lib/ar-agent/config.ts:27:export const AR_AGENT_CONFIG_KEY = "ar_agent_config";
src/lib/ar-agent/config.test.ts:99:    expect(key).toBe("ar_agent_config");
```

`setArAgentConfig` has one non-test caller: `src/app/api/agent-config/route.ts:45`, inside
`PUT /api/agent-config`, gated by `requireRole(["owner", "admin"])` (`route.ts:35`) and validated by
`arAgentConfigSchema` (`src/lib/validation.ts:866-871`), which is a closed `z.enum` over the three values.
The write is audited as `ar_agent.config_updated` (`route.ts:53`). There is **no** MCP tool, no seed script,
no migration, and no onboarding flow that writes this key — I grepped `src/`, `scripts/`, `prisma/`, `e2e/`
and the repo root.

**Consequence for the rollout claim:** the autonomy tier is a plain owner/admin setting behind a Settings
card (`src/components/settings/ar-agent-section.tsx:35-47`, whose own copy for `full-auto` reads *"Levels 1–3
send on their own"*). Any owner or admin can move an organization out of `draft-only` at any moment with one
`PUT`. Nothing in the codebase can prevent that during a rollout. §8 records what would have to exist for the
plan's promise to be enforceable rather than merely observed.

## 3. The default for an organization that has never configured it

`src/lib/ar-agent/config.ts:49-54`:

```ts
export const AR_AGENT_CONFIG_DEFAULTS: ArAgentConfig = {
  enabled: true,
  autonomy: "draft-only",
  maxAutoSendsPerDay: 10,
  maxPerBrokerPerDay: 1,
};
```

`config.ts:103-112` is the reader:

```ts
export async function getArAgentConfig(orgId: string): Promise<ArAgentConfig> {
  try {
    const raw = await getOrgConfig(orgId, AR_AGENT_CONFIG_KEY);
    if (!raw) return { ...AR_AGENT_CONFIG_DEFAULTS };
    return normalizeConfig(JSON.parse(raw));
  } catch (e) {
    captureError(e, { scope: "ar-agent.config.get", extra: { orgId } });
    return { ...AR_AGENT_CONFIG_DEFAULTS };
  }
}
```

Four degradation modes, all resolving to `draft-only`:

| Stored state | Path | Result |
|---|---|---|
| No row | `if (!raw)` → defaults | `draft-only` |
| `value = ''` | `!raw` is true for `''` → defaults | `draft-only` |
| Value is not JSON | `JSON.parse` throws → `catch` → defaults | `draft-only` |
| Value parses but `autonomy` is unknown/absent | `normalizeConfig` (`config.ts:80-82`) | `draft-only` |

I proved the third case against a live database rather than trusting the reading — see §6, rows
`org_p0e` (value `this is not json`) and `org_p0f` (value `{"autonomy":"full-auto"`, truncated: it *contains*
the token `full-auto` yet must not be honoured). Both resolve to `draft-only`.

**Important nuance the plan should carry:** the default for `enabled` is **`true`**, not false. A
never-configured organization therefore **does run the agent and does write `Proposed` rows every day** — it
just never auto-sends. `config.ts:18-20` states this intentionally: *"A brand-new org therefore PROPOSES from
day one (drafts in the Inbox) but AUTO-SENDS nothing until an owner opts into auto-level-1/full-auto."* For
the Needs-attention rollout this matters: item volume is not zero for an unconfigured tenant, only outbound
email is.

## 4. The critical question — the exact configuration under which an email reaches a broker with no human approving that message

**Answer: `enabled === true` AND `autonomy !== "draft-only"` AND `maxAutoSendsPerDay > 0` AND
`maxPerBrokerPerDay > 0`.** All four must hold. Any one of them being false stops every autonomous send.

### 4.1 The full trace, scheduler → `sendEmail`

The scheduled entry point is Vercel Cron (`vercel.json`: `{"path": "/api/cron/billing", "schedule": "0 8 * * *"}`).

| # | Gate | Location | Blocks the send when |
|---|---|---|---|
| 0 | Cron auth | `src/app/api/cron/billing/route.ts:47-55` | `CRON_SECRET` unset (fail-closed) or bearer/query mismatch |
| 1 | Per-org fan-out | `route.ts:96-106` | Never — **every** `Organization` row is iterated. There is no allow-list |
| 2 | Once-per-UTC-day claim | `route.ts:479-490` (`NotificationLog` `kind="ar-agent-cron"`, unique on `dedupeKey`) | The stage already ran today |
| 3 | **Kill switch** | `run.ts:120-123` — `if (!config.enabled) return {...base, enabled:false, skippedReason:"kill_switch"}` | `enabled === false`. Returns *before any read or write* |
| 4 | Eligibility (data) | `run.ts:280-284` — `paymentMethod: "BILL"`, `invoiceStatus IN (Invoiced, Sent, Overdue)`, `paidDate: null` | COD loads, paid invoices, unbilled rows are never chased |
| 5 | **Ladder + cooldown** | `src/lib/ar-agent/propose.ts:191-193` — `if (recent && daysSince(...) < SEND_COOLDOWN_DAYS) return null` (`SEND_COOLDOWN_DAYS = 4`, `propose.ts:89`) | A touch on the same invoice within 4 days. Also: never-downgrade (`propose.ts:209`), norm+grace threshold (`propose.ts:257`), thin-history cap at level 2 (`propose.ts:217`) |
| 6 | Follow-up pause (propose side) | `run.ts` step 0.5 → `propose.ts` `ActivePause` | An active promise / dispute-hold for that broker |
| 7 | **Autonomy ceiling** | `run.ts:538-539` — `const ceiling = autoSendCeiling(config.autonomy); if (ceiling > 0) {` | `draft-only` → ceiling 0 → the entire auto-execute block is skipped. **This is the gate Risk 5 is about** |
| 8 | DB-side level bound | `run.ts:560-561` — `ceiling === 1 ? { actionType: ACTION_SEND_DUNNING, payload: { contains: '"level":1,' } } : { actionType: ACTION_SEND_DUNNING }` | Level-4 rows carry `actionType = "flag-for-call"` and are excluded by type; under `auto-level-1`, levels 2–3 are excluded by a payload substring match |
| 9 | Pause gate (send side) | `run.ts:589-592` | A leftover `Proposed` row whose broker went under an active pause after the row was written |
| 10 | JS-side level re-check | `run.ts:593-596` — `if (level > ceiling) { base.autoSkipped += 1; continue; }` | Defence in depth over gate 8 |
| 11 | **Kill switch, re-checked** | `execute.ts:383-387` | `enabled === false` (C-2: never trust the caller) |
| 12 | Claim / idempotency | `execute.ts:389-407, 465-471` — `updateMany` guarded on `status IN ('Proposed','Edited')` → `'Sending'` | A concurrent approve already claimed the row (`flipped.count === 0` → `lost_race`) |
| 13 | Decide-time chaseability | `execute.ts:408-437` | Any covered invoice went paid/voided/COD between draft and send → `stale_content`, nothing sent |
| 14 | **Daily caps (auto only)** | `execute.ts:443-453` — `if (source === "auto" && payload.level <= 3) { … if (orgSends >= config.maxAutoSendsPerDay) … if (brokerSends >= config.maxPerBrokerPerDay) … }` | Today's distinct sent emails already reached the org cap or that broker's cap. **A cap of `0` blocks unconditionally** (`0 >= 0`) |
| 15 | **Level 4 is never email** | `execute.ts:508-514` | Level 4 → `channel = "telegram-digest"`, mailer untouched |
| 16 | **Recipient trust** | `execute.ts:517-533` | No address → `skipped-no-email`; `Customer.emailSource === "parsed"` (OCR-seeded) → `skipped-untrusted-email` |
| — | **THE SEND** | `execute.ts:544` — `const sent = await sendEmail(to, payload.subject, payload.body, replyTo ? { replyTo } : undefined);` | — |

The call that performs the autonomous send is `run.ts:598-604`:

```ts
const res = await executeAction(row.id, {
  source: "auto",
  now,
  decidedBy: "agent:auto",
  actor,
  audit: { route: "GET /api/cron/billing" },
});
```

`decidedBy: "agent:auto"` and the resulting terminal status `AutoExecuted` (`execute.ts:395`) are the durable
fingerprint of a message no human approved. That is exactly what §7 Q4 counts.

### 4.2 Two facts about the trace that materially affect the rollout

**(a) The gate is single-point.** Every other consequential gate is checked twice — the kill switch at
`run.ts:121` and again at `execute.ts:385`; the level at `run.ts:560` (DB) and again at `run.ts:593` (JS).
`autonomy` is checked **once**, at `run.ts:538`. Any future caller of `executeAction(id, { source: "auto" })`
that does not itself consult `autoSendCeiling` would auto-send under `draft-only`. Today there is exactly one
such caller — I verified it:

```
$ grep -rn "source: \"auto\"" --include="*.ts" src | grep -v "\.test\."
src/lib/ar-agent/run.ts:599:          source: "auto",
```

This is not a defect today. It is the reason the plan's Phase-4 unified decision path must not add a second
one without re-deriving the ceiling.

**(b) The same autonomy applies to an on-demand, human-triggered run.** `POST /api/ar-agent/run`
(`src/app/api/ar-agent/run/route.ts:57`) calls `runArAgentForOrg` directly. Its own docstring
(`route.ts:36-42`) is explicit: *"NO caps bypass, NO autonomy change … If autonomy allows auto-send, this
manual run can auto-execute up to the SAME daily/per-broker caps."* So a non-`draft-only` org can emit
autonomous emails **between** cron windows, on a button press, and the human pressing that button has not
reviewed the individual messages. An inventory that only reasons about the 08:00 UTC cron under-counts the
exposure window.

### 4.3 What is *not* a bypass — checked and cleared

- **`reconcileSendingActions`** (`execute.ts:720-800`) runs on every pass, including under `draft-only`
  (`run.ts:130`, before the ceiling check). It **never** calls the mailer — `execute.ts:713-716` states it and
  the body confirms it: no `sendEmail` between lines 720 and 800. It records a conservative `"sent"` outcome
  for an interrupted trusted-path send. That is a *ledger* write, not an email. (Its correctness is Risk 2's
  subject, not Risk 5's.)
- **Telegram approvals** (`src/lib/telegram/agent-callbacks.ts`, reached from `route.ts:453-458`) route
  through `decideAgentAction` → `executeAction(source: "manual")` with `decidedBy: "telegram:<id>"`. The cron
  comment at `route.ts:452-454` is accurate: *"the SAME manual-approve path the web Inbox uses … no new
  autonomy."* A human tapped a button on a specific message.
- **A manual approve is deliberately uncapped and pause-exempt** (`execute.ts:443` — `source === "auto"`
  only; `run.ts:585-588` comment). That is human authority overriding policy, by design, not an autonomy leak.

## 5. The autonomy surface is wider than `ar_agent_config` — a second broker-facing auto-email path exists

Risk 5 as written scopes only the AR agent. The inventory must be wider, because a **separate** unattended
path in the same cron sends email directly to brokers.

`src/app/api/cron/billing/route.ts:361-375`:

```ts
const dunningOn = await dunningEmailsEnabled(CRON_ORG_ID);
if (dunningOn) {
  for (const [email, { name, lines }] of brokerReminders) {
    const ok = await attemptEmail(
      email,
      `Past-due invoice reminder — ${lines.length} load(s)`,
      …
```

This is the pre-agent dunning loop. It has **no** ladder, **no** cooldown, **no** cap, **no**
`emailSource` trust check, and **no** `AgentAction` row — so it is invisible to any inventory that counts
`AgentAction` rows or reads `ar_agent_config`. Its only gate is `dunningEmailsEnabled(orgId)`
(`src/lib/delivery-prefs.ts:76-78`), which is opt-**in**: `src/lib/delivery-prefs.ts:31-37` returns
`row?.value === "on"`, so an absent row is OFF. It is stored in `AppConfig` under the key
`` `dunning_emails:${orgId}` `` (`delivery-prefs.ts:17`), a **different table** from `OrgConfig` and one that
carries **no RLS** (measured in §6.2).

A rollout that places every org in `draft-only` but leaves `dunning_emails:<orgId> = 'on'` somewhere has not
achieved a human-only outbound posture. §7 Q3 is the query that settles it.

For completeness, the other four automation switches (`src/lib/automation-prefs.ts:20-25`:
`automation_recon_agent`, `automation_recon_shadow`, `automation_gmail_evidence`, `automation_verify_agent`)
default **ON** when absent (`automation-prefs.ts:31-33`), but none of them sends a broker email — they gate
ingestion and proposal generation. They are in Q3 for the plan's §1.1 "4 disabled" baseline, not because they
are an email risk. The reconciliation agent's own config (`src/lib/recon-agent/config.ts:25-33`) holds only a
noise-sender list; **it has no autonomy field at all.**

## 6. Live measurements (local throwaway database only)

Database: `postgresql://usaidkhujaev@localhost:5433/na_clean` (owner, `rolbypassrls = t`) and
`postgresql://rls_probe:probe@localhost:5433/na_clean` (`rolbypassrls = f`). Six fixture organizations were
inserted to cover every branch. **No production access; no writes to any production system.**

### 6.1 The reader's fail-safe behaviour, proven end to end

The §7 Q2 query (which reimplements `normalizeConfig` in SQL) run against those fixtures:

```
     org_id  |        org_name        |      config_state       | effective_enabled | effective_autonomy | max_auto_sends | max_per_broker
 ------------+------------------------+-------------------------+-------------------+--------------------+----------------+---------------
  org_p0d    | Delta Never Configured | no row -> DEFAULTS      | t                 | draft-only         |             10 |             1
  org_p0a    | Alpha Carriers         | stored                  | t                 | draft-only         |             10 |             1
  org_p0b    | Bravo Logistics        | stored                  | t                 | full-auto          |             25 |             3
  org_p0c    | Charlie Transport      | stored                  | f                 | auto-level-1       |             10 |             1
  org_p0e    | Echo Corrupt Config    | UNPARSEABLE -> DEFAULTS | t                 | draft-only         |             10 |             1
  org_p0f    | Foxtrot Half JSON      | UNPARSEABLE -> DEFAULTS | t                 | draft-only         |             10 |             1
```

`org_p0f`'s raw value is the truncated string `{"autonomy":"full-auto"` — it *contains* the token
`full-auto`, and a naive text-matching inventory would flag it as a full-auto tenant. Both the application
(`JSON.parse` throws → `catch` → defaults) and the Q2 query (`pg_input_is_valid` guard) correctly resolve it
to `draft-only`. This is why §7 does **not** offer a `value LIKE '%full-auto%'` shortcut.

`org_p0c` is the case an inventory must not mis-read in the other direction: `autonomy = auto-level-1` but
`enabled = false`. The kill switch wins (`run.ts:121`), so it sends nothing. It is nevertheless *one PUT away*
from sending, which is why Q1/Q2 report both fields rather than a single verdict column.

### 6.2 THE TRAP — this inventory query silently lies under a non-`BYPASSRLS` role

`OrgConfig` carries FORCE row-level security. Measured:

```
$ psql … -c "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
             WHERE relname IN ('Organization','OrgConfig','AppConfig','AgentAction','DunningEvent');"
   relname    | relrowsecurity | relforcerowsecurity
--------------+----------------+---------------------
 AppConfig    | f              | f
 Organization | f              | f
 OrgConfig    | t              | t
 DunningEvent | t              | t
 AgentAction  | t              | t
```

`Organization` is **not** RLS-governed; `OrgConfig` **is**. So a `LEFT JOIN` from `Organization` to
`OrgConfig` under a non-bypass role returns **every organization with a NULL config** — which the query then
labels "no row → DEFAULTS → draft-only". The inventory reports a clean bill of health and returns zero rows of
evidence that anything is wrong. I ran exactly that:

```
$ psql "postgresql://rls_probe:probe@localhost:5433/na_clean" -c "
    SELECT o.id AS org_id, o.name,
           CASE WHEN c.id IS NULL THEN 'DEFAULTS (no row)' ELSE 'STORED' END AS config_source, c.value
    FROM \"Organization\" o
    LEFT JOIN \"OrgConfig\" c ON c.\"orgId\"=o.id AND c.key='ar_agent_config'
    WHERE o.id IN ('org_p0a','org_p0b','org_p0c');"

 org_id  |       name        |   config_source   | value
---------+-------------------+-------------------+-------
 org_p0a | Alpha Carriers    | DEFAULTS (no row) |
 org_p0b | Bravo Logistics   | DEFAULTS (no row) |
 org_p0c | Charlie Transport | DEFAULTS (no row) |
```

`org_p0b` is stored `full-auto`. The query reported it as draft-only defaults, with no error and no warning.
This is DEFECT_LOG class **C-1** (bare queries under RLS see 0 rows) applied to a compliance check. The Q0
preflight in §7 exists solely to make this failure impossible to miss: if `bypasses_rls` is `f` and
`orgconfig_rows_visible` is `0`, **the rest of the output is worthless**.

### 6.3 Test suite re-run (not a claim from reading)

```
$ npx vitest run src/lib/ar-agent/config.test.ts src/lib/ar-agent/run.test.ts \
                 src/lib/ar-agent/execute.test.ts src/app/api/agent-config/route.test.ts

 ✓ src/lib/ar-agent/config.test.ts (15 tests) 4ms
 ✓ src/lib/ar-agent/run.test.ts (40 tests) 65ms
 ✓ src/app/api/agent-config/route.test.ts (11 tests) 13ms
 ✓ src/lib/ar-agent/execute.test.ts (84 tests) 40ms

 Test Files  4 passed (4)
      Tests  150 passed (150)
```

The three tests that pin the behaviour Risk 5 describes:

- `run.test.ts:387` — draft-only: *"draft-only → executeAction never called"*, `expect(executeAction).not.toHaveBeenCalled()`.
- `run.test.ts:792-803` — full-auto: `expect(executeAction).toHaveBeenCalledOnce()`, `call.source === "auto"`, `call.decidedBy === "agent:auto"`.
- `run.test.ts:827-846` — auto-level-1 does **not** auto-execute a level-4 proposal.

## 7. The exact read-only SQL for the coordinator

Run **as a `BYPASSRLS` / owner role** (on Neon: the owner role the migrations run as — not the application's
`rls_app` role). Four `SELECT`s, no DDL, no DML. Q0 is not optional: it is the proof the other three are
meaningful.

The bundle as run and validated is at
`/private/tmp/claude-501/-Users-usaidkhujaev-BillingClerk/27a8e09f-b0fe-4dc3-b997-4863041cfa10/scratchpad/risk5-inventory.sql`
(scratchpad, not in the repo). It executed clean end-to-end against PostgreSQL 16.13.

### Q0 — preflight. If this row is wrong, discard everything below it.

```sql
SELECT current_user                                                     AS role,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypasses_rls,
       (SELECT rolsuper     FROM pg_roles WHERE rolname = current_user) AS is_superuser,
       (SELECT count(*) FROM "Organization")                            AS orgs_visible,
       (SELECT count(*) FROM "OrgConfig")                               AS orgconfig_rows_visible,
       (SELECT count(*) FROM "OrgConfig" WHERE key = 'ar_agent_config') AS ar_config_rows_visible,
       current_setting('app.current_org', true)                         AS app_current_org_guc,
       now()                                                            AS query_timestamp,
       current_database()                                               AS database,
       version()                                                        AS server_version;
```

Accept the run only if `bypasses_rls = t` (or `is_superuser = t`). `orgconfig_rows_visible = 0` while
`orgs_visible > 0` is the §6.2 failure mode. Record `query_timestamp`, `database` and `server_version` in the
Phase 0 handback — Phase 0's hard gate requires the baseline timestamp and database identity.

### Q1 — the authoritative raw inventory. Cast-free; cannot error on any stored value.

```sql
SELECT o.id                                              AS org_id,
       o.name                                            AS org_name,
       CASE WHEN c.id IS NULL THEN 'NO ROW -> DEFAULTS'
            ELSE 'STORED' END                            AS config_source,
       c.value                                           AS ar_agent_config_raw,
       c."updatedAt"                                     AS config_updated_at,
       c."isSecret"                                      AS config_is_secret
FROM "Organization" o
LEFT JOIN "OrgConfig" c
       ON c."orgId" = o.id
      AND c.key     = 'ar_agent_config'
ORDER BY o.name, o.id;
```

This is the query of record. It reads the JSON as text, so a corrupt row is displayed rather than crashing the
run. `config_updated_at` tells you when the tier was last touched — the plan's canary sign-off needs that date.

### Q2 — effective config, mirroring `normalizeConfig` exactly. **PostgreSQL 16+ only** (`pg_input_is_valid`).

Check `server_version` from Q0 first. If the server is older than 16, skip Q2 and read Q1 by eye — do **not**
substitute a `CASE WHEN value ~ '^\s*\{'` guard: I tested that guard and it still raises
`ERROR: invalid input syntax for type json` on a `{`-prefixed truncated value (fixture `org_p0f`).

```sql
WITH cfg AS (
  SELECT o.id            AS org_id,
         o.name          AS org_name,
         c.value         AS raw,
         c."updatedAt"   AS config_updated_at,
         CASE WHEN c.value IS NOT NULL
               AND c.value <> ''
               AND pg_input_is_valid(c.value, 'jsonb')
              THEN c.value::jsonb END AS j
  FROM "Organization" o
  LEFT JOIN "OrgConfig" c
         ON c."orgId" = o.id
        AND c.key     = 'ar_agent_config'
)
SELECT org_id,
       org_name,
       CASE WHEN raw IS NULL THEN 'no row -> DEFAULTS'
            WHEN j   IS NULL THEN 'UNPARSEABLE -> DEFAULTS'
            ELSE 'stored' END                                            AS config_state,
       CASE WHEN j IS NULL THEN true
            WHEN jsonb_typeof(j->'enabled') = 'boolean'
              THEN (j->>'enabled')::boolean
            ELSE true END                                                AS effective_enabled,
       CASE WHEN j IS NULL THEN 'draft-only'
            WHEN j->>'autonomy' IN ('draft-only','auto-level-1','full-auto')
              THEN j->>'autonomy'
            ELSE 'draft-only' END                                        AS effective_autonomy,
       CASE WHEN j IS NULL THEN 10
            WHEN jsonb_typeof(j->'maxAutoSendsPerDay') = 'number'
             AND (j->>'maxAutoSendsPerDay')::numeric >= 0
              THEN floor((j->>'maxAutoSendsPerDay')::numeric)::int
            ELSE 10 END                                                  AS effective_max_auto_sends_per_day,
       CASE WHEN j IS NULL THEN 1
            WHEN jsonb_typeof(j->'maxPerBrokerPerDay') = 'number'
             AND (j->>'maxPerBrokerPerDay')::numeric >= 0
              THEN floor((j->>'maxPerBrokerPerDay')::numeric)::int
            ELSE 1 END                                                   AS effective_max_per_broker_per_day,
       config_updated_at,
       raw
FROM cfg
ORDER BY 3, org_name, org_id;
```

**Reading it.** An organization can autonomously email a broker if and only if
`effective_enabled = t` AND `effective_autonomy <> 'draft-only'` AND
`effective_max_auto_sends_per_day > 0` AND `effective_max_per_broker_per_day > 0`.
Every other row is presently mute — but only `effective_autonomy = 'draft-only'` is mute *by policy*; the
others are mute by a switch an admin can flip in one request.

### Q3 — the second broker-facing auto-email path, plus the §1.1 automation baseline.

```sql
SELECT o.id                                        AS org_id,
       o.name                                      AS org_name,
       COALESCE(d.value, '(absent)')               AS dunning_emails_raw,
       (COALESCE(d.value, 'off') = 'on')           AS legacy_cron_dunning_enabled,
       COALESCE(ra.value, '(absent = ON)')         AS automation_recon_agent,
       COALESCE(va.value, '(absent = ON)')         AS automation_verify_agent,
       COALESCE(ge.value, '(absent = ON)')         AS automation_gmail_evidence,
       COALESCE(rs.value, '(absent = ON)')         AS automation_recon_shadow
FROM "Organization" o
LEFT JOIN "AppConfig" d  ON d.key  = 'dunning_emails:'            || o.id
LEFT JOIN "AppConfig" ra ON ra.key = 'automation_recon_agent:'    || o.id
LEFT JOIN "AppConfig" va ON va.key = 'automation_verify_agent:'   || o.id
LEFT JOIN "AppConfig" ge ON ge.key = 'automation_gmail_evidence:' || o.id
LEFT JOIN "AppConfig" rs ON rs.key = 'automation_recon_shadow:'   || o.id
ORDER BY o.name, o.id;
```

Note the inverted defaults, which are easy to misread: `dunning_emails` absent means **OFF**
(`delivery-prefs.ts:31-37`); the four `automation_*` keys absent mean **ON** (`automation-prefs.ts:31-33`).
`legacy_cron_dunning_enabled = t` on any row is a **rollout blocker independent of AR autonomy**.

### Q4 — has an autonomous send ever actually happened? (Behaviour, not configuration.)

```sql
SELECT a."orgId"                                                        AS org_id,
       a.status,
       CASE WHEN a."decidedBy" = 'agent:auto'    THEN 'agent:auto (NO HUMAN)'
            WHEN a."decidedBy" IS NULL           THEN '(undecided)'
            WHEN a."decidedBy" LIKE 'telegram:%' THEN 'human (telegram)'
            ELSE 'human (web userId)' END                               AS decided_by_class,
       count(*)                                                         AS rows,
       min(a."decidedAt")                                               AS first_decided_at,
       max(a."decidedAt")                                               AS last_decided_at
FROM "AgentAction" a
WHERE a.agent = 'ar-collections'
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

`decidedBy = 'agent:auto'` is written only at `run.ts:601`, and `status = 'AutoExecuted'` only at
`execute.ts:395` / `execute.ts:735`. Any such row is a message that went out with no human approving it.
Zero such rows across all organizations is the strongest available evidence that the human-only posture has
actually held so far — configuration says what is *possible*, Q4 says what has *happened*.

If Q4 returns `agent:auto` rows, follow up with this (also read-only) to see whether they were real emails or
recorded skips — `DunningEvent` is RLS-governed too, so the same `BYPASSRLS` requirement applies:

```sql
SELECT e."orgId", e.channel, e.outcome, count(DISTINCT COALESCE(e."sendId", e.id)) AS distinct_emails,
       min(e."sentAt") AS first_sent, max(e."sentAt") AS last_sent
FROM "DunningEvent" e
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

## 8. What would have to be TRUE for the plan's "human-controlled first release" claim to hold

Stated as a checklist the coordinator can sign against, in evidence order.

1. **Q0 shows `bypasses_rls = t`.** Without this, items 2–5 are unverified regardless of what they print.
2. **Q2 shows `effective_autonomy = 'draft-only'` for every organization** — and for the canary org, from Q1,
   `config_source = 'STORED'` with an explicit `"autonomy":"draft-only"`, not `NO ROW -> DEFAULTS`. The plan's
   Phase 0 gate says "explicitly `draft-only`"; a defaulted org is *behaviourally* draft-only but carries no
   recorded decision and no `updatedAt`, so it cannot be audited later. Writing the row is a one-line
   owner/admin `PUT /api/agent-config` with `{"autonomy":"draft-only"}` — an owner action, not a code change,
   and therefore outside Phase 0's read-only boundary.
3. **Q3 shows `legacy_cron_dunning_enabled = f` for every organization.** This path bypasses the agent
   entirely (§5) and has no cap, no cooldown, and no recipient-trust gate.
4. **Q4 returns no `agent:auto` rows**, or every such row is accounted for and dated before the rollout
   window.
5. **A closing acknowledgement that items 2 and 3 are point-in-time, not enforced.** This is the honest part.
   There is no feature flag, environment variable, deploy-time switch, or server-side rollout lock anywhere in
   the codebase that constrains `autonomy`. The only control is the stored value, and `requireRole(["owner",
   "admin"])` on `PUT /api/agent-config` (`route.ts:35`) is the only thing between an admin and `full-auto`.
   Between the inventory and the release, one Settings click can invalidate the inventory silently. If the
   plan wants "human-controlled" to be an *invariant* rather than an *observation*, Phase 1 needs a
   server-side rollout gate — the smallest correct shape is for the ceiling to be computed as
   `min(autoSendCeiling(config.autonomy), rolloutCeiling())` where `rolloutCeiling()` is 0 while the flag is
   on, enforced at `run.ts:538` **and** re-derived inside `executeAction` so the gate stops being
   single-point (§4.2a). That is a Phase-1 design note, not a Phase-0 change; no such code was written.

## 9. Why the verdict is UNVERIFIABLE_WITHOUT_PROD

The code establishes with certainty that `auto-level-1` and `full-auto` exist, are reachable, and send real
broker email with no per-message human approval; and that everything degrades to `draft-only`. It cannot
establish what any production organization is currently set to, because that lives in a single `OrgConfig`
row per tenant in the production database, which this agent cannot reach (`.env` is read-denied; the only
databases I touched were the local throwaway `na_clean` instances named in §6). Section 7 is the whole of what
would settle it.

---

## Appendix — commands, artefacts, and boundary compliance

- **Files opened** (all paths absolute under `/Users/usaidkhujaev/BillingClerk/`):
  `src/lib/ar-agent/config.ts`, `run.ts`, `execute.ts`, `propose.ts`, `templates.ts`, `risk.ts`;
  `src/app/api/agent-config/route.ts`; `src/app/api/ar-agent/run/route.ts`;
  `src/app/api/cron/billing/route.ts`; `src/lib/org-config.ts`; `src/lib/delivery-prefs.ts`;
  `src/lib/automation-prefs.ts`; `src/lib/recon-agent/config.ts`; `src/lib/validation.ts`;
  `src/components/settings/ar-agent-section.tsx`; `prisma/schema.prisma`; `vercel.json`;
  and the four test files named in §6.3.
- **Write-path census:** `grep -rn "ar_agent_config" --exclude-dir=node_modules --exclude-dir=.next
  --exclude-dir=.git .` → 2 source hits + 2 doc hits; `grep -rn "setArAgentConfig"` → 1 non-test caller;
  `grep -rn "source: \"auto\"" --include="*.ts" src | grep -v "\.test\."` → 1 hit (`run.ts:599`);
  `grep -rn "executeAction(" --include="*.ts" src | grep -v "\.test\."` → 2 callers
  (`run.ts:598` auto, `execute.ts:1174` manual); `grep -rn "sendEmail(" --include="*.ts" src |
  grep -v test` → 7 sites, of which 2 are broker-facing unattended paths (`execute.ts:544`,
  `cron/billing/route.ts:325`).
- **Databases used:** local throwaway `postgresql://usaidkhujaev@localhost:5433/na_clean` (owner,
  `rolsuper = t`, `rolbypassrls = t`) and `postgresql://rls_probe:probe@localhost:5433/na_clean`
  (`rolsuper = f`, `rolbypassrls = f`). Six fixture organizations (`org_p0a`…`org_p0f`) were inserted there.
- **SQL bundle:** `/private/tmp/claude-501/-Users-usaidkhujaev-BillingClerk/27a8e09f-b0fe-4dc3-b997-4863041cfa10/scratchpad/risk5-inventory.sql`
  (scratchpad, not in the repo). Executed verbatim against PostgreSQL 16.13; all four queries returned rows.
- **Boundary:** no production access, no write to any production system, **no `git` command of any kind**,
  no migration, no `prisma` invocation, and no change to any file under `src/`, `prisma/`, `scripts/`,
  `e2e/` or `apps/`. The only file written into the repository is this report.
