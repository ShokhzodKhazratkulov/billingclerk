/**
 * The MCP connector-capability vocabulary (plan §14 rule 13).
 *
 * ZERO server imports by law, same rule as `connection-display.ts`: this
 * module is small, pure, and safe to import from either a server module
 * (`consent.ts`, `session.ts`) or a "use client" component in the future
 * without risking a `db`/`with-org`/`pg` transitive import breaking the build
 * (DEFECT_LOG C-8). Keep it that way — no `@prisma/client`, no `@/lib/db`.
 */

/** The complete, ordered vocabulary. Widening this array needs no migration:
 * `McpGrant.capabilities` is a plain TEXT[] (see
 * 20260805010000_mcp_grant_capabilities).
 *
 * `propose` is deliberately separate from `write`: it may persist an inert,
 * attributable proposal, but it cannot approve or execute that proposal.
 * `write` remains the stronger operational capability and implies `propose`
 * for legacy grants minted before the narrower tier existed. */
export const MCP_CAPABILITIES = [
  "read",
  "propose",
  "write",
  "full_inbox_v1",
] as const;

export type McpCapability = (typeof MCP_CAPABILITIES)[number];
/** Mutation contexts exposed directly to tools. `full_inbox_v1` is an
 * execution-policy flag layered over the operational `write` context, not a
 * fourth raw database surface. */
export type McpMutationCapability = "propose" | "write";

/** User-facing access levels. `full` means the explicitly frozen v1 Inbox
 * action set; it never includes account, membership, settings, connector
 * administration, or future actions added after this consent generation. */
export const MCP_ACCESS_LEVELS = ["view", "propose", "operate", "full"] as const;
export type McpAccessLevel = (typeof MCP_ACCESS_LEVELS)[number];

/**
 * F8: the single named constant for the "write" capability/scope token.
 * `consent-form.tsx` (a "use client" component — this module is safe for it
 * to import) previously compared `props.scopes` against the bare string
 * literal `"write"` in three places; a typo in one of them would silently
 * stop rendering the write-access warning while the other checks kept
 * working. Import this instead of retyping the literal.
 */
export const MCP_WRITE_CAPABILITY: McpCapability = "write";
export const MCP_PROPOSE_CAPABILITY: McpCapability = "propose";
export const MCP_FULL_INBOX_V1_CAPABILITY: McpCapability = "full_inbox_v1";

const CAPABILITY_SET: ReadonlySet<string> = new Set(MCP_CAPABILITIES);
const ACCESS_LEVEL_SET: ReadonlySet<string> = new Set(MCP_ACCESS_LEVELS);

export function isMcpCapability(value: unknown): value is McpCapability {
  return typeof value === "string" && CAPABILITY_SET.has(value);
}

export function isMcpAccessLevel(value: unknown): value is McpAccessLevel {
  return typeof value === "string" && ACCESS_LEVEL_SET.has(value);
}

/** Exact, ordered authority represented by each selectable consent level. */
export function capabilitiesForAccessLevel(
  accessLevel: McpAccessLevel
): McpCapability[] {
  switch (accessLevel) {
    case "view":
      return ["read"];
    case "propose":
      return ["read", "propose"];
    case "operate":
      return ["read", "propose", "write"];
    case "full":
      return ["read", "propose", "write", "full_inbox_v1"];
  }
}

/**
 * The maximum authority an OAuth request makes selectable. `write` is the
 * protocol umbrella for either persistent proposals or operational actions;
 * the owner's explicit access-level selection narrows this ceiling in
 * `capabilitiesForConsentSelection`.
 */
export function capabilitiesForRequestedScopes(
  scopes: readonly string[]
): McpCapability[] {
  return scopes.includes(MCP_WRITE_CAPABILITY)
    ? ["read", "propose", "write", "full_inbox_v1"]
    : ["read"];
}

/**
 * Resolve the user's explicit consent selection against the maximum authority
 * the OAuth client requested. A client that asked only for read access cannot
 * trick the POST route into widening itself by submitting a stronger level.
 */
export function capabilitiesForConsentSelection(
  scopes: readonly string[],
  accessLevel: McpAccessLevel
): McpCapability[] | null {
  const selected = capabilitiesForAccessLevel(accessLevel);
  return mcpCapabilitiesSubsetOf(
    selected,
    capabilitiesForRequestedScopes(scopes)
  )
    ? selected
    : null;
}

/**
 * The effective capability set of a grant row, defensive against a malformed
 * or (pre-migration test fixture) absent DB value. A row that cannot prove it
 * holds a capability never gets the benefit of the doubt — it falls back to
 * the one every grant has held since before this column existed.
 */
export function mcpGrantCapabilities(
  raw: readonly string[] | null | undefined
): McpCapability[] {
  const held = new Set((raw ?? []).filter(isMcpCapability));
  // Every valid connector capability includes reads. A legacy `write` grant
  // also keeps the proposal ability it had before `propose` became explicit.
  held.add("read");
  if (held.has("full_inbox_v1")) held.add("write");
  if (held.has("write")) held.add("propose");
  return MCP_CAPABILITIES.filter((capability) => held.has(capability));
}

export function mcpGrantHasCapability(
  raw: readonly string[] | null | undefined,
  capability: McpCapability
): boolean {
  return mcpGrantCapabilities(raw).includes(capability);
}

/** True when every capability `requested` needs is already held by `existing`. */
export function mcpCapabilitiesSubsetOf(
  requested: readonly McpCapability[],
  existing: readonly McpCapability[]
): boolean {
  const existingSet = new Set(existing);
  return requested.every((capability) => existingSet.has(capability));
}

/**
 * True only when `a` and `b` hold EXACTLY the same capability set — order and
 * duplicates ignored, but nothing extra on either side.
 *
 * Reuse of a live `McpGrant` (consent.ts's `acceptMcpConsent`) MUST gate on
 * this, not on `mcpCapabilitiesSubsetOf`. A subset check only protects against
 * widening (reconnecting with `write` through a read-only grant), but it lets
 * NARROWING silently reuse a wider live grant: reconnecting a mutation-capable
 * grant through a consent screen that renders "View only" and writes a read-only
 * `OauthConsent.scopes` row would keep the underlying grant write-capable —
 * the UI and the audit trail both lie about what the token can do. Any
 * capability difference in either direction must mint a fresh grant generation
 * carrying exactly the capabilities just consented to.
 */
export function mcpCapabilitiesEqual(
  a: readonly McpCapability[],
  b: readonly McpCapability[]
): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  return setA.size === setB.size && [...setA].every((capability) => setB.has(capability));
}

export function mcpAccessLevelForCapabilities(
  raw: readonly string[] | null | undefined
): McpAccessLevel {
  const capabilities = mcpGrantCapabilities(raw);
  if (capabilities.includes("full_inbox_v1")) return "full";
  if (capabilities.includes("write")) return "operate";
  if (capabilities.includes("propose")) return "propose";
  return "view";
}
