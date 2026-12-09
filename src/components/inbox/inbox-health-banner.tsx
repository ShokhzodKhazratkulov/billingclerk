"use client";

/**
 * THE PIPELINE HEALTH BANNER — the read-path dead-man, rendered ABOVE the list.
 *
 * Presentational only: it takes NO props but the verdict, which is computed on
 * the SERVER (`src/lib/inbox/pipeline-health.ts`) by the page and passed down.
 * That is the load-bearing part — the banner is server-rendered into the first
 * paint rather than arriving with a client fetch, because a health strip that
 * waits for a fetch is silent for exactly as long as the page is broken.
 *
 * `"use client"` only because `@/components/kit/icons` is a client package
 * (C-8's mirror image: the boundary is declared, not discovered at build time).
 *
 * IT BLOCKS. `role="alert"` and it sits above the list, because when intake is
 * dead the counts and dollars below it are lies (docs/INBOX_CONTRACT.md §8). The
 * `unknown` case — no observation window has EVER closed for this tenant — is
 * treated exactly like `stale`, on purpose: "we have never measured whether
 * intake works" and "intake stopped a day ago" are equally uninterpretable, and
 * `unknown` is the state the whole tree is in until the signal writer ships in a
 * sibling PR. Rendering nothing until a writer exists would reproduce the
 * 2026-08-11 outage's defining property: nothing said anything was wrong.
 *
 * R8 / HOLD REVIEW FINDING #8: `PipelineHealth.closureVerifier` (mode +
 * last-run instant) is the D3 flip-evidence surface — "is the verifier armed,
 * and when did it last actually run" is exactly the fact an owner needs before
 * flipping `inbox.closure_verifier_mode` to `enforce`. It is rendered as a
 * SMALL, PASSIVE line — never `role="alert"`, never blocking — because an
 * un-armed (`"report"`) verifier is the deliberate, safe DEFAULT, not an
 * outage; this banner's alert styling is reserved for "counts below may be
 * lying", which a report-mode verifier does not cause. It renders regardless
 * of whether the main banner is blocking, so it is legible on a perfectly
 * healthy day too — the day someone is deciding whether to flip the switch.
 */
import { CaretDown, Warning } from "@/components/kit/icons";
import { isPipelineHealthBlocking, type PipelineHealth } from "@/lib/inbox/list-types";

function closureVerifierLastRan(lastRunAt: string | null): string {
  return lastRunAt === null
    ? "never"
    : new Date(lastRunAt).toLocaleString("en-US", {
        timeZone: "America/New_York",
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
}

function automaticClosingMode(mode: PipelineHealth["closureVerifier"]["mode"]): string {
  return mode === "enforce" ? "active" : "review-only";
}

function ClosureVerifierLine({ closureVerifier }: { closureVerifier: PipelineHealth["closureVerifier"] }) {
  return (
    <span className="text-xs text-muted-foreground">
      Automatic closing: <span className="font-medium">{automaticClosingMode(closureVerifier.mode)}</span> · last checked{" "}
      {closureVerifierLastRan(closureVerifier.lastRunAt)}
    </span>
  );
}

export function InboxHealthBanner({ health }: { health: PipelineHealth }) {
  if (!isPipelineHealthBlocking(health)) {
    // Not blocking: still surface the passive closure-verifier line so the D3
    // flip decision has evidence on an ordinary, healthy day too.
    return (
      <div className="px-1">
        <ClosureVerifierLine closureVerifier={health.closureVerifier} />
      </div>
    );
  }

  const checkStatus = health.lastClosedAt === null
    ? "Decision checks unconfirmed · no completed check."
    : `Decision checks stale · last completed ${closureVerifierLastRan(health.lastClosedAt)}.`;

  return (
    <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2">
      <div className="flex items-start gap-2" role="alert">
        <Warning weight="fill" className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <p className="text-[13px] leading-5 text-warning">
          <span className="font-medium">{checkStatus}</span>{" "}
          Counts and dollars may be stale.
        </p>
      </div>
      <details className="group ml-6 mt-0.5">
        <summary className="flex min-h-6 cursor-pointer list-none items-center justify-between gap-3 rounded text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <ClosureVerifierLine closureVerifier={health.closureVerifier} />
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-warning">
            Details <CaretDown aria-hidden className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
          </span>
        </summary>
        <p className="mt-2 text-xs leading-5 text-warning">
          {health.status === "unknown"
            ? "No completed system check has confirmed that intake is running for this organization. " +
              "Treat an empty or small queue as unverified rather than as good news."
            : `The newest completed system check is ${health.lagHours}h old, past the ` +
              `${health.maxLagHours}h limit. Intake may have stopped.`}
        </p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          Intake health assessed {closureVerifierLastRan(health.asOf)}. Automatic closing is a separate check; its mode and last run are shown above.
        </p>
      </details>
    </div>
  );
}
