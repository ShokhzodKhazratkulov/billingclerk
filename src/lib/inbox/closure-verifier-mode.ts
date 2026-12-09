/**
 * THE CLOSURE VERIFIER'S MODE + STREAM-KEY VOCABULARY — split out of
 * `./closure-verifier.ts` (HOLD review finding #8) so a caller that only wants
 * "what mode is it in, and when did it last run" does not have to import the
 * full verifier module.
 *
 * WHY THIS MATTERS. `./closure-verifier.ts` pulls in `./closure-observers.ts`,
 * `./command-rows.ts`, `./signals.ts`, `@/lib/audit-critical`, and —
 * load-bearing — `./tick-hooks.ts`'s `registerInboxTickHook` AS A MODULE-LOAD
 * SIDE EFFECT. `./pipeline-health.ts` is read on EVERY `/decisions` page render
 * (`src/app/decisions/page.tsx`), so importing the full verifier from there would
 * drag that whole graph into the page's render path for the sake of two
 * constants and one small `AppConfig` read — and would re-trigger the tick-hook
 * registration on every request (harmless, since `registerInboxTickHook` is
 * idempotent by name, but needless coupling all the same). This module is the
 * ZERO-WEIGHT seam: `./closure-verifier.ts` imports FROM here, never the
 * reverse.
 */
import "server-only";

import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";

export const INBOX_CLOSURE_VERIFY_MODE_KEY = "inbox.closure_verifier_mode";
export const INBOX_CLOSURE_VERIFIER_MODES = ["report", "enforce"] as const;
export type InboxClosureVerifierMode = (typeof INBOX_CLOSURE_VERIFIER_MODES)[number];

/** The R5 tick hook's own frequent, small-batch slice writes this stream. */
export const INBOX_CLOSURE_VERIFY_STREAM_KEY = "closure_verify";
/** The nightly full-coverage sweep (`GET /api/cron/inbox-signals`) writes a
 *  SEPARATE stream key (HOLD review finding #5) — the tick's 50-row slice and
 *  the nightly 200-row pass would otherwise upsert the SAME hour bucket and
 *  whichever ran last would silently overwrite the other's counts, making
 *  "did full coverage run today" unreadable from the bucket alone. */
export const INBOX_CLOSURE_VERIFY_NIGHTLY_STREAM_KEY = "closure_verify_nightly";

/** Fail CLOSED to `"report"` on any read failure, a missing row, or an
 *  unrecognised value — never `"enforce"` by accident. Trimmed/lower-cased
 *  (HOLD review finding #7) so a stray space or a hand-typed `"Enforce"` in
 *  the AppConfig UI does not silently fail closed when the intent was plainly
 *  to flip it. */
export async function readClosureVerifierMode(): Promise<InboxClosureVerifierMode> {
  try {
    const row = await prisma.appConfig.findUnique({
      where: { key: INBOX_CLOSURE_VERIFY_MODE_KEY },
      select: { value: true },
    });
    return row?.value?.trim().toLowerCase() === "enforce" ? "enforce" : "report";
  } catch (e) {
    captureError(e, { scope: "inbox.closure_verify.mode_read" });
    return "report";
  }
}
