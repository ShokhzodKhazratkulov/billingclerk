"use client";

/**
 * Saved templates + starter presets card (P5 — extracted from reports/page.tsx
 * to keep the pinned page under its LOC ratchet with a REAL split, not a pin
 * bump). Presentation-only: all state and the apply/save/delete behavior stay
 * in the page, which owns the builder state the applies mutate.
 *
 * Starters (#29) are the code-defined REPORT_PRESETS — one-click configs so a
 * fresh org never faces a blank query builder. They render before the org's
 * saved templates, visually distinguished by the "Starters" label.
 */
import React from "react";
import { X } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/kit/tooltip";
import { REPORT_PRESETS, type ReportPreset } from "@/lib/report-presets";
import type { ReportTemplateConfig } from "@/lib/report-template-apply";

/** A saved report config returned by /api/report-templates. `config` mirrors
 *  the builder state (field keys + filters + optional groupBy). */
export interface SavedTemplate {
  id: string;
  name: string;
  config: ReportTemplateConfig;
  updatedAt: string;
}

export function ReportTemplatesCard({
  templates,
  deletingId,
  templateName,
  savingTemplate,
  applyDisabled = false,
  onTemplateName,
  onSave,
  onApply,
  onDelete,
  onApplyPreset,
}: {
  templates: SavedTemplate[];
  deletingId: string | null;
  templateName: string;
  savingTemplate: boolean;
  /** Applying auto-RUNS (#28) — disabled while a run is in flight (one run in
   *  flight, gatekeep F1) and until the driver list is loaded (a saved
   *  driverId resolved against an empty list would run unfiltered, F2). */
  applyDisabled?: boolean;
  onTemplateName: (v: string) => void;
  onSave: () => void;
  onApply: (t: SavedTemplate) => void;
  onDelete: (t: SavedTemplate) => void;
  onApplyPreset: (p: ReportPreset) => void;
}) {
  return (
    <Card className="p-4 gap-3">
      {/* Starters (#29): one-click seeded reports. Clicking applies AND runs
          (#28) — same path as loading a saved template. */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs font-medium text-muted-foreground">Starters:</span>
        {REPORT_PRESETS.map((p) => (
          <Tooltip key={p.key}>
            <TooltipTrigger asChild>
              <Button
                onClick={() => onApplyPreset(p)}
                disabled={applyDisabled}
                variant="outline"
                className="h-auto rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-primary disabled:bg-muted/50 disabled:opacity-100"
              >
                {p.name}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{p.description}</TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-medium text-muted-foreground">Saved templates:</span>
          {templates.length === 0 && <span className="text-xs text-muted-foreground">none yet</span>}
          {templates.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-0.5 rounded-md bg-surface-sunken p-0.5 text-xs">
              <Tooltip>
                <TooltipTrigger asChild><Button onClick={() => onApply(t)} disabled={applyDisabled || deletingId === t.id} variant="ghost" className="h-auto rounded-none px-2.5 py-1 font-medium hover:bg-transparent hover:text-primary disabled:bg-muted/50 disabled:text-muted-foreground disabled:opacity-100 disabled:cursor-not-allowed">{t.name}</Button></TooltipTrigger>
                <TooltipContent>Load and run this template</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild><Button onClick={() => onDelete(t)} disabled={deletingId === t.id} variant="ghost" aria-label={`Delete ${t.name}`} className="h-auto rounded-sm px-1.5 py-1 text-muted-foreground hover:bg-danger-bg hover:text-destructive disabled:bg-muted/50 disabled:text-muted-foreground disabled:opacity-100 disabled:cursor-not-allowed"><X className="w-3.5 h-3.5" weight="bold" aria-hidden /></Button></TooltipTrigger>
                <TooltipContent>Delete template</TooltipContent>
              </Tooltip>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Input
            value={templateName}
            onChange={(e) => onTemplateName(e.target.value)}
            placeholder="Template name…"
            aria-label="Template name"
            className="h-8 w-full sm:w-44 text-sm"
          />
          <Button onClick={onSave} isLoading={savingTemplate} variant="outline" className="h-8 text-sm shrink-0">Save current</Button>
        </div>
      </div>
    </Card>
  );
}
