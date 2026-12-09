/**
 * Display contract shared by the two MCP connector surfaces: the consent card
 * (PREVENTION) and the settings connections list (DETECTION).
 *
 * WHY this module exists: the consent card used to render clientName, clientId,
 * scopes and org — and nothing else — while anonymous dynamic client
 * registration was live and any HTTPS redirect passed validation. Production
 * already holds three separately registered OAuth clients ALL named "Claude"
 * (ordinary owner reconnects, each minting a fresh registration), which proves
 * the name identifies nothing. An attacker registering a client also named
 * "Claude" pointed at https://evil.example/cb produced a consent screen the
 * owner could not tell from the real one. A human decision is the only control
 * on that screen, and the screen withheld the one fact that decides it. Both
 * surfaces now parse the destination through the single helper below, so
 * prevention and detection can never disagree about what they are showing.
 *
 * ZERO server imports by law. Both consumers are "use client" components, so a
 * transitive `db` / `with-org` / `pg` / `qbo` import reached from here would
 * break `npm run build` with an unresolvable `dns`/`fs` while tsc and vitest
 * both stayed green (DEFECT_LOG C-8). Keep this file dependency-free.
 * `./capabilities` carries the same ZERO-server-import law (see its own doc
 * comment), so importing it here does not risk that boundary.
 */

import {
  mcpAccessLevelForCapabilities,
  type McpCapability,
} from "./capabilities";

/** Serialized shape returned by GET /api/mcp/grants. */
export interface McpGrantSummary {
  id: string;
  clientId: string;
  clientName: string | null;
  orgId: string;
  orgName: string;
  /** Live per-organization membership identity; null after removal/suspension. */
  membershipId: string | null;
  /** Live role key on that membership; null after removal/suspension. */
  role: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  /**
   * F6 / C-18 parity: the consent screen (consent-form.tsx) is the one place
   * that showed whether a connector can write TMS data; the revoke
   * surface — where an owner decides whether to trust a LIVE connector — must
   * show the same fact. Always the grant's full effective set (see
   * `mcpGrantCapabilities`'s default), never omitted.
   */
  capabilities: McpCapability[];
  /**
   * EVERY distinct destination this grant's authorization codes were actually
   * sent to, as recorded at consent time, newest first. Empty when no recorded
   * destination survives — rendered as an explicit unknown, never as silence.
   *
   * A LIST, not the newest one. Re-consent that the live grant already covers
   * REUSES it rather than creating a new one (see acceptMcpConsent) — and a
   * client may register up to ten redirect URIs, so one grant can hold codes
   * delivered to several different origins — and that reuse does not delete
   * the prior access tokens, which stay refreshable. (A re-consent asking for
   * a WIDER capability than the live grant holds is the one exception: it
   * revokes the old grant and mints a new one — plan §14 rule 13 — so it never
   * shows up twice under this filter, which only lists `revokedAt: null`
   * rows.) Showing only the newest binding would hide exactly the destination
   * an owner is inspecting this screen to find. C-18's standing prevention is
   * parity: whatever fact prevention needs, after-the-fact audit needs too.
   */
  redirectUris: string[];
}

export type McpRedirectDisplay =
  | { kind: "origin"; origin: string }
  | { kind: "unknown"; reason: "missing" | "unparseable" };

/**
 * Reduce a redirect URI to the origin a human should judge.
 *
 * Origin only, never the full URL: the origin is the entire security-relevant
 * fact, and a long path or query would push it out of a narrow column or off
 * the end of a line — an attacker choosing their own callback path controls
 * exactly that. Callers must render the result as TEXT, never as a link: this
 * string is attacker-controlled and must not become a one-click trip to the
 * attacker's callback.
 *
 * Absent or unusable input returns an explicit `unknown` so the caller can
 * render a warning. It must never fall back to another field: falling back to
 * the client name is what let three indistinguishable "Claude" clients through.
 *
 * Two parser behaviors this relies on, both measured:
 *   - URL parsing applies IDNA, so a Cyrillic homograph of apple.com surfaces
 *     as `https://xn--pple-43d.com` instead of impersonating the real host.
 *   - `new URL("javascript:alert(1)").origin` is the literal string "null", so
 *     the scheme is checked BEFORE the origin is trusted. Without that check a
 *     non-web scheme would render as a destination helpfully named "null".
 */
export function mcpRedirectOrigin(
  value: string | null | undefined
): McpRedirectDisplay {
  if (typeof value !== "string" || value.trim() === "") {
    return { kind: "unknown", reason: "missing" };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { kind: "unknown", reason: "unparseable" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { kind: "unknown", reason: "unparseable" };
  }
  return { kind: "origin", origin: parsed.origin };
}

/**
 * F6 / C-18 parity: the same plain-text summary the consent screen's
 * requested-access bullet already renders, computed once so the revoke
 * surface can never phrase it differently. The label is derived from the
 * grant's effective set, including compatibility normalization for legacy
 * broad grants.
 */
export function mcpCapabilityLabel(
  capabilities: readonly McpCapability[]
): "View only" | "View + proposals" | "Limited actions" | "Full TMS actions" {
  switch (mcpAccessLevelForCapabilities(capabilities)) {
    case "view":
      return "View only";
    case "propose":
      return "View + proposals";
    case "operate":
      return "Limited actions";
    case "full":
      return "Full TMS actions";
  }
}
