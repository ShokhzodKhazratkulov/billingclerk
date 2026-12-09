"use client";

import { toast } from "@/components/kit/toast";
import { Robot } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { Switch } from "@/components/kit/switch";
import type { AutomationKey } from "@/lib/automation-prefs-shared";
import {
  useAutomationPrefs,
  useUpdateAutomationPref,
} from "@/lib/hooks/use-automation-prefs";

export const AUTOMATION_ROWS: ReadonlyArray<{
  key: AutomationKey;
  title: string;
  description: string;
}> = [
  {
    key: "reconAgent",
    title: "Payment matching",
    description: "Reviews incoming payment evidence and suggests the matching Billing record.",
  },
  {
    key: "verifyAgent",
    title: "Load & billing checks",
    description: "Checks source documents against load, invoice, and payment records.",
  },
];

export function canManageAutomations(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function AutomationsSection({ role }: { role: string | undefined }) {
  const { data: prefs, isLoading, isError, refetch } = useAutomationPrefs();
  const update = useUpdateAutomationPref();
  const writable = canManageAutomations(role);

  const handleToggle = (key: AutomationKey, enabled: boolean) => {
    if (!writable) return;
    update.mutate(
      { key, enabled },
      {
        onSuccess: () => toast.success(enabled ? "Automation resumed." : "Automation paused."),
        onError: (error) => {
          toast.error(error instanceof Error ? error.message : "Failed to save.");
        },
      }
    );
  };

  if (isError) {
    return (
      <Card className="gap-4 p-6 sm:p-8">
        <h3 className="text-sm font-bold text-foreground">Automations</h3>
        <p className="text-xs text-muted-foreground">Automation controls are unavailable.</p>
        <Button variant="outline" size="sm" className="w-fit" onClick={() => refetch()}>
          Retry
        </Button>
      </Card>
    );
  }

  if (isLoading || !prefs) {
    return (
      <Card className="gap-4 p-6 sm:p-8 animate-pulse" role="status" aria-label="Loading automations">
        <div className="h-5 w-40 rounded bg-muted" />
        <div className="h-32 rounded bg-muted/60" />
      </Card>
    );
  }

  return (
    <Card className="gap-6 p-6 sm:p-8">
      <div className="flex items-start gap-2.5">
        <Robot className="w-5 h-5 text-muted-foreground shrink-0" weight="duotone" />
        <div>
          <h3 className="text-sm font-bold text-foreground">Automations</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Pause or resume automated billing checks for this organization.
          </p>
        </div>
      </div>

      <div className="divide-y divide-border">
        {AUTOMATION_ROWS.map((row) => (
          <div key={row.key} className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{row.title}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{row.description}</p>
            </div>
            <Switch
              checked={prefs[row.key]}
              disabled={!writable || update.isPending}
              onCheckedChange={(enabled) => handleToggle(row.key, enabled)}
              aria-label={row.title}
            />
          </div>
        ))}
      </div>

      {!writable && (
        <p className="text-xs text-muted-foreground border-t pt-4">
          Only an owner or administrator can change automation controls.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Pausing stops new automated work; queued jobs still finish.
      </p>
    </Card>
  );
}
