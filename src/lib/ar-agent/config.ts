/**
 * AR-agent — per-org configuration (Stage 3, part d).
 *
 * Stored over OrgConfig (the per-tenant key/value store, RLS-governed, keyed by
 * @@unique([orgId,key]) — the QBO-refs precedent). ONE JSON value under one key so
 * the whole config reads/writes atomically; getOrgConfig/setOrgConfig (org-config.ts)
 * each open their own short withOrg tx. NOT secret (isSecret=false) — this is
 * operational policy, not a credential.
 *
 * SERVER-ONLY: pulls in org-config → with-org → db. A client component must never
 * import this (C-8); `import "server-only"` fails such a build immediately.
 *
 * THE KILL SWITCH: `enabled=false` stops the agent dead. It is checked TWICE and
 * INDEPENDENTLY of autonomy — at cron entry (no proposals written, no sends) AND
 * again inside the executor at execute time (C-2: never trust that the caller
 * already checked). autonomy governs only HOW FAR auto-execution goes when enabled.
 *
 * DEFAULTS (spec): enabled TRUE, autonomy "draft-only", maxAutoSendsPerDay 10,
 * maxPerBrokerPerDay 1. A brand-new org therefore PROPOSES from day one (drafts in
 * the Inbox) and AUTO-SENDS nothing.
 *
 * AUTONOMY IS CLOSED AT "draft-only" (signed `na-policy-v1` Decision 3,
 * 2026-08-04; plan §4.4). `autoSendCeiling` returns 0 for every value,
 * `normalizeConfig` coerces every stored value to "draft-only", and the write
 * schema (`arAgentConfigSchema`) 400s anything else. Raising it is a new
 * signed policy version plus the §4.4 evaluation gate — not a config edit.
 */
import "server-only";
import { getOrgConfig, setOrgConfig } from "@/lib/org-config";
import { captureError } from "@/lib/observe";

/** OrgConfig key holding the AR-agent config JSON blob. */
export const AR_AGENT_CONFIG_KEY = "ar_agent_config";

/**
 * Autonomy tier — a comment-documented String union (house style, no enum).
 *
 * ⚠️ THE TYPE IS THREE-VALUED FOR STORAGE COMPATIBILITY ONLY. Signed policy
 * `na-policy-v1` (Decision 3, 2026-08-04) fixes autonomy at **`draft-only`**
 * with an effective auto-send ceiling of **0**, and plan §4.4 forbids autonomy
 * expansion without a separately approved gate. So:
 *  - "draft-only"   : PROPOSE only; a human approves every send. The ONLY
 *                     value the server accepts on write and the only value it
 *                     will resolve to on read.
 *  - "auto-level-1" : legacy stored value. Coerced to "draft-only" by
 *                     `normalizeConfig`; `autoSendCeiling` returns 0 for it.
 *  - "full-auto"    : legacy stored value. Same treatment.
 * A row written before the signature keeps its stored string until it is next
 * written, and reads as `draft-only` every time in between.
 */
export type Autonomy = "draft-only" | "auto-level-1" | "full-auto";

/** Every value the STORED column may legally hold, including the two the
 *  server no longer accepts. Kept so a migration/inspection tool can still
 *  enumerate the historical space. */
const AUTONOMY_VALUES: readonly Autonomy[] = ["draft-only", "auto-level-1", "full-auto"];

/**
 * What the SERVER accepts. One member, and it is the signed one.
 *
 * Exported so the write validator, the settings UI, and any future rollout
 * tooling read the same list instead of each re-deriving "which tiers are
 * allowed" — the C-17 failure mode where a policy tightening lands in one
 * place and the other keeps offering the old choice.
 */
export const SERVER_ACCEPTED_AUTONOMY: readonly Autonomy[] = ["draft-only"];

export interface ArAgentConfig {
  /** KILL SWITCH. false = agent fully off (checked at cron entry AND executor). */
  enabled: boolean;
  autonomy: Autonomy;
  /** Max auto-sends (email dunning) per org per UTC day. Blast cap, enforced at the executor. */
  maxAutoSendsPerDay: number;
  /** Max auto-sends per broker per UTC day. Blast cap, enforced at the executor. */
  maxPerBrokerPerDay: number;
}

export const AR_AGENT_CONFIG_DEFAULTS: ArAgentConfig = {
  enabled: true,
  autonomy: "draft-only",
  maxAutoSendsPerDay: 10,
  maxPerBrokerPerDay: 1,
};

/**
 * How long a claimed "Sending" row is owned by its sender before the recovery
 * path may interpret it (R2 fix, BLOCKER 1).
 *
 * One send is five sequential withOrg round-trips plus one Gmail fetch, all
 * inside a 25s function budget — five minutes is an order of magnitude of
 * headroom, and short enough that a genuinely dead process is recovered on the
 * next cron pass. reconcileSendingActions skips any row whose lease has not yet
 * expired, and the sender re-asserts the lease with an atomic CAS immediately
 * before the irreversible Gmail call, so a row that HAS been interpreted can
 * never subsequently send.
 *
 * ⚠️ If AR ever moves to a sub-5-minute cadence this must shrink with it, or
 * every pass will skip every in-flight row.
 */
export const AR_SEND_LEASE_MS = 5 * 60_000;

/**
 * How long a GmailSendAttempt may sit in "Processing" before the orphan closer
 * moves it to the terminal "Unknown". Only reached when the process that would
 * have finished it died with the attemptId in memory, so the row is invisible to
 * any resolver scanning for "Unknown". Comfortably longer than AR_SEND_LEASE_MS
 * so a live sender is never closed out from under itself (the status:"Processing"
 * CAS is the real guard; this is the second belt).
 */
export const AR_ATTEMPT_STALE_MS = 30 * 60_000;

/**
 * Consecutive `unknown` sends that auto-disable the send authorization.
 *
 * Deliberately NOT the customer-update rule, which disables on the FIRST
 * unknown: one flaky Gmail response must not stop the whole collections program,
 * but three in a row is a broken transport, not noise. Reset to 0 by any
 * `accepted`. At the limit the authorization flips enabled=false with
 * attentionCode "send_unknown_streak" so a human is asked instead of the budget
 * being silently eaten (each `unknown` costs a cap slot and a 4-day cooldown).
 */
export const AR_UNKNOWN_STREAK_LIMIT = 3;

/**
 * The auto-send ceiling. **ZERO, unconditionally, for every autonomy value.**
 *
 * Signed `na-policy-v1` Decision 3 (2026-08-04): autonomy stays `draft-only`
 * and the effective auto-send ceiling is 0 — "Signing did NOT enable any
 * autonomous send... Nothing in Phases 1-2 may raise the effective auto-send
 * ceiling above 0 for any organization." Plan §4.4 adds that autonomy
 * expansion needs its own owner-approved gate (calibrated dataset, blinded
 * gold labels, a 99.5% Clopper–Pearson lower bound, shadow mode, a single
 * opted-in canary, rollback drills) before any of that can change.
 *
 * THE FUNCTION AND ITS CALLER ARE KEPT, ONLY THE MAPPING CHANGED. The single
 * real call site is `run.ts:581` (`const ceiling = autoSendCeiling(config.autonomy)`),
 * which compares a proposal's dunning level against this number; returning 0
 * makes that comparison refuse every level, which is exactly "propose only".
 * Deleting the function instead would have moved the ceiling decision INTO the
 * caller, where a future edit could re-derive a non-zero one without touching
 * anything named "ceiling" (DEFECT_LOG C-17). One place, one answer.
 *
 * The return type stays `0 | 1 | 3` rather than narrowing to `0`: the narrower
 * type would be a compile-time claim the signed table can never be amended,
 * and a `na-policy-v2` that ships a real gate must be able to restore a
 * non-zero mapping here without a type-level rewrite of the call site.
 * `na-policy-v1.test.ts` cross-checks this function against the signed
 * `NA_POLICY_V1_AUTO_SEND_CEILING` constant so the two cannot disagree.
 */
export function autoSendCeiling(autonomy: Autonomy): 0 | 1 | 3 {
  // `autonomy` is deliberately still a parameter: the signature is the seam a
  // future gated policy re-inhabits, and every caller already passes it.
  void autonomy;
  return 0;
}

/**
 * Coerce an untrusted parsed blob into a valid config, filling every field from
 * defaults and clamping the caps to sane non-negative integers (C-5-adjacent: a
 * garbage cap must never silently become a huge/negative blast allowance).
 * Exported for the write validator + tests.
 *
 * AUTONOMY IS COERCED TO `draft-only` FOR EVERY INPUT — not merely for unknown
 * values, which is all it used to do. A row stored as `full-auto` BEFORE the
 * `na-policy-v1` signature must not read back as `full-auto` and re-enable a
 * capability the signed policy set to ceiling 0; §4.4 gates the expansion, and
 * a legacy row is not a gate. This runs on every read path
 * (`getArAgentConfig`) and on every write path (`setArAgentConfig` normalizes
 * before persisting), so a stored legacy value also self-heals the next time
 * the config is written.
 *
 * `AUTONOMY_VALUES` is still referenced so the historical storage vocabulary
 * stays live code rather than a comment: an input outside it is a garbage
 * value (reported the same as before), while an input inside it is a legacy
 * value being deliberately narrowed.
 */
export function normalizeConfig(raw: unknown): ArAgentConfig {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof ArAgentConfig, unknown>>;

  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : AR_AGENT_CONFIG_DEFAULTS.enabled;

  const storedAutonomy = AUTONOMY_VALUES.includes(obj.autonomy as Autonomy)
    ? (obj.autonomy as Autonomy)
    : AR_AGENT_CONFIG_DEFAULTS.autonomy;
  const autonomy: Autonomy = SERVER_ACCEPTED_AUTONOMY.includes(storedAutonomy)
    ? storedAutonomy
    : "draft-only";

  const clampCap = (v: unknown, fallback: number): number => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return fallback;
    return Math.floor(v);
  };

  return {
    enabled,
    autonomy,
    maxAutoSendsPerDay: clampCap(obj.maxAutoSendsPerDay, AR_AGENT_CONFIG_DEFAULTS.maxAutoSendsPerDay),
    maxPerBrokerPerDay: clampCap(obj.maxPerBrokerPerDay, AR_AGENT_CONFIG_DEFAULTS.maxPerBrokerPerDay),
  };
}

/**
 * Read an org's AR-agent config. Absent row OR unparseable JSON → the DEFAULTS
 * (enabled, draft-only) — a new org proposes from day one but auto-sends nothing.
 * Never throws: a read/parse failure captures and returns defaults (fail-SAFE for a
 * read; note the executor still re-checks the kill switch independently).
 */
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

/**
 * Write an org's AR-agent config. Normalizes before persisting (never stores a
 * garbage cap or unknown autonomy). isSecret=false — operational policy, not a
 * credential. Returns the normalized config actually stored.
 */
export async function setArAgentConfig(orgId: string, patch: Partial<ArAgentConfig>): Promise<ArAgentConfig> {
  const current = await getArAgentConfig(orgId);
  const merged = normalizeConfig({ ...current, ...patch });
  await setOrgConfig(orgId, AR_AGENT_CONFIG_KEY, JSON.stringify(merged), false);
  return merged;
}
