"use client";

import * as React from "react";
import { Warning, X } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { useLoadDelay } from "@/lib/hooks/use-load-delay";
import { LOAD_DELAY_REASON_MAX } from "@/lib/load-delay-shared";
import type { Load } from "@/lib/hooks/use-loads";

export function LoadDelayControl({ load, canEdit }: { load: Load; canEdit: boolean }) {
  const [reason, setReason] = React.useState("");
  const update = useLoadDelay();
  const setDelay = () => {
    const trimmed = reason.trim();
    if (!trimmed) return;
    update.mutate({ loadId: load.id, reason: trimmed }, {
      onSuccess: () => { setReason(""); toast.success("Delay reported."); },
      onError: (error) => toast.error(error.message),
    });
  };
  const clearDelay = () => update.mutate({ loadId: load.id, reason: null }, {
    onSuccess: () => toast.success("Delay cleared."),
    onError: (error) => toast.error(error.message),
  });
  if (!load.delayReason && !["Pending", "InTransit"].includes(load.status)) return null;

  return (
    <div className="space-y-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">Delay</h3>
      {load.delayReason ? (
        <div className="flex items-start gap-3 rounded-md border border-warning/50 bg-warning-bg/40 p-3">
          <Warning className="mt-0.5 size-4 shrink-0 text-warning" weight="fill" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-warning">Delayed</p>
            <p className="mt-0.5 break-words text-sm text-foreground">{load.delayReason}</p>
          </div>
          {canEdit && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear delay" onClick={clearDelay} disabled={update.isPending}>
              <X />
            </Button>
          )}
        </div>
      ) : canEdit ? (
        <div className="flex gap-2">
          <Input value={reason} maxLength={LOAD_DELAY_REASON_MAX} onChange={(event) => setReason(event.target.value)}
            placeholder="Delay reason (required)" aria-label="Delay reason" />
          <Button type="button" variant="outline" onClick={setDelay} disabled={!reason.trim() || update.isPending}>
            Mark delayed
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No delay reported.</p>
      )}
    </div>
  );
}
