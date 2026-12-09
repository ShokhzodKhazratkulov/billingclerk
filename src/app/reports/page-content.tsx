"use client";

/**
 * Custom report builder (P-D.1). Pick a field set (grouped, in registry order),
 * narrow with filters (created/delivered date ranges, load + invoice status,
 * driver), Run report → preview the rows in the shared DataTable, then Export CSV.
 *
 * The field registry (src/lib/report-fields.ts) is the SINGLE source of truth:
 * the picker, the column projection, and the CSV all read REPORT_FIELDS, so a
 * field can never drift between picker, preview, and export. Money fields carry
 * `money:true` and their accessor returns integer CENTS — formatUSD only at the
 * render edge here; the CSV's cents→dollars conversion lives in rowsToCsv.
 *
 * The run endpoint (POST /api/reports/run) is tenant-scoped (withOrg + RLS) and
 * caps the result set; when capped we show a "narrow your filters" note.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/kit/toast";
import { AppShell } from "@/components/kit/app-shell";
import { Button } from "@/components/kit/button";
import { PageHeader } from "@/components/kit/page-header";
import { useConfirm } from "@/components/kit/confirm";
import type { PresetRange } from "@/components/kit/date-picker";
import { QboExpensesCard } from "@/components/reports/qbo-expenses-card";
import { PnlCard } from "@/components/reports/pnl-card";
import { ArAgingHistoryCard } from "@/components/reports/ar-aging-history-card";
import { ReportTemplatesCard, type SavedTemplate } from "@/components/reports/report-templates-card";
import { ReportEmailDialog, type EmailableReport } from "@/components/report-email-dialog";
import { computePreset } from "@/lib/date-presets";
import { useUrlState } from "@/lib/hooks/use-url-state";
import { useDrivers } from "@/lib/hooks/use-loads";
import {
  resolveFields,
  rowsToCsv,
  summaryToCsv,
  SUMMARY_DIMS,
  type ReportField,
  type ReportFilters,
  type ReportRow,
  type SummaryDim,
} from "@/lib/report-fields";
import { withMoneyNotices } from "@/lib/table-export";
import { resolveTemplateConfig, type ReportTemplateConfig } from "@/lib/report-template-apply";
import type { ReportPreset } from "@/lib/report-presets";
import {
  ALL_KEYS,
  DEFAULT_KEYS,
  EMPTY_FILTERS,
  decodeFieldKeys,
  decodeReportFilters,
  hasActiveReportFilters,
  isDefaultFields,
  toWireFilters,
  type FilterState,
  type RunResponse,
  type SummaryResponse,
} from "./report-page-config";
import { buildReportColumns, buildSummaryColumns } from "./report-page-columns";
import {
  ReportActionBar,
  ReportBuilder,
  ReportModeCard,
  ReportResults,
  summaryGroupLabel,
} from "./report-page-sections";

export default function ReportsPage() {
  // driversReady (gatekeep F2): templates/presets auto-run on apply, and the
  // resolver clears a saved driverId it can't find — applying before the
  // driver list has loaded would silently run the WRONG (unfiltered) report
  // under the template's name. Chips stay disabled until this is true.
  const { data: drivers = [], isSuccess: driversReady } = useDrivers();
  const confirm = useConfirm();
  const [builderOpen, setBuilderOpen] = useState(false);

  // Selected field keys as a Set for O(1) toggles; projected back to registry
  // order whenever we build columns / CSV (so column order never depends on the
  // click order).
  const [selected, setSelected] = useState<Set<string>>(() => new Set(DEFAULT_KEYS));
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);

  // Deep-linkable builder (P5): field set (?fields=) + filters (?filters=) mirror
  // into the URL so a configured report is a shareable, refresh-proof link.
  // Both stay OUT of the URL at their defaults (clean URLs). The URL is never
  // trusted: field keys are filtered through resolveFields (unknown/stale keys
  // dropped), and a stored driverId that no longer exists is reconciled away —
  // same defensive posture as applyTemplate.
  useUrlState<Set<string>>("fields", isDefaultFields(selected) ? null : selected, setSelected, {
    encode: (s) => resolveFields([...s]).map((f) => f.key).join(","),
    decode: decodeFieldKeys,
  });
  useUrlState<FilterState>("filters", hasActiveReportFilters(filters) ? filters : null, setFilters, {
    encode: (f) => JSON.stringify(toWireFilters(f)),
    decode: (raw) => decodeReportFilters(raw, drivers),
  });

  const [rows, setRows] = useState<ReportRow[] | null>(null); // null = no run yet
  const [meta, setMeta] = useState<{ truncated: boolean; cap: number; notices: string[] }>(
    { truncated: false, cap: 0, notices: [] }
  );
  const [running, setRunning] = useState(false);
  // One-run-in-flight guard (gatekeep F1): every run takes a sequence number;
  // a response whose seq is no longer current is DISCARDED, so an overlapping
  // pair of auto-runs can never interleave table/preview/lastRun state (the
  // email dialog offering a different report than the rendered table). The
  // chips are also disabled while running — this is the belt under that.
  const runSeqRef = useRef(0);

  // The last COMPLETED run (config + count + title) — what "Email report" sends
  // (P5 #31). Captured at run success so the dialog can only ever email a
  // report whose results the human has in front of them.
  const [lastRun, setLastRun] = useState<EmailableReport | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);

  // ── Summary mode (P-C.2) ──────────────────────────────────────────────────
  // Rows | Summary toggle; when "summary", groupBy dims drive an aggregated run.
  const [mode, setMode] = useState<"rows" | "summary">("rows");
  const [primaryDim, setPrimaryDim] = useState<SummaryDim>("month");
  const [secondaryDim, setSecondaryDim] = useState<SummaryDim | "">(""); // "" = none
  const [groups, setGroups] = useState<SummaryResponse | null>(null); // null = no summary run yet

  // Deep-link the mode + dims (out of the URL at their defaults for clean links).
  useUrlState<"rows" | "summary">("mode", mode === "rows" ? null : mode, setMode, {
    encode: (m) => m,
    decode: (raw) => (raw === "summary" ? "summary" : null),
  });
  useUrlState<SummaryDim>("dim1", primaryDim === "month" ? null : primaryDim, setPrimaryDim, {
    encode: (d) => d,
    decode: (raw) => (SUMMARY_DIMS.includes(raw as SummaryDim) ? (raw as SummaryDim) : null),
  });
  useUrlState<SummaryDim | "">("dim2", secondaryDim || null, setSecondaryDim, {
    encode: (d) => d,
    decode: (raw) => (SUMMARY_DIMS.includes(raw as SummaryDim) ? (raw as SummaryDim) : null),
  });

  // Shared date range for the QBO expenses + true-net-P&L cards (ONE picker
  // governs both). Default = current month; deep-linked as ?range=from..to.
  const [pnlRange, setPnlRange] = useState<PresetRange>(() => computePreset("this-month"));
  useUrlState<PresetRange>("range", pnlRange, setPnlRange, {
    encode: (r) => `${r.from}..${r.to}`,
    decode: (raw) => {
      const [from, to] = raw.split("..");
      const dayRe = /^\d{4}-\d{2}-\d{2}$/;
      return dayRe.test(from ?? "") && dayRe.test(to ?? "") && from <= to ? { from, to } : null;
    },
  });

  // Saved templates (P-D.2): named field+filter configs the user can reload.
  const [templates, setTemplates] = useState<SavedTemplate[]>([]);
  const [templateName, setTemplateName] = useState("");
  // In-flight guards for save/delete — neither button lives inside a memoized
  // list (each renders directly from `templates`), so plain state is the hard
  // gate; no stale-closure risk from a frozen useMemo.
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await fetch("/api/report-templates");
      if (res.ok) setTemplates((await res.json()) as SavedTemplate[]);
    } catch {
      /* leave list as-is; a save/delete re-fetches and surfaces its own error */
    }
  }, []);
  useEffect(() => { void loadTemplates(); }, [loadTemplates]);

  // Save the current builder state under a name (overwrites an existing name).
  async function saveTemplate() {
    if (savingTemplate) return; // in-flight guard: no double-POST on a double-click
    const name = templateName.trim();
    if (!name) { toast.error("Name the template first."); return; }
    if (selectedInOrder.length === 0) { toast.error("Pick at least one field to save."); return; }
    // Templates are org-shared (admin/accountant) — confirm before clobbering an
    // existing one with the same name, so a reused name doesn't silently replace
    // a colleague's saved report.
    if (templates.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) {
      if (!(await confirm({ title: "Overwrite template?", body: `A template named "${name}" already exists. Overwrite it?`, confirmLabel: "Overwrite" }))) return;
    }
    setSavingTemplate(true);
    try {
      const res = await fetch("/api/report-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // In summary mode persist the groupBy dims too, so re-loading the template
        // restores the summary view; a row-level save omits groupBy (unchanged).
        body: JSON.stringify({
          name,
          config: {
            fields: selectedInOrder,
            filters: toWireFilters(filters),
            ...(mode === "summary" ? { groupBy: groupByDims } : {}),
          },
        }),
      });
      if (!res.ok) { toast.error(((await res.json().catch(() => ({}))) as { error?: string }).error || "Save failed."); return; }
      toast.success(`Saved "${name}".`);
      setTemplateName("");
      await loadTemplates();
    } catch { toast.error("Network error saving template."); }
    finally { setSavingTemplate(false); }
  }

  // Apply a saved template (or starter preset) back into the builder AND run it
  // immediately (#28 — loading a template used to cost 2 extra clicks). The run
  // uses the RESOLVED values, never fresh state: React state updates are async,
  // so reading `selected`/`filters` right after setting them would run the
  // PREVIOUS config. resolveTemplateConfig (unit-tested) owns the defensive
  // reads: unknown fields dropped, dims whitelisted, dead driverId cleared.
  function applyConfig(name: string, config: ReportTemplateConfig) {
    // Chips are disabled until driversReady (F2), but guard anyway: resolving
    // against an unloaded driver list would clear a real driverId and run the
    // WRONG (unfiltered) report under the template's name.
    if (!driversReady) return;
    const r = resolveTemplateConfig(config, drivers);
    if (r.driverCleared) toast.info("Saved driver no longer exists — driver filter cleared.");
    setSelected(new Set(r.keys));
    setFilters(r.filterState);
    // Registry-ordered keys (F5): the table and Export CSV project in registry
    // order (selectedInOrder); the run/email must use the SAME order so the
    // emailed CSV's columns match the screen.
    const keySet = new Set(r.keys);
    const orderedKeys = ALL_KEYS.filter((k) => keySet.has(k));
    // FIX C: applying a config changes the dims/filters, so any rendered summary
    // preview no longer matches the configuration — clear it (the run refills it).
    setGroups(null);
    if (r.dims.length > 0) {
      setMode("summary");
      setPrimaryDim(r.dims[0]);
      setSecondaryDim(r.dims[1] ?? "");
      toast.success(`Loaded "${name}" — running…`);
      void runSummaryWith(orderedKeys.length ? orderedKeys : ["loadNumber"], r.wire, r.dims, name);
    } else {
      setMode("rows");
      if (orderedKeys.length === 0) {
        toast.error(`"${name}" has no valid fields — pick fields, then Run report.`);
        return;
      }
      toast.success(`Loaded "${name}" — running…`);
      void runRowsWith(orderedKeys, r.wire, name);
    }
  }

  const applyTemplate = (t: SavedTemplate) => applyConfig(t.name, t.config);
  // Starter presets (#29) build their config at CLICK time (relative date
  // windows stay current) and flow through the SAME apply+auto-run path.
  const applyPreset = (p: ReportPreset) => applyConfig(p.name, p.build());

  async function deleteTemplate(t: SavedTemplate) {
    if (deletingId) return; // in-flight guard: one delete at a time
    setDeletingId(t.id);
    try {
      const res = await fetch(`/api/report-templates?id=${encodeURIComponent(t.id)}`, { method: "DELETE" });
      if (!res.ok) { toast.error("Delete failed."); return; }
      toast.success(`Deleted "${t.name}".`);
      await loadTemplates();
    } catch { toast.error("Network error deleting template."); }
    finally { setDeletingId(null); }
  }

  // Chosen fields in REGISTRY order (preserved) — drives both the columns and CSV.
  const selectedInOrder = useMemo<string[]>(
    () => ALL_KEYS.filter((k) => selected.has(k)),
    [selected]
  );

  // The groupBy dims sent to the endpoint: primary, then secondary if set AND
  // distinct (a duplicate secondary is dropped so we never send [month, month]).
  const groupByDims = useMemo<SummaryDim[]>(() => {
    const dims: SummaryDim[] = [primaryDim];
    if (secondaryDim && secondaryDim !== primaryDim) dims.push(secondaryDim);
    return dims;
  }, [primaryDim, secondaryDim]);

  const toggleField = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const setGroup = (fields: ReportField[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const f of fields) {
        if (on) next.add(f.key);
        else next.delete(f.key);
      }
      return next;
    });

  const selectAll = () => setSelected(new Set(ALL_KEYS));
  const deselectAll = () => setSelected(new Set());

  // Toggle a value in a status multi-select array.
  const toggleStatus = (kind: "status" | "invoiceStatus", value: string) =>
    setFilters((prev) => {
      const cur = prev[kind];
      const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
      return { ...prev, [kind]: next };
    });

  // The two run fetchers take EXPLICIT config (never read builder state) so the
  // Run button and the template/preset auto-run (#28) share one code path — the
  // auto-run passes resolved values because state updates haven't landed yet.
  async function runRowsWith(fields: string[], wire: ReportFilters, title = "Custom report") {
    const seq = ++runSeqRef.current;
    setRunning(true);
    try {
      const res = await fetch("/api/reports/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields, filters: wire }),
      });
      if (seq !== runSeqRef.current) return; // superseded — discard (F1)
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error || `Report failed (${res.status})`);
        return;
      }
      const data = (await res.json()) as RunResponse;
      if (seq !== runSeqRef.current) return; // superseded — discard (F1)
      setRows(data.rows);
      setMeta({ truncated: data.truncated, cap: data.cap, notices: data.notices ?? [] });
      setLastRun({
        title, mode: "rows", count: data.rows.length, truncated: data.truncated,
        fields, filters: wire,
      });
    } catch {
      if (seq === runSeqRef.current) toast.error("Network error. Check your connection and try again.");
    } finally {
      // Only the CURRENT run may clear the spinner — a superseded run's finally
      // must not re-enable Run while the newer fetch is still in flight.
      if (seq === runSeqRef.current) setRunning(false);
    }
  }

  async function runSummaryWith(fields: string[], wire: ReportFilters, dims: SummaryDim[], title = "Custom report") {
    const seq = ++runSeqRef.current;
    setRunning(true);
    try {
      const res = await fetch("/api/reports/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // fields must be non-empty per the schema; the server ignores fields in
        // summary mode (callers pass a harmless default when none are selected).
        body: JSON.stringify({ fields, filters: wire, groupBy: dims }),
      });
      if (seq !== runSeqRef.current) return; // superseded — discard (F1)
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error || `Report failed (${res.status})`);
        return;
      }
      const data = (await res.json()) as SummaryResponse;
      if (seq !== runSeqRef.current) return; // superseded — discard (F1)
      setGroups(data);
      setLastRun({
        title, mode: "summary", count: data.groups.length,
        fields, filters: wire, groupBy: data.dims,
      });
    } catch {
      if (seq === runSeqRef.current) toast.error("Network error. Check your connection and try again.");
    } finally {
      if (seq === runSeqRef.current) setRunning(false);
    }
  }

  async function runReport() {
    // Summary mode: aggregate over groupBy dims (fields are ignored server-side
    // for the projection, but the schema still requires >=1 field, so we always
    // send the selected set — it's the same request contract).
    if (mode === "summary") {
      await runSummaryWith(
        selectedInOrder.length ? selectedInOrder : ["loadNumber"],
        toWireFilters(filters),
        groupByDims
      );
      return;
    }
    if (selectedInOrder.length === 0) {
      toast.error("Pick at least one field to run a report.");
      return;
    }
    await runRowsWith(selectedInOrder, toWireFilters(filters));
  }

  // Trigger a browser download of CSV text.
  function downloadCsv(csv: string, filename: string) {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportCsv() {
    if (mode === "summary") {
      if (!groups || groups.groups.length === 0) return;
      downloadCsv(summaryToCsv(groups.dims, groups.groups), "report-summary.csv");
      return;
    }
    if (!rows || rows.length === 0) return;
    // Degraded money leaves the system only WITH its reason attached.
    downloadCsv(
      withMoneyNotices(rowsToCsv(resolveFields(selectedInOrder), rows), meta.notices),
      "report.csv"
    );
  }

  const columns = useMemo(() => buildReportColumns(selectedInOrder), [selectedInOrder]);
  const summaryColumns = useMemo(
    () => buildSummaryColumns(groups?.dims, groupByDims),
    [groups, groupByDims],
  );

  const hasRows = !!rows && rows.length > 0;
  const hasSummary = !!groups && groups.groups.length > 0;
  const canExport = mode === "summary" ? hasSummary : hasRows;
  const filtersActive =
    !!filters.createdFrom || !!filters.createdTo || !!filters.deliveredFrom ||
    !!filters.deliveredTo || filters.status.length > 0 || filters.invoiceStatus.length > 0 ||
    !!filters.driverId;

  return (
    <AppShell>
      <div className="haulspan-page-frame space-y-4">
        <PageHeader
          title="Reports"
          description="Run a saved report or choose a preset. Customize fields and filters when needed."
          actions={<Button variant="outline" aria-expanded={builderOpen} aria-controls="report-custom-builder" onClick={() => setBuilderOpen((value) => !value)}>{builderOpen ? "Close custom builder" : "Customize report"}</Button>}
        />

        {/* Saved templates (P-D.2) + starter presets (#29): load-and-run a config
            in one click, or save the current builder state. Per-org (RLS);
            name-unique so a re-save renames. Extracted component (LOC split). */}
        <ReportTemplatesCard
          templates={templates}
          deletingId={deletingId}
          templateName={templateName}
          savingTemplate={savingTemplate}
          applyDisabled={running || !driversReady}
          onTemplateName={setTemplateName}
          onSave={saveTemplate}
          onApply={applyTemplate}
          onDelete={deleteTemplate}
          onApplyPreset={applyPreset}
        />

        <section id="report-custom-builder" aria-label="Custom report builder" hidden={!builderOpen} className="space-y-4">
        <ReportModeCard
          mode={mode}
          primaryDim={primaryDim}
          secondaryDim={secondaryDim}
          onModeChange={setMode}
          onPrimaryDimChange={(dimension) => {
            setPrimaryDim(dimension);
            setGroups(null);
          }}
          onSecondaryDimChange={(dimension) => {
            setSecondaryDim(dimension);
            setGroups(null);
          }}
        />

        <ReportBuilder
          selected={selected}
          filters={filters}
          drivers={drivers}
          filtersActive={filtersActive}
          onSelectAll={selectAll}
          onDeselectAll={deselectAll}
          onToggleField={toggleField}
          onToggleGroup={setGroup}
          onToggleStatus={toggleStatus}
          onFiltersChange={setFilters}
        />

        </section>
        <p className="text-xs text-muted-foreground">{mode === "summary" ? "Summary money covers direct loads only. Use Trip performance for trip pay and contribution." : "Trip totals repeat on each child load row. Include Trip number when exporting trip pay or contribution."}</p>

        <ReportActionBar
          mode={mode}
          running={running}
          selectedCount={selectedInOrder.length}
          canExport={canExport}
          canEmail={!!lastRun && !running}
          summaryLabel={summaryGroupLabel(groups?.dims, groupByDims)}
          onRun={() => void runReport()}
          onExport={exportCsv}
          onEmail={() => setEmailOpen(true)}
        />

        <ReportResults
          mode={mode}
          groups={groups}
          rows={rows}
          meta={meta}
          columns={columns}
          summaryColumns={summaryColumns}
        />

        {/* QBO net-P&L context (P2-5 + P-C.2) — the true-net-P&L card and the QBO
            operating-expenses card, both windowed by ONE shared date range picker
            (lifted here). Same "renders nothing when dormant/empty" idiom as
            QboSyncHealthSection — both hide themselves when QBO has no expense
            cache, so a TMS-only org sees neither. Not part of the custom-report
            builder below (that's TMS-only load/invoice data). */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <PnlCard range={pnlRange} />
          <QboExpensesCard range={pnlRange} onRangeChange={setPnlRange} />
        </div>

        {/* AR aging history (Phase C) — point-in-time month-close snapshots, the
            historical companion to the dashboard's live AR aging bar. Renders
            nothing until the first month-close capture exists (zero-noise). */}
        <ArAgingHistoryCard />

        {lastRun && (
          <ReportEmailDialog
            report={lastRun}
            open={emailOpen}
            onClose={() => setEmailOpen(false)}
          />
        )}
      </div>
    </AppShell>
  );
}
