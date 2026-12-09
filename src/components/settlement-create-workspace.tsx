"use client";

import Link from "next/link";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Input } from "@/components/kit/input";
import { Plus, Trash } from "@/components/kit/icons";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { DatePicker } from "@/components/kit/date-picker";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/kit/sheet";
import { StatementLines, Totals, settlementPreviewSummary, type Statement } from "@/components/settlement-preview";
import { toCents, toDollars } from "@/lib/money";
import type { Driver } from "@/lib/hooks/use-loads";

export type Adjustment = { kind: "deduction" | "advance"; label: string; amountCents: number };
interface Props {
  open: boolean; onClose: () => void; drivers: Driver[]; effectiveDriverId: string;
  setDriverId: (value: string) => void; periodStart: string; periodEnd: string;
  setPeriodStart: (value: string) => void; setPeriodEnd: (value: string) => void;
  adjustments: Adjustment[]; addAdjustment: () => void;
  updateAdjustment: (index: number, patch: Partial<Adjustment>) => void;
  removeAdjustment: (index: number) => void; loading: boolean;
  runPreview: () => Promise<void>; createStatement: () => Promise<void>;
  setDeductionsOpen: (open: boolean) => void; preview: Statement | null;
}

/** Presentation-only workspace. Draft state and financial mutations stay with the page. */
export function SettlementCreateWorkspace({ open, onClose, drivers, effectiveDriverId, setDriverId,
  periodStart, periodEnd, setPeriodStart, setPeriodEnd, adjustments, addAdjustment,
  updateAdjustment, removeAdjustment, loading, runPreview, createStatement, setDeductionsOpen, preview }: Props) {
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next && !loading) onClose(); }}>
      <SheetContent className="w-screen sm:w-[960px] sm:max-w-[calc(100vw-32px)] p-0">
        <SheetHeader>
          <SheetTitle>Create settlement</SheetTitle>
          <SheetDescription>Preview delivered-load pay, deductions and advances before saving. Closing keeps this draft on this page.</SheetDescription>
        </SheetHeader>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
      <Card className="p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">Driver</span>
            {/* Zero-driver dead end: with no drivers the picker is an empty select
                and Preview can only error — send the owner to Drivers instead. */}
            {drivers.length === 0 ? (
              <div className="flex h-9 items-center">
                <Link href="/drivers" className="text-sm text-primary hover:underline font-medium">
                  Add a driver first →
                </Link>
              </div>
            ) : (
              <Select value={effectiveDriverId} onValueChange={(v) => setDriverId(v)}>
                <SelectTrigger className="w-full" aria-label="Driver">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/* Deliberately NOT filtered by Active status: a retired (Inactive)
                      driver still needs their FINAL settlement paid out, so the payout
                      picker must list everyone with pay owing — unlike the assignment
                      pickers, which exclude Inactive from NEW work. */}
                  {drivers.map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="settlement-period-start" className="block text-xs font-medium text-muted-foreground">Period start</label>
            {/* Settlement periods are required, so the picker cannot be cleared.
                Keep the defensive undefined guard at the adapter boundary. */}
            <DatePicker
              id="settlement-period-start"
              value={periodStart}
              onChange={(v) => v && setPeriodStart(v)}
              ariaLabel="Period start"
              aria-required="true"
              allowClear={false}
              className="w-full"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="settlement-period-end" className="block text-xs font-medium text-muted-foreground">Period end</label>
            <DatePicker
              id="settlement-period-end"
              value={periodEnd}
              onChange={(v) => v && setPeriodEnd(v)}
              ariaLabel="Period end"
              aria-required="true"
              allowClear={false}
              className="w-full"
            />
          </div>
        </div>

        {/* Adjustments */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Deductions & advances</span>
            <Button variant="link" size="sm" onClick={addAdjustment} className="h-auto p-0 text-xs">
              <Plus weight="bold" className="w-3 h-3" /> Add
            </Button>
          </div>
          {adjustments.map((a, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select
                value={a.kind}
                onValueChange={(v) => updateAdjustment(i, { kind: v as Adjustment["kind"] })}
              >
                <SelectTrigger aria-label="Adjustment type" className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="deduction">Deduction</SelectItem>
                  <SelectItem value="advance">Advance</SelectItem>
                </SelectContent>
              </Select>
              <Input
                placeholder="Label (e.g. Fuel advance)"
                value={a.label}
                onChange={(e) => updateAdjustment(i, { label: e.target.value })}
                aria-label="Adjustment label"
                className="flex-1 min-w-[8rem]"
              />
              <Input
                type="number"
                placeholder="$"
                value={a.amountCents ? toDollars(a.amountCents) : ""}
                onChange={(e) => updateAdjustment(i, { amountCents: toCents(e.target.value) })}
                aria-label="Adjustment amount in dollars"
                className="w-24 shrink-0"
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove"
                onClick={() => removeAdjustment(i)}
                className="text-danger hover:bg-danger-bg hover:text-danger"
              >
                <Trash weight="light" />
              </Button>
            </div>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <Button
            variant="secondary"
            size="default"
            onClick={runPreview}
            disabled={loading}
            className="w-full sm:w-auto px-4"
          >
            {loading ? "Calculating…" : "Preview statement"}
          </Button>
          {/* Manage the picked driver's recurring charges + amortized plans —
              the config that feeds every future statement's deductions. */}
          <Button
            variant="outline"
            size="default"
            onClick={() => setDeductionsOpen(true)}
            className="w-full sm:w-auto px-4"
          >
            Driver deductions
          </Button>
        </div>
      </Card>

      {/* Preview */}
      {preview && (
        <Card className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Section landmark (color-depth sprint): faint primary-tinted band,
                same convention as load-drawer's Section heading — a subtle
                "you are here" marker, not a banner. Token-based (bg-primary/5),
                so dark mode is handled by the token, not a hardcoded hex. */}
            <h3 className="min-w-0 truncate rounded-md bg-primary/5 px-2 py-1 font-semibold">
              {preview.driver?.name} — {preview.periodStart.slice(0, 10)} to {preview.periodEnd.slice(0, 10)}
            </h3>
            <Button
              size="default"
              onClick={createStatement}
              disabled={loading}
              className="w-full sm:w-auto px-4"
            >
              Save statement
            </Button>
          </div>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {settlementPreviewSummary(preview)}
          </p>
          <StatementLines lines={preview.lines} />
          <Totals s={preview} />
        </Card>
      )}

        </div>
      </SheetContent>
    </Sheet>
  );
}
