"use client";

/**
 * One inspection's drawer (SAF-5): create (no id) or detail. Composes the
 * header form and the violations list; owns only the actions row, the
 * certification block and the report scan. EVERY decision — which buttons
 * render and why one is disabled — is availableInspectionActions()
 * (src/lib/roadside/actions.ts), a MIRROR of the writer's preconditions; a
 * disabled button is never the enforcement (C-2). The rollup line renders
 * the STORED inspection.outOfService / totalFineCents — the register of
 * record the server derived under the row lock (panel L2-F3); the client
 * runs the same pure deriveInspectionRollup over the rows on screen ONLY as
 * a drift alarm (console.warn), never as the displayed value.
 */
import { useEffect, useState } from "react";
import { Drawer } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { Input } from "@/components/kit/input";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { DownloadSimple, UploadSimple } from "@/components/kit/icons";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { useMe } from "@/lib/hooks/use-me";
import {
  roadsideReportDownloadUrl,
  useArchiveInspection,
  useCertifyInspection,
  useCreateInspection,
  useInspectionStatusAction,
  useRoadsideInspection,
  useUpdateInspectionHeader,
  useUploadInspectionReport,
} from "@/lib/hooks/use-roadside";
import { actionFor, availableInspectionActions } from "@/lib/roadside/actions";
import { deriveInspectionRollup } from "@/lib/roadside/derive";
import { roadsideRefusalMessage } from "@/lib/roadside/refusal-message";
import type { RoadsideInspectionCreateInput, RoadsideInspectionUpdateInput } from "@/lib/roadside/validation";
import { statusBadge } from "@/lib/roadside/view";
import { RoadsideHeaderForm, headerSubjectOptionsFrom, headerValuesFrom } from "./roadside-header-form";
import { RoadsideViolationsList } from "./roadside-violations-list";

function CreateBody({ onCreated }: { onCreated: (id: string) => void }) {
  const create = useCreateInspection({
    onSuccess: ({ inspection }) => { toast.success("Inspection recorded"); onCreated(inspection.id); },
    onError: (e) => toast.error(roadsideRefusalMessage(e)),
  });
  return <RoadsideHeaderForm mode="create" busy={create.isPending} onSubmit={(body) => create.mutate(body as RoadsideInspectionCreateInput)} />;
}

function DetailBody({ id, role, onClose }: { id: string; role: string | undefined; onClose: () => void }) {
  const { data, isLoading, error } = useRoadsideInspection(id);
  const confirm = useConfirm();
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const onError = (e: Error) => toast.error(roadsideRefusalMessage(e));
  const updateHeader = useUpdateInspectionHeader(id, { onSuccess: () => toast.success("Saved"), onError });
  const certify = useCertifyInspection(id, { onSuccess: () => { toast.success("Correction certified"); setNote(""); }, onError });
  const status = useInspectionStatusAction(id, { onSuccess: (_d, action) => toast.success(action === "close" ? "Closed" : "Reopened"), onError });
  const archive = useArchiveInspection(id, { onSuccess: (_d, archived) => { toast.success(archived ? "Archived" : "Restored"); if (archived) onClose(); }, onError });
  const upload = useUploadInspectionReport(id, { onSuccess: () => { toast.success("Report uploaded"); setFile(null); }, onError });

  // Hooks before any early return (rules-of-hooks). The drift alarm reads the
  // STORED rollup (the register of record) against the pure mirror over the
  // rows on screen; it warns, it never replaces what is displayed (L2-F3).
  const storedOos = data?.inspection.outOfService ?? false;
  const storedFine = data?.inspection.totalFineCents ?? 0;
  const mirror = deriveInspectionRollup(data?.violations ?? []);
  const drift = Boolean(data) && (mirror.outOfService !== storedOos || mirror.totalFineCents !== storedFine);
  const mirrorFine = mirror.totalFineCents;
  useEffect(() => {
    if (drift) console.warn("[roadside] stored rollup disagrees with its violation rows", { inspectionId: id, storedFine, mirrorFine });
  }, [drift, id, storedFine, mirrorFine]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <p className="text-sm text-danger">{error ? roadsideRefusalMessage(error) : "Not found"}</p>;
  const { inspection, violations } = data;
  const actions = availableInspectionActions({
    status: inspection.status,
    role,
    archived: Boolean(inspection.archivedAt),
    violationCount: violations.length,
    uncorrectedCount: violations.filter((v) => !v.correctedAt).length,
  });
  const a = (key: Parameters<typeof actionFor>[1]) => actionFor(actions, key);
  const badge = statusBadge(inspection.status);
  const busy = certify.isPending || status.isPending || archive.isPending;

  const confirmThen = async (title: string, body: string, confirmLabel: string, run: () => void) => {
    if (await confirm({ title, body, confirmLabel })) run();
  };
  const actionButton = (key: Parameters<typeof actionFor>[1], label: string, onClick: () => void, variant: "default" | "outline" | "ghost" = "outline") => {
    const act = a(key);
    return (
      <Button size="sm" variant={variant} disabled={!act.enabled || busy} title={act.reason ?? undefined} onClick={onClick}>
        {label}
      </Button>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2" data-testid="roadside-rollup">
        <Badge variant={badge.variant}>{badge.label}</Badge>
        {inspection.archivedAt ? <Badge variant="neutral">Archived {formatDateUTC(inspection.archivedAt)}</Badge> : null}
        {inspection.outOfService ? <Badge variant="error">Out of service</Badge> : null}
        <span className="text-sm">Total fines <strong className="tabular-nums">{formatUSD(inspection.totalFineCents)}</strong></span>
        {drift ? <Badge variant="warning">Rollup drift — reload</Badge> : null}
      </div>
      {inspection.certifiedByEmail && inspection.correctedAt ? (
        <p className="rounded-md bg-success-bg px-3 py-2 text-sm text-success">
          Certified by {inspection.certifiedByEmail} on {formatDateUTC(inspection.correctedAt)}
          {inspection.certificationNote ? ` — ${inspection.certificationNote}` : ""}
        </p>
      ) : null}
      {inspection.archivedAt ? (
        <div className="flex items-center justify-between rounded-md border border-border p-3 text-sm">
          <span className="text-muted-foreground">Archived — kept for the retention record.</span>
          {actionButton("restore", "Restore", () => archive.mutate(false))}
        </div>
      ) : null}
      <RoadsideHeaderForm
        key={inspection.updatedAt}
        mode="edit"
        initial={headerValuesFrom(inspection)}
        initialSubjects={headerSubjectOptionsFrom(inspection)}
        disabled={!a("editHeader").enabled}
        disabledReason={a("editHeader").reason}
        busy={updateHeader.isPending}
        onSubmit={(body) => updateHeader.mutate(body as RoadsideInspectionUpdateInput)}
      />
      <RoadsideViolationsList inspectionId={id} violations={violations} mutable={a("mutateViolations").enabled} mutateReason={a("mutateViolations").reason} />
      {!inspection.archivedAt ? (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lifecycle</h4>
          {a("certify").enabled || (a("certify").reason && violations.length > 0 && inspection.status === "Open") ? (
            <Textarea aria-label="Certification note" rows={2} placeholder="Certification note (optional)" value={note} onChange={(e) => setNote(e.target.value)} disabled={!a("certify").enabled} />
          ) : null}
          <div className="flex flex-wrap gap-2">
            {actionButton("certify", "Certify correction", () => certify.mutate({ certificationNote: note.trim() || null }), "default")}
            {actionButton("close", "Close inspection", () => status.mutate("close"))}
            {actionButton("reopen", "Reopen", () => void confirmThen("Reopen this inspection?", "The certification stamp is cleared; violations and the header become editable again.", "Reopen", () => status.mutate("reopen")))}
            {actionButton("archive", "Archive", () => void confirmThen("Archive this inspection?", "It leaves the default register list; the report number can be reused. Nothing is deleted.", "Archive", () => archive.mutate(true)), "ghost")}
          </div>
          {a("certify").reason ? <p className="text-xs text-muted-foreground">{a("certify").reason}</p> : null}
        </section>
      ) : null}
      <section className="space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Report scan</h4>
        {inspection.hasReport ? (
          <Button href={roadsideReportDownloadUrl(id)} target="_blank" rel="noopener noreferrer" variant="outline" size="sm">
            <DownloadSimple weight="light" /> {inspection.reportFilename ?? "Download report"}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">No report attached</p>
        )}
        {!a("uploadReport").enabled && a("uploadReport").reason ? (
          <p className="text-xs text-muted-foreground">{a("uploadReport").reason}</p>
        ) : null}
        {a("uploadReport").enabled && (
          <div className="flex items-center gap-2">
            <Input type="file" aria-label="Report file" accept=".pdf,.png,.jpg,.jpeg,.webp,.heic" disabled={upload.isPending} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <Button size="sm" variant="outline" disabled={!file} isLoading={upload.isPending} onClick={() => file && upload.mutate(file)}>
              <UploadSimple weight="light" /> Upload report
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}

export function RoadsideInspectionDrawer({
  inspectionId,
  open,
  onClose,
  onCreated,
}: {
  /** null = the create form. */
  inspectionId: string | null;
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { data: me } = useMe();
  const { data } = useRoadsideInspection(inspectionId);
  const title = inspectionId ? `Report ${data?.inspection.reportNumber ?? "…"}` : "New inspection";
  return (
    <Drawer open={open} onClose={onClose} placement="right" width={560} title={title}>
      {inspectionId ? <DetailBody id={inspectionId} role={me?.role} onClose={onClose} /> : <CreateBody onCreated={onCreated} />}
    </Drawer>
  );
}
