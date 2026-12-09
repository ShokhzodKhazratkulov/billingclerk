"use client";

/**
 * Onboarding step 4: the DQ file. One row per Driver catalog category, in
 * COMMIT order (agreements → filings → documents, so a consent exists before
 * the document it authorizes). Every included row becomes ONE metadata-only
 * version through POST /api/compliance/documents — the same route the
 * profile's Documents tab uses, with its consent gate and CHECKs intact. Rows
 * are sent one at a time; a refusal is shown on its row and the rest still
 * land, so a bad date never blocks the CDL from being recorded.
 */
import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import type { ComplianceCategorySpec, ComplianceDocClass } from "@/lib/compliance/catalog";
import { EMPTY_DQ_ROW, dqOnboardingSpecs, dqRowInput, type DqRowDraft } from "@/lib/driver-onboarding";
import { useCreateComplianceVersion } from "@/lib/hooks/use-compliance-docs";

const CLASS_TITLES: Record<ComplianceDocClass, string> = { Agreement: "Agreements (signed)", Filing: "Filings", Document: "Credentials (expire)" };

function DqRow({ spec, draft, saved, error, onChange }: { spec: ComplianceCategorySpec; draft: DqRowDraft; saved: boolean; error: string | null; onChange: (p: Partial<DqRowDraft>) => void }) {
  const base = React.useId();
  const locked = saved;
  return (
    <li className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <Checkbox id={`${base}-inc`} checked={draft.include || saved} onCheckedChange={(c) => onChange({ include: c === true })} className="text-sm font-medium" disabled={locked}>
          {spec.label}
        </Checkbox>
        {saved ? <Badge variant="success">Recorded</Badge> : null}
        {spec.requiresConsent ? <span className="text-2xs text-muted-foreground">needs {spec.requiresConsent} signed</span> : null}
      </div>
      {draft.include && !saved ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {spec.docClass === "Agreement" ? (
            <KitDatePicker ariaLabel={`${spec.label} signed on`} placeholder="Signed on" value={draft.signedOn || undefined} onChange={(v) => onChange({ signedOn: v ?? "" })} />
          ) : (
            <>
              <KitDatePicker ariaLabel={`${spec.label} issued on`} placeholder="Issued on" value={draft.issuedOn || undefined} onChange={(v) => onChange({ issuedOn: v ?? "" })} />
              {spec.docClass === "Document" ? <KitDatePicker ariaLabel={`${spec.label} expires on`} placeholder="Expires on" allowClear={false} value={draft.expiresOn || undefined} onChange={(v) => onChange({ expiresOn: v ?? "" })} /> : null}
              <Input aria-label={`${spec.label} document number`} placeholder="Number (optional)" value={draft.documentNumber} onChange={(e) => onChange({ documentNumber: e.target.value })} />
            </>
          )}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </li>
  );
}

export function DqFileStep({ driverId, onDone }: { driverId: string; onDone: (result: { documents: number; failures: number }) => void }) {
  const specs = React.useMemo(() => dqOnboardingSpecs(), []);
  const [drafts, setDrafts] = React.useState<Record<string, DqRowDraft>>({});
  const [saved, setSaved] = React.useState<Set<string>>(() => new Set());
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [running, setRunning] = React.useState(false);
  const create = useCreateComplianceVersion({ type: "Driver", id: driverId });
  const draftOf = (category: string) => drafts[category] ?? EMPTY_DQ_ROW;
  const pending = specs.filter((s) => draftOf(s.category).include && !saved.has(s.category));

  const run = async () => {
    // Validate every included row first so a typo is fixed before anything is sent.
    const invalid: Record<string, string> = {};
    for (const spec of pending) { const r = dqRowInput(spec, draftOf(spec.category)); if (!r.ok) invalid[spec.category] = r.message; }
    setErrors(invalid);
    if (Object.keys(invalid).length > 0) return;
    setRunning(true);
    const failures: Record<string, string> = {};
    const done = new Set(saved);
    for (const spec of pending) {
      const r = dqRowInput(spec, draftOf(spec.category));
      if (!r.ok) continue;
      try { await create.mutateAsync({ category: r.category, fields: r.fields }); done.add(spec.category); setSaved(new Set(done)); }
      catch (e) { failures[spec.category] = (e as Error).message; }
    }
    setRunning(false);
    setErrors(failures);
    if (Object.keys(failures).length === 0) onDone({ documents: done.size, failures: 0 });
  };
  const failureCount = Object.keys(errors).length;
  const groups = (["Agreement", "Filing", "Document"] as const).map((cls) => ({ cls, specs: specs.filter((s) => s.docClass === cls) }));
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Tick what is in hand and enter its dates. Files can be attached later on the profile&apos;s Documents tab; anything left unticked shows there as missing.</p>
      <div className="max-h-[50vh] overflow-y-auto rounded-md border">
        {groups.map(({ cls, specs: group }) => (
          <section key={cls}>
            <h4 className="bg-muted/40 px-3 py-1.5 text-2xs font-semibold uppercase tracking-wide text-muted-foreground">{CLASS_TITLES[cls]}</h4>
            <ul className="divide-y">
              {group.map((spec) => (
                <DqRow key={spec.category} spec={spec} draft={draftOf(spec.category)} saved={saved.has(spec.category)} error={errors[spec.category] ?? null}
                  onChange={(p) => { setDrafts((d) => ({ ...d, [spec.category]: { ...draftOf(spec.category), ...p } })); setErrors((e) => { const { [spec.category]: _omit, ...rest } = e; void _omit; return rest; }); }} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {failureCount > 0 ? <p role="alert" className="text-sm text-destructive">{failureCount} row{failureCount === 1 ? " was" : "s were"} not recorded — fix them and save again, or continue and finish on the profile.</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone({ documents: saved.size, failures: failureCount })} disabled={running}>{saved.size === 0 && pending.length === 0 ? "Skip for now" : "Continue"}</Button>
        <Button onClick={() => void run()} disabled={running || pending.length === 0}>Record {pending.length || ""} document{pending.length === 1 ? "" : "s"}</Button>
      </div>
    </div>
  );
}
