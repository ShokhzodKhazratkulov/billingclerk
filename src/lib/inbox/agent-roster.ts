/**
 * THE SPECIALIST ROSTER AND THE LIVENESS FLOOR — the two survivors of the
 * deleted `src/lib/needs-attention/health.ts`, moved here unchanged at R11.
 *
 * `health.ts` itself died with the legacy queue: everything else in it read
 * `NeedsAttentionItem` (now `NeedsAttentionItemArchive`, write-revoked) to draw
 * a health strip that no longer exists. These two constants did not — they are
 * about `AgentRun`, which owner ruling D9 deliberately does NOT rename, because
 * health is MEASURED from those rows and a rename restarts the liveness clock
 * at zero. That is the 2026-08-11 failure mode the whole program exists to
 * prevent, so the constants had to survive the deletion, not be re-typed after
 * it (`pipeline-alarms.ts` is the live consumer of both).
 *
 * ZERO SERVER IMPORTS beyond the three identity constants it re-uses — which is
 * the point of the roster: `AgentRun.agent` is an untrusted `String` column, so
 * a hand-typed literal here could drift from the value the agents themselves
 * write and `tsc` would fail on neither side.
 */
import { AR_AGENT } from "@/lib/ar-agent/dunning-payload";
import { RECON_AGENT } from "@/lib/recon-agent/constants";
import { VERIFY_AGENT } from "@/lib/verify-agent/constants";

/**
 * Every agent this application can produce inbox cards for today. This list is
 * the roster FLOOR: the `never_ran` alarm pre-seeds from it, so a specialist
 * that has NEVER written an `AgentRun` row is still visible as broken rather
 * than being invisible for having produced nothing.
 */
export const INBOX_KNOWN_AGENTS: readonly string[] = [VERIFY_AGENT, AR_AGENT, RECON_AGENT];

/** AR still has its own external trigger. Recon and verify moved onto the
 * in-repo `GraphSchedule` tick, so only AR may use the legacy 48-hour
 * no-schedule backstop in `pipeline-alarms.ts`. */
export const INBOX_EXTERNALLY_TRIGGERED_AGENTS: readonly string[] = [AR_AGENT];

/** Legacy alarm identities retired when schedule-receipt health took over. */
export const INBOX_SCHEDULED_LEGACY_AGENTS: readonly string[] = [VERIFY_AGENT, RECON_AGENT];

/**
 * No meaningful success within this window → the stream is `Delayed`.
 *
 * 48h is a FLOOR, not a ratified SLA: no schedule is declared anywhere in the
 * tree for recon/verify/ar (they are externally triggered), so this is the
 * longest gap that can be called "obviously wrong" without inventing a
 * commitment nobody made. `pipeline-alarms.ts` reuses it for
 * `TRIGGER_MISSING_AFTER_MS` rather than inventing a second "why 48h" number
 * for the same absence of a ratified schedule.
 */
export const INBOX_AGENT_DELAYED_AFTER_MS = 48 * 60 * 60 * 1000;
