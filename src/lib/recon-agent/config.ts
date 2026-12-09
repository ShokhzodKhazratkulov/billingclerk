/**
 * Reconciliation agent — per-org configuration (precision-v2).
 *
 * Stored over OrgConfig (the per-tenant key/value store, RLS-governed, keyed by
 * @@unique([orgId,key]) — the QBO-refs / ar-agent precedent). ONE JSON value under one key
 * so the whole config reads/writes atomically; getOrgConfig/setOrgConfig each open their
 * own short withOrg tx. NOT secret (isSecret=false) — operational policy, not a credential.
 *
 * SERVER-ONLY: pulls in org-config → with-org → db. A client component must never import
 * this (C-8); `import "server-only"` fails such a build immediately.
 *
 * THE reconNoiseSenders list: a normalized lowercase email ("mollye.tatom@acertusdelivers.com")
 * or a "@domain" ("@acertusdelivers.com") that the OWNER marked as noise. The Gmail poller
 * checks it BEFORE carding (a matching sender is skipped + logged, the raw email is STILL
 * archived); the nightly self-cleanup sweep honors it too. This is a human override on top
 * of the deterministic intent gate — a payer whose ops mail keeps slipping through.
 */
import "server-only";
import { getOrgConfig, setOrgConfig } from "@/lib/org-config";
import { captureError } from "@/lib/observe";

/** OrgConfig key holding the recon-agent config JSON blob. */
export const RECON_AGENT_CONFIG_KEY = "recon_agent_config";

export interface ReconAgentConfig {
  /** Senders (normalized) the owner marked as noise: a full email or a "@domain". A
   *  matching email never creates a card (still archived). Deduped, lowercased. */
  reconNoiseSenders: string[];
}

export const RECON_AGENT_CONFIG_DEFAULTS: ReconAgentConfig = {
  reconNoiseSenders: [],
};

/**
 * Normalize ONE sender token to the stored/compared form: lowercased, trimmed. A "@domain"
 * stays a "@domain"; a full "user@domain" stays that. Anything without an "@" or that is
 * blank is rejected (returns null) — we never store a bare word that would match nothing or
 * (worse) match too broadly. Pure. */
export function normalizeNoiseSender(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (s === "") return null;
  // A "@domain" form, or a full "local@domain". Reject anything without an "@".
  if (s.startsWith("@")) return s.length > 1 ? s : null;
  if (s.includes("@")) return s;
  return null;
}

/** Coerce an untrusted parsed blob into a valid config: reconNoiseSenders must be an array
 *  of normalized (non-null) sender tokens, deduped. Unknown/garbage → the empty default.
 *  Exported for the write validator + tests. */
export function normalizeConfig(raw: unknown): ReconAgentConfig {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof ReconAgentConfig, unknown>>;
  const list = Array.isArray(obj.reconNoiseSenders) ? obj.reconNoiseSenders : [];
  const seen = new Set<string>();
  for (const item of list) {
    const norm = normalizeNoiseSender(typeof item === "string" ? item : null);
    if (norm) seen.add(norm);
  }
  return { reconNoiseSenders: Array.from(seen) };
}

/**
 * Read an org's recon-agent config. Absent row OR unparseable JSON → the DEFAULTS (empty
 * list). Never throws: a read/parse failure captures and returns defaults (fail-SAFE — an
 * unreadable config must not accidentally suppress cards).
 */
export async function getReconAgentConfig(orgId: string): Promise<ReconAgentConfig> {
  try {
    const raw = await getOrgConfig(orgId, RECON_AGENT_CONFIG_KEY);
    if (!raw) return { reconNoiseSenders: [] };
    return normalizeConfig(JSON.parse(raw));
  } catch (e) {
    captureError(e, { scope: "recon-agent.config.get", extra: { orgId } });
    return { reconNoiseSenders: [] };
  }
}

/** Read just the noise-sender list for an org (the poller/sweep hot path). */
export async function getReconNoiseSenders(orgId: string): Promise<string[]> {
  return (await getReconAgentConfig(orgId)).reconNoiseSenders;
}

/**
 * Is `fromAddress` in the noise list? True when the full lowercased address is listed, OR
 * when its domain matches a "@domain" entry. Pure (the list is passed in) so the poller can
 * read the list once per run and check every email against it. A blank/garbage address is
 * never noise (returns false — fail-safe toward carding, not suppressing).
 */
export function isNoiseSender(fromAddress: string | null | undefined, list: string[]): boolean {
  if (typeof fromAddress !== "string" || fromAddress.trim() === "" || list.length === 0) return false;
  const addr = fromAddress.trim().toLowerCase();
  const at = addr.lastIndexOf("@");
  const domain = at >= 0 ? addr.slice(at) : ""; // includes the leading "@"
  for (const entry of list) {
    if (entry.startsWith("@")) {
      if (domain === entry) return true;
    } else if (addr === entry) {
      return true;
    }
  }
  return false;
}

/**
 * Add senders to an org's noise list (deduped, normalized). Returns the stored config.
 * Garbage/blank tokens are dropped. isSecret=false — operational policy.
 */
export async function addReconNoiseSenders(orgId: string, senders: string[]): Promise<ReconAgentConfig> {
  const current = await getReconAgentConfig(orgId);
  const merged = normalizeConfig({ reconNoiseSenders: [...current.reconNoiseSenders, ...senders] });
  await setOrgConfig(orgId, RECON_AGENT_CONFIG_KEY, JSON.stringify(merged), false);
  return merged;
}

/**
 * Remove senders from an org's noise list (R12: closes the write-only permanent-
 * suppression gap — before this, a sender added to the list had NO way back off it
 * short of a manual DB edit). Tokens are normalized the same way `add` does, so a
 * caller can pass either the exact stored form or an equivalent-cased/whitespace
 * variant. Returns the stored config; a token that was never on the list is a silent
 * no-op (idempotent, same stance `add` takes on a duplicate).
 */
export async function removeReconNoiseSenders(orgId: string, senders: string[]): Promise<ReconAgentConfig> {
  const current = await getReconAgentConfig(orgId);
  const drop = new Set(
    senders.map((s) => normalizeNoiseSender(s)).filter((s): s is string => s !== null)
  );
  const next = normalizeConfig({
    reconNoiseSenders: current.reconNoiseSenders.filter((s) => !drop.has(s)),
  });
  await setOrgConfig(orgId, RECON_AGENT_CONFIG_KEY, JSON.stringify(next), false);
  return next;
}
