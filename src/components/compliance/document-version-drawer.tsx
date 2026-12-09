"use client";

/**
 * FND-1 — one compliance slot's history + write form, opened from a
 * DocumentSlotsTable row. Handles three states: no slot yet (docId null —
 * the form creates one), an existing ACTIVE slot (history list + a
 * new-version form that supersedes the current one, per write.ts), and an
 * ARCHIVED slot (L4-F4/G1 — history only, read-only, with a Restore action
 * for admins; never a write form).
 *
 * The consent gate (C-2) is enforced server-side by write.ts; a 422 with
 * code "missing-consent" surfaces here as a toast naming the required
 * agreement — never a silently disabled button (a disabled button is
 * bypassed by anyone who can curl the route).
 */
import { useState } from "react";
import { Drawer } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { DatePicker } from "@/components/kit/date-picker";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { Input } from "@/components/kit/input";
import { ArrowCounterClockwise, DownloadSimple, Paperclip, Warning } from "@/components/kit/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { CDL_CLASSES, CDL_ENDORSEMENTS, complianceSpec } from "@/lib/compliance/catalog";
import { complianceRefusalMessage } from "@/lib/compliance-ui";
import { formatDateUTC } from "@/lib/date-utils";
import { canArchiveComplianceSlot } from "@/lib/driver-permissions";
import {
  complianceVersionDownloadUrl,
  useArchiveComplianceSlot,
  useComplianceVersions,
  useCreateComplianceVersion,
  useRestoreComplianceSlot,
  useUploadComplianceVersion,
  type ComplianceSubject,
  type ComplianceVersion,
  type ComplianceWriteFields,
} from "@/lib/hooks/use-compliance-docs";
import { useMe } from "@/lib/hooks/use-me";

const EMPTY_FORM: ComplianceWriteFields & { file: File | null } = {
  issuedOn: "",
  expiresOn: "",
  signedOn: "",
  documentNumber: "",
  issuingAuthority: "",
  cdlClass: undefined,
  cdlEndorsements: [],
  notes: "",
  file: null,
};

/** D2/L4-F3: one muted meta line per version, surfacing the seven fields the
 *  write form edits but the History list previously never displayed. Every
 *  segment is conditional — an empty version (metadata-only, no CDL fields)
 *  still renders cleanly with just "Added <date>". */
function versionMetaLine(version: ComplianceVersion): string {
  const segments: string[] = [];
  if (version.issuedOn) segments.push(`Issued ${formatDateUTC(version.issuedOn)}`);
  if (version.documentNumber) segments.push(`#${version.documentNumber}`);
  if (version.issuingAuthority) segments.push(version.issuingAuthority);
  if (version.cdlClass) {
    segments.push(`Class ${version.cdlClass}${version.cdlEndorsements.length ? ` ${version.cdlEndorsements.join(" ")}` : ""}`);
  }
  segments.push(`Added ${formatDateUTC(version.createdAt)}`);
  if (version.recordedByEmail) segments.push(`Recorded by ${version.recordedByEmail}`);
  return segments.join(" · ");
}

export function DocumentVersionDrawer({
  subject,
  category,
  docId,
  archived = false,
  canManage,
  open,
  onClose,
}: {
  subject: ComplianceSubject;
  category: string;
  docId: string | null;
  /** L4-F4/G1: true for the slots table's collapsed "Archived <date>" row —
   *  the drawer never offers a write form for one, only history + Restore. */
  archived?: boolean;
  canManage: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const spec = complianceSpec(subject.type, category);
  const { data: me } = useMe();
  const canArchive = canArchiveComplianceSlot(me?.role);
  const confirm = useConfirm();
  // No reset-on-prop-change effect: the parent (DocumentSlotsTable) mounts
  // this with `key={category}` so a different row's click fully remounts the
  // component and this initial state is only ever read once per category.
  const [currentDocId, setCurrentDocId] = useState(docId);
  const [form, setForm] = useState(EMPTY_FORM);

  const { data: history } = useComplianceVersions(currentDocId);
  // Read the STRUCTURED error (RequestJsonError.code/.detail) — never
  // re-parse .message as JSON (docs/DEFECT_LOG.md C-27, D-2026-0829-1:
  // .message is already reduced to the bare code string, so JSON.parse on it
  // always threw and every refusal silently fell back to the raw code).
  const onWriteError = (error: Error) => {
    toast.error(complianceRefusalMessage(error));
  };
  const createVersion = useCreateComplianceVersion(subject, {
    onSuccess: (result) => {
      setCurrentDocId(result.doc.id);
      setForm(EMPTY_FORM);
      toast.success("Recorded");
    },
    onError: onWriteError,
  });
  const uploadVersion = useUploadComplianceVersion(subject, {
    onSuccess: (result) => {
      setCurrentDocId(result.doc.id);
      setForm(EMPTY_FORM);
      toast.success("Uploaded");
    },
    onError: onWriteError,
  });
  const archiveSlot = useArchiveComplianceSlot(subject, {
    onSuccess: () => {
      toast.success("Archived");
      onClose();
    },
  });
  const restoreSlot = useRestoreComplianceSlot(subject, {
    onSuccess: () => {
      toast.success("Restored");
      onClose();
    },
    onError: onWriteError,
  });

  if (!spec) return null;
  const busy = createVersion.isPending || uploadVersion.isPending;
  const isCdl = category === "CDL";
  const isAgreement = spec.docClass === "Agreement";
  // D3/L4-F2: an Agreement with no signed date cannot satisfy write.ts's
  // STEP 1 (signature-required) or the drawer badge (dq-status.ts) — never
  // let the operator submit one the server is guaranteed to refuse.
  const missingSignature = isAgreement && !form.signedOn;

  const handleSave = () => {
    const fields: ComplianceWriteFields = {
      issuedOn: form.issuedOn || undefined,
      expiresOn: form.expiresOn || undefined,
      signedOn: form.signedOn || undefined,
      documentNumber: form.documentNumber || undefined,
      issuingAuthority: form.issuingAuthority || undefined,
      cdlClass: isCdl ? form.cdlClass || undefined : undefined,
      cdlEndorsements: isCdl ? form.cdlEndorsements : undefined,
      notes: form.notes || undefined,
    };
    if (form.file) {
      uploadVersion.mutate({ file: form.file, category, fields });
    } else {
      createVersion.mutate({ category, fields });
    }
  };

  const handleArchive = async () => {
    if (!currentDocId) return;
    if (
      !(await confirm({
        title: "Archive this category?",
        body: "Frees the category slot; the version history is kept for the retention record.",
        confirmLabel: "Archive",
      }))
    )
      return;
    archiveSlot.mutate(currentDocId);
  };

  const handleRestore = async () => {
    if (!currentDocId) return;
    if (
      !(await confirm({
        title: "Restore this category?",
        body: "Makes the category slot and its history reachable again.",
        confirmLabel: "Restore",
      }))
    )
      return;
    restoreSlot.mutate(currentDocId);
  };

  const toggleEndorsement = (code: string) => {
    setForm((f) => ({
      ...f,
      cdlEndorsements: f.cdlEndorsements?.includes(code)
        ? f.cdlEndorsements.filter((c) => c !== code)
        : [...(f.cdlEndorsements ?? []), code],
    }));
  };

  return (
    <Drawer open={open} onClose={onClose} placement="right" width={440} title={spec.label}>
      <div className="space-y-6">
        {history?.versions && history.versions.length > 0 && (
          <section className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              History
            </h4>
            <ul className="space-y-2">
              {history.versions.map((version) => {
                // R2-9/test-honesty F6: badge by comparing this version's id
                // to doc-current.ts's OWN answer (history.doc.currentVersion),
                // never by re-reading version.supersededAt in a second file —
                // that was exactly the C-17 pattern this guard exists to
                // forbid (the exclusion this replaces said so itself).
                const isCurrent = version.id === history.doc.currentVersion?.id;
                return (
                <li key={version.id} className="rounded-lg border border-border p-2.5 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={isCurrent ? "success" : "neutral"}>
                      {isCurrent
                        ? "Current"
                        : version.supersededOn
                          ? `Superseded ${formatDateUTC(version.supersededOn)}`
                          : "Superseded"}
                    </Badge>
                    {version.fileKey && (
                      <Button
                        href={complianceVersionDownloadUrl(version.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="ghost"
                        size="sm"
                      >
                        <DownloadSimple weight="light" /> {version.filename ?? "Download"}
                      </Button>
                    )}
                  </div>
                  <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
                    {version.fileKey && <Paperclip weight="light" aria-hidden />}
                    {version.expiresOn
                      ? `Expires ${formatDateUTC(version.expiresOn)}`
                      : version.signedOn
                        ? `Signed ${formatDateUTC(version.signedOn)}`
                        : "No date on file"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">{versionMetaLine(version)}</p>
                  {version.notes && <p className="mt-1 text-xs">{version.notes}</p>}
                </li>
                );
              })}
            </ul>
          </section>
        )}

        {archived ? (
          <section className="space-y-3">
            <p className="text-xs font-medium text-muted-foreground">
              Archived — the version history above is kept for the retention record.
            </p>
            {canArchive && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleRestore()}
                disabled={restoreSlot.isPending}
              >
                <ArrowCounterClockwise weight="light" /> Restore category
              </Button>
            )}
          </section>
        ) : canManage ? (
          <section className="space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Record a new version
            </h4>
            {spec.docClass === "Document" ? (
              <Field>
                <FieldLabel>Expiration date</FieldLabel>
                <DatePicker
                  value={form.expiresOn || undefined}
                  onChange={(v) => setForm((f) => ({ ...f, expiresOn: v ?? "" }))}
                  ariaLabel="Expiration date"
                />
              </Field>
            ) : spec.docClass === "Agreement" ? (
              <Field>
                <FieldLabel>Signed date{isAgreement ? " (required)" : ""}</FieldLabel>
                <DatePicker
                  value={form.signedOn || undefined}
                  onChange={(v) => setForm((f) => ({ ...f, signedOn: v ?? "" }))}
                  ariaLabel="Signed date"
                />
                {missingSignature && (
                  <p className="text-xs text-muted-foreground">
                    A signed date is required before this agreement can be saved.
                  </p>
                )}
              </Field>
            ) : (
              // Filing (§0.3/D-1): a lease, a title, an MC certificate — NEITHER
              // date is required, both stay legal (write.ts's Filing branch
              // never refuses on either). "Issued / filed on" replaces the
              // generic "Issued date" field below for this class so there is
              // one date-of-record field, not two.
              <>
                <Field>
                  <FieldLabel>Issued / filed on</FieldLabel>
                  <DatePicker
                    value={form.issuedOn || undefined}
                    onChange={(v) => setForm((f) => ({ ...f, issuedOn: v ?? "" }))}
                    ariaLabel="Issued / filed on"
                  />
                </Field>
                <Field>
                  <FieldLabel>Expires on (optional)</FieldLabel>
                  <DatePicker
                    value={form.expiresOn || undefined}
                    onChange={(v) => setForm((f) => ({ ...f, expiresOn: v ?? "" }))}
                    ariaLabel="Expires on (optional)"
                  />
                </Field>
              </>
            )}
            {spec.docClass !== "Filing" && (
              <Field>
                <FieldLabel>Issued date</FieldLabel>
                <DatePicker
                  value={form.issuedOn || undefined}
                  onChange={(v) => setForm((f) => ({ ...f, issuedOn: v ?? "" }))}
                  ariaLabel="Issued date"
                />
              </Field>
            )}
            <Field>
              <FieldLabel>Document / order number</FieldLabel>
              <FieldControl>
                <Input
                  value={form.documentNumber ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, documentNumber: e.target.value }))}
                />
              </FieldControl>
            </Field>
            <Field>
              <FieldLabel>Issuing authority</FieldLabel>
              <FieldControl>
                <Input
                  value={form.issuingAuthority ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, issuingAuthority: e.target.value }))}
                />
              </FieldControl>
            </Field>
            {isCdl && (
              <>
                <Field>
                  <FieldLabel>CDL class</FieldLabel>
                  <Select
                    value={form.cdlClass ?? ""}
                    onValueChange={(v) => setForm((f) => ({ ...f, cdlClass: v }))}
                  >
                    <FieldControl>
                      <SelectTrigger aria-label="CDL class">
                        <SelectValue placeholder="Select class" />
                      </SelectTrigger>
                    </FieldControl>
                    <SelectContent>
                      {CDL_CLASSES.map((cls) => (
                        <SelectItem key={cls} value={cls}>
                          {cls}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>Endorsements</FieldLabel>
                  <div className="flex flex-wrap gap-1.5">
                    {CDL_ENDORSEMENTS.map((code) => (
                      <Button
                        key={code}
                        type="button"
                        size="sm"
                        variant={form.cdlEndorsements?.includes(code) ? "default" : "outline"}
                        onClick={() => toggleEndorsement(code)}
                        aria-pressed={form.cdlEndorsements?.includes(code)}
                        className="h-auto px-2 py-1 text-xs"
                      >
                        {code}
                      </Button>
                    ))}
                  </div>
                </Field>
              </>
            )}
            <Field>
              <FieldLabel>File</FieldLabel>
              <FieldControl>
                <Input
                  type="file"
                  aria-label="Version file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,application/pdf,image/png,image/jpeg,image/webp,image/heic"
                  disabled={busy}
                  onChange={(e) => setForm((f) => ({ ...f, file: e.target.files?.[0] ?? null }))}
                />
              </FieldControl>
            </Field>
            <Field>
              <FieldLabel>Notes</FieldLabel>
              <FieldControl>
                <Textarea
                  rows={2}
                  value={form.notes ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                />
              </FieldControl>
            </Field>
            <div className="flex items-center justify-between gap-2">
              {currentDocId && canArchive ? (
                <Button variant="ghost" size="sm" className="text-danger" onClick={() => void handleArchive()}>
                  <Warning weight="light" /> Archive category
                </Button>
              ) : (
                <span />
              )}
              <Button size="sm" onClick={handleSave} disabled={busy || missingSignature}>
                Save version
              </Button>
            </div>
          </section>
        ) : (
          <p className="text-xs font-medium text-muted-foreground">Read-only</p>
        )}
      </div>
    </Drawer>
  );
}
