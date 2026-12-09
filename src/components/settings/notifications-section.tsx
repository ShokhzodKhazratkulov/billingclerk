"use client";

import { toast } from "@/components/kit/toast";
import { Card } from "@/components/kit/card";
import { Switch } from "@/components/kit/switch";
import {
  useDeliveryPrefs,
  useUpdateDeliveryPref,
  type DeliveryPrefKey,
} from "@/lib/hooks/use-delivery-prefs";

/** `defaultOn` mirrors the SERVER default for each key (delivery-prefs.ts /
 *  telegram/settings.ts). All three are absent-row-ON today, but keep the field
 *  PER KEY rather than collapsing it to a blanket `?? true`: the UI must fall
 *  back to the same default the server uses, or a default-OFF switch would flash
 *  ON before hydration and misrepresent an org that never opted in. */
const ROWS: { key: DeliveryPrefKey; title: string; description: string; defaultOn: boolean }[] = [
  {
    key: "digest",
    title: "Daily digest (Telegram)",
    description: "A morning push of what needs your attention today.",
    defaultOn: true,
  },
  {
    key: "invoiceEmail",
    title: "Invoice auto-email",
    description:
      "Sends a freshly generated invoice PDF to the broker (only to human-confirmed emails).",
    defaultOn: true,
  },
  {
    key: "statementEmail",
    title: "Statement auto-email",
    description: "Sends the finalized settlement statement PDF to the driver.",
    defaultOn: true,
  },
  // No "Automatic past-due reminders" row: that switch and the cron send loop it
  // flipped were deleted 2026-08-04 (§23 Decision 3, lever 2, signed). Broker
  // chasing happens only through the AR agent's reviewed drafts.
];

/**
 * Notifications / delivery preferences (Phase 1a-5) — web-settings parity for
 * the three toggles the Telegram bot's /settings command already exposes.
 * Same underlying AppConfig keys as the bot; this page and the bot each
 * re-read on render, so no sync work is needed between the two surfaces.
 * owner/admin only (the tab gates it); the PATCH re-checks server-side.
 * Matches CompanySection's card/layout/typography exactly.
 */
export const NotificationsSection = () => {
  const { data: prefs, isLoading } = useDeliveryPrefs();
  const update = useUpdateDeliveryPref();

  const handleToggle = (key: DeliveryPrefKey, enabled: boolean) => {
    update.mutate(
      { key, enabled },
      {
        onSuccess: () => {
          toast.success(enabled ? "Turned on." : "Turned off.");
        },
        onError: (e) => {
          toast.error(e instanceof Error ? e.message : "Failed to save.");
        },
      }
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Notifications</h2>
        <p className="text-xs text-muted-foreground mt-1">
          Control which automatic messages this org sends.
        </p>
      </div>

      <Card className="gap-6 p-6 sm:p-8">
        <div className="divide-y divide-border">
          {ROWS.map((row) => {
            // Fall back to THIS key's server default (not a blanket ON) — see
            // the ROWS docstring: a default-OFF key must not flash ON while the
            // fetch is in flight.
            const checked = prefs?.[row.key] ?? row.defaultOn;
            return (
              <div key={row.key} className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{row.title}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{row.description}</p>
                </div>
                <Switch
                  checked={checked}
                  disabled={isLoading || update.isPending}
                  onCheckedChange={(v) => handleToggle(row.key, v)}
                  aria-label={row.title}
                />
              </div>
            );
          })}
        </div>
      </Card>

    </div>
  );
};
