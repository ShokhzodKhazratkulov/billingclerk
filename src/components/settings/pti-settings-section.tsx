"use client";

import { useId } from "react";
import { Card } from "@/components/kit/card";
import { Switch } from "@/components/kit/switch";
import { usePtiSettings, useUpdatePtiSettings } from "@/lib/hooks/use-pti-settings";
import { PtiPolicySettings } from "./pti-policy-settings";
import { PtiLocationReviews } from "./pti-location-reviews";

export function PtiSettingsSection() {
  const descriptionId = useId();
  const query = usePtiSettings();
  const update = useUpdatePtiSettings();
  const settings = query.data;
  const disabled = query.isLoading || query.isError || update.isPending || !settings;

  return (
    <Card className="gap-5 p-6 sm:p-8">
      <div>
        <h3 className="text-sm font-bold text-foreground">Rig inspections</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">Set when reports are due and the evidence each inspection preserves.</p>
      </div>

      {query.isError && (
        <p role="alert" className="text-sm text-danger">
          Inspection settings could not be loaded. {query.error.message}
        </p>
      )}
      {(settings?.invalidKeys.length ?? 0) > 0 && (
        <p role="alert" className="text-sm text-warning">
          The saved photo policy is invalid. Defect photos remain required. Choose a setting to save a valid policy.
        </p>
      )}

      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">Require a photo for every defect</p>
          <p id={descriptionId} className="mt-0.5 max-w-2xl text-xs leading-5 text-muted-foreground">
            Drivers must attach at least one photo to each defect before submitting an inspection. Applies to every severity.
          </p>
        </div>
        <Switch
          aria-label="Require a photo for every defect"
          aria-describedby={descriptionId}
          checked={settings?.requireDefectPhoto ?? true}
          disabled={disabled}
          onCheckedChange={(requireDefectPhoto) => update.mutate({ requireDefectPhoto })}
        />
      </div>
      {settings ? <PtiPolicySettings key={settings.policy.version} policy={settings.policy} /> : null}
      <PtiLocationReviews />

      {update.isError && (
        <p role="alert" className="text-sm text-danger">The photo policy was not saved. {update.error.message}</p>
      )}
      {update.isSuccess && <p role="status" className="text-xs text-muted-foreground">Inspection settings saved.</p>}
    </Card>
  );
}
