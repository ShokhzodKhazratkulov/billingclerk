"use client";

/**
 * Presentational rows for the LoadDetail screen — extracted so load-detail.tsx
 * stays under the repo LOC ceiling and each row stays independently readable.
 * Props in, callbacks out; no fetching and no business decisions here.
 * ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { MapPin, CheckCircle, Circle } from "@phosphor-icons/react";
import { formatDateUTC } from "@/lib/date-utils";
import { Button } from "@/components/tma/tma-button";
import { useTmaPlatform } from "@/lib/tma/platform/provider";

function mapsUrl(query: string): string {
  return `https://maps.google.com/?q=${encodeURIComponent(query)}`;
}

/** One stop (origin or destination) with a tap-to-open maps deep link. The
 *  button is disabled — not hidden — when there is no address, so the row's
 *  layout stays stable and the reason is stated in text. */
export function StopRow({
  label,
  place,
  address,
  date,
}: {
  label: string;
  place: string;
  address: string | null;
  date: string | null;
}) {
  const platform = useTmaPlatform();
  const target = address ?? place;
  const hasTarget = Boolean(target);
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-[var(--tma-hint,#707579)]">{label}</p>
        <p className="truncate text-sm font-medium text-[var(--tma-text,#0a0a0a)]">{place}</p>
        {date && <p className="text-xs text-[var(--tma-hint,#707579)]">{formatDateUTC(date)}</p>}
        {!hasTarget && (
          <p className="mt-0.5 text-xs text-[var(--tma-hint,#707579)]">Location not available for map</p>
        )}
      </div>
      <button
        type="button"
        aria-label={`Open ${label.toLowerCase()} address in maps`}
        disabled={!hasTarget}
        onClick={() => {
          if (!hasTarget) return;
          platform.haptics.impact("light");
          platform.files.openExternal(mapsUrl(target));
        }}
        className={`flex size-11 shrink-0 items-center justify-center rounded-md ${
          hasTarget ? "text-[var(--tma-link,#2563eb)]" : "text-[var(--tma-hint,#707579)]"
        }`}
        aria-disabled={!hasTarget}
      >
        <MapPin className="size-5" weight="bold" />
      </button>
    </div>
  );
}

/** Per-phase inspection status. `hideOwnButton` exists because the shell's
 *  primary action owns the same transition in some states — one primary action
 *  per screen means this row must be able to stand down. */
export function InspectionRow({
  label,
  signedAt,
  photoCount,
  onStart,
  pending,
  startable,
  hideOwnButton = false,
}: {
  label: string;
  signedAt: string | null;
  photoCount: number;
  onStart: () => void;
  pending: boolean;
  startable: boolean;
  hideOwnButton?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 tma-panel tma-surface">
      <div className="flex min-w-0 items-center gap-2">
        {signedAt ? (
          <CheckCircle className="size-5 shrink-0 text-[var(--tma-chip-success-text,#085334)]" weight="fill" />
        ) : (
          <Circle className="size-5 shrink-0 text-[var(--tma-hint,#707579)]" weight="bold" />
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium text-[var(--tma-text,#0a0a0a)]">{label}</p>
          <p className="tma-tabular truncate text-xs tabular-nums text-[var(--tma-hint,#707579)]">
            {signedAt
              ? `Signed ${formatDateUTC(signedAt)} · ${photoCount} photo${photoCount === 1 ? "" : "s"}`
              : `Not started · ${photoCount} photo${photoCount === 1 ? "" : "s"}`}
          </p>
        </div>
      </div>
      {startable && !hideOwnButton && (
        <Button
          type="button"
          variant="outline"
          className="h-11 shrink-0"
          isLoading={pending}
          onClick={onStart}
        >
          {signedAt ? "Continue" : "Start"}
        </Button>
      )}
    </div>
  );
}
