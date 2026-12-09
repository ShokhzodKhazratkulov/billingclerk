"use client";

/**
 * FND-2 in-app half: the per-category alert lead-days editor. One number
 * input per catalog category, grouped by subject, seeded from
 * catalog.ts's own defaultLeadDays. Sits beside NotificationsSection on the
 * Settings -> Notifications tab (admin/owner gated by the tab itself,
 * settings/page.tsx).
 *
 * Hydrate-once local form, same sanctioned shape as ARAgentSection (a form
 * DRAFT, never a rendered LIST from useState — the C-4 "no useState(serverList)"
 * rule is about a stale list standing in for the query cache, not a form's
 * own edit buffer). Only the CHANGED keys are sent on save — never the whole
 * resolved map — so an untouched category's stored state stays "unset" and a
 * future catalog default change still reaches it (settings-contract.ts's own
 * parseRawOverrides doc comment carries the same argument server-side).
 *
 * C3/L4-F2: `isError` is checked BEFORE the loading skeleton — with the old
 * ordering, `settings` stays undefined on a GET failure, `form` never
 * hydrates, and the component returned the skeleton FOREVER (the error
 * banner further down was unreachable dead code). A PATCH refusal now also
 * renders inline under Save (`update.error?.message`), and an out-of-range
 * typed value shows an inline "0–365 days" message with aria-invalid instead
 * of silently reverting the field.
 *
 * E3/L2-F4: an admin can RESET a category back to the catalog default — the
 * PATCH schema treats `null` as "delete this override"; the "Reset" link
 * shows only when the resolved value currently DIFFERS from the catalog
 * default for that row (an active override, in effect if not necessarily in
 * storage — see the inline comment at hasOverride).
 *
 * A3 (tree-2 panel L4, deferred follow-up): each subject lists its
 * `docClass === "Document"` specs first, then folds Agreement + Filing specs
 * under a "Rarely dated" disclosure — the partition/auto-open DECISION lives
 * in settings-grid.ts (a pure, client-safe module, METHOD §6) so it is
 * unit-tested outside this untestable .tsx screen. The fold is DISPLAY-ONLY
 * (C-2, benign direction): every category stays in `rawInputs`/`unsetKeys`/
 * `dirtyKeys`/`anyInvalid`/`handleSave` exactly as before, and a folded row
 * that is invalid or carries an active override forces its disclosure OPEN
 * by default (foldNeedsAttention) — the user can still collapse it
 * afterward, tracked per-subject in `foldOpen` (this component's own UI
 * state, not `useState(serverList)`).
 */
import { useEffect, useRef, useState } from "react";
import { Bell, WarningCircle } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { Input } from "@/components/kit/input";
import { QueryError } from "@/components/kit/query-state";
import { COMPLIANCE_SUBJECT_TYPES, categoriesForSubject, type ComplianceCategorySpec } from "@/lib/compliance/catalog";
import { complianceSettingKey } from "@/lib/compliance/settings-contract";
import { foldNeedsAttention, partitionSettingsGrid, type FoldAttentionRow } from "@/lib/compliance/settings-grid";
import { useComplianceSettings, useUpdateComplianceSettings } from "@/lib/hooks/use-compliance-settings";

const SUBJECT_LABEL: Record<(typeof COMPLIANCE_SUBJECT_TYPES)[number], string> = {
  Driver: "Driver documents",
  Truck: "Truck documents",
  Trailer: "Trailer documents",
  Org: "Company documents",
};

/** null = the typed value is not a valid 0..365 whole number (blank counts
 *  as invalid too — there is no "empty means default" shorthand; Reset is
 *  the explicit affordance for that). */
function parseLeadDays(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 365 ? n : null;
}

export function ComplianceAlertsSection() {
  const { data: settings, isLoading, isError, error, refetch } = useComplianceSettings();
  const update = useUpdateComplianceSettings();

  // Hydrate-once RAW STRINGS (not pre-clamped numbers): a value the admin is
  // mid-typing (e.g. "1" on the way to "10") must render exactly as typed,
  // never silently snapped to a nearby valid number (C3/L4-F2).
  const [rawInputs, setRawInputs] = useState<Record<string, string> | null>(null);
  // Categories explicitly RESET this session — sent as `null` on save
  // regardless of what the field's displayed (default) value happens to be.
  const [unsetKeys, setUnsetKeys] = useState<ReadonlySet<string>>(new Set());
  // A3: per-subject fold open/closed, explicit user toggles only — absent an
  // entry, the disclosure's open-ness follows foldNeedsAttention live (so a
  // freshly-invalidated folded field reopens it even before the user
  // touches it), but once the admin toggles a subject's disclosure that
  // choice sticks for the rest of the session.
  const [foldOpen, setFoldOpen] = useState<Record<string, boolean>>({});
  const hydrated = useRef(false);
  useEffect(() => {
    if (!settings || hydrated.current) return;
    hydrated.current = true;
    const seeded: Record<string, string> = {};
    for (const [key, value] of Object.entries(settings.leadDaysByKey)) {
      seeded[key] = String(value);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRawInputs(seeded);
  }, [settings]);

  // C3/L4-F2: isError is checked BEFORE the loading skeleton so a GET
  // failure shows the retry card instead of an unreachable-forever skeleton.
  if (isError) {
    return <QueryError message={error?.message} onRetry={() => void refetch()} />;
  }
  if (isLoading || !settings || !rawInputs) {
    return (
      <Card className="gap-4 p-6 sm:p-8 animate-pulse">
        <div className="h-5 w-48 rounded bg-muted" />
        <div className="h-16 rounded bg-muted/60" />
      </Card>
    );
  }

  const keys = Object.keys(rawInputs);
  const anyInvalid = keys.some((key) => parseLeadDays(rawInputs[key]) === null);
  const dirtyKeys = keys.filter((key) => {
    if (unsetKeys.has(key)) return true;
    const parsed = parseLeadDays(rawInputs[key]);
    return parsed !== null && parsed !== settings.leadDaysByKey[key];
  });

  const handleChange = (key: string, raw: string) => {
    setUnsetKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setRawInputs((f) => (f ? { ...f, [key]: raw } : f));
  };

  const handleReset = (key: string, defaultValue: number) => {
    setUnsetKeys((prev) => new Set(prev).add(key));
    setRawInputs((f) => (f ? { ...f, [key]: String(defaultValue) } : f));
  };

  const handleSave = () => {
    if (dirtyKeys.length === 0 || anyInvalid) return;
    const patch: Record<string, number | null> = {};
    for (const key of dirtyKeys) {
      patch[key] = unsetKeys.has(key) ? null : parseLeadDays(rawInputs[key]);
    }
    update.mutate(patch);
    setUnsetKeys(new Set());
  };

  // One field, shared by both the always-visible Document grid and the
  // folded Agreement/Filing grid — same rawInputs/settings/handleChange/
  // handleReset wiring either way, so folding never changes what a field
  // reads from or writes to (A3, C-2 benign direction).
  const renderCategoryField = (spec: ComplianceCategorySpec) => {
    const key = complianceSettingKey(spec.subjectType, spec.category);
    const raw = rawInputs[key] ?? String(spec.leadDays);
    const parsed = parseLeadDays(raw);
    const invalid = parsed === null;
    // The resolved value currently on the server differs from
    // the catalog default — i.e. AN OVERRIDE IS IN EFFECT.
    // Clicking Reset always sends `null` regardless of this
    // flag (a no-op delete on a key with no stored row is
    // harmless), so this only gates whether the affordance is
    // worth showing.
    const hasOverride = settings.leadDaysByKey[key] !== spec.leadDays;
    return (
      <Field key={key} error={invalid ? "Enter a whole number, 0–365 days" : undefined}>
        <div className="flex items-baseline justify-between gap-2">
          <FieldLabel>{spec.label}</FieldLabel>
          {hasOverride && (
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-xs text-muted-foreground"
              onClick={() => handleReset(key, spec.leadDays)}
            >
              Default ({spec.leadDays})
            </Button>
          )}
        </div>
        <FieldControl>
          <Input
            type="number"
            min={0}
            max={365}
            inputMode="numeric"
            value={raw}
            disabled={update.isPending}
            onChange={(e) => handleChange(key, e.target.value)}
          />
        </FieldControl>
      </Field>
    );
  };

  return (
    <Card className="gap-6 p-6 sm:p-8">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <Bell className="size-5 shrink-0 text-muted-foreground" weight="duotone" />
          <div>
            <h3 className="text-sm font-bold text-foreground">Compliance alerts</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              How many days before expiry each document category is flagged as due for renewal.
              Whole number, 0–365 days. Changing a threshold can re-announce documents that were
              already announced at the old one.
            </p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button size="sm" onClick={handleSave} disabled={dirtyKeys.length === 0 || anyInvalid || update.isPending}>
            Save changes
          </Button>
          {update.isError && (
            <p role="alert" className="max-w-xs text-right text-xs text-destructive">
              {update.error.message}
            </p>
          )}
        </div>
      </div>

      {(settings.invalidKeys.length ?? 0) > 0 && (
        <div className="flex gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
          <WarningCircle className="mt-0.5 size-4 shrink-0" />
          Invalid stored settings are using catalog defaults: {settings.invalidKeys.join(", ")}.
        </div>
      )}

      <div className="space-y-6">
        {COMPLIANCE_SUBJECT_TYPES.map((subjectType) => {
          // EVERY catalog category, not just Document: a Filing/Agreement's
          // dates are optional, never forbidden (catalog.ts's own docClass
          // comment), and dq-status.ts/compliance-expiring.ts branch on the
          // VALUE, never the class — a Truck Lease an operator chooses to
          // date still needs a lead time to alert against.
          const specs = categoriesForSubject(subjectType);
          if (specs.length === 0) return null;
          // A3: Document specs render in the always-visible grid; Agreement +
          // Filing specs fold under "Rarely dated" (catalog order preserved
          // in each half — settings-grid.ts's own test proves this).
          const { dated, folded } = partitionSettingsGrid(specs);
          const foldRows: FoldAttentionRow[] = folded.map((spec) => {
            const key = complianceSettingKey(spec.subjectType, spec.category);
            const raw = rawInputs[key] ?? String(spec.leadDays);
            return {
              key,
              invalid: parseLeadDays(raw) === null,
              hasOverride: settings.leadDaysByKey[key] !== spec.leadDays,
            };
          });
          const foldIsOpen = foldOpen[subjectType] ?? foldNeedsAttention(foldRows);
          return (
            <div key={subjectType} className="space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {SUBJECT_LABEL[subjectType]}
              </h4>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {dated.map(renderCategoryField)}
              </div>
              {folded.length > 0 && (
                <details
                  className="rounded-md border border-border"
                  open={foldIsOpen}
                  onToggle={(e) =>
                    setFoldOpen((prev) => ({ ...prev, [subjectType]: e.currentTarget.open }))
                  }
                >
                  <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-muted-foreground">
                    Rarely dated — agreements & filings ({folded.length}, default 0)
                  </summary>
                  <div className="grid grid-cols-1 gap-3 border-t border-border p-3 sm:grid-cols-2">
                    {folded.map(renderCategoryField)}
                  </div>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
