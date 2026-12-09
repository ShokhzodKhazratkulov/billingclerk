"use client";
import { useId, useState } from "react";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { Card } from "@/components/kit/card";
import { Textarea } from "@/components/kit/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { LoadDocumentsSection } from "@/components/load-documents";
import { useLoadDocuments, loadDocumentDownloadHref } from "@/lib/hooks/use-load-documents";
import { useReviewExternalDocument } from "@/lib/hooks/use-external-inspections";
import { EXTERNAL_DOCUMENT_CODES } from "@/lib/external-inspection/evidence";
import { INVOICE_DOC_LABELS } from "@/lib/invoice-gate";
import type { ExternalInspectionTask } from "@/lib/external-inspection/contract";

export function ExternalInspectionDocumentReview({ task, canReview }: { task: ExternalInspectionTask; canReview: boolean }) {
  const query = useLoadDocuments(task.loadId);
  const mutation = useReviewExternalDocument();
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [codes, setCodes] = useState<(typeof EXTERNAL_DOCUMENT_CODES)[number][]>([]);
  const [phases, setPhases] = useState<("Pickup" | "Delivery")[]>([]);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState<{ subject: string; payload: Parameters<typeof mutation.mutate>[0] } | null>(null);
  const prefix = useId();
  const documents = query.data?.filter((document) => document.kind === "evidence") ?? [];
  const document = documents.find((item) => item.id === documentId);
  // A checkbox records approval of the exact subject the reviewer saw. Re-rendering
  // after a query refresh must not silently attach that approval to a new VIN/policy.
  const subject = JSON.stringify({ loadId: task.loadId, document: document ?? null,
    policy: task.policy, vehicleIds: [...task.documentVehicleIds].sort(),
    vehicleIdentities: [...task.documentVehicleIdentities].sort((a, b) => a.id.localeCompare(b.id)),
    phases: [...phases].sort(), codes: [...codes].sort(), reason: reason.trim() });
  const confirmed = Boolean(document && confirmation?.subject === subject);
  return <Card className="gap-4 p-5">
    <h3 className="text-sm font-semibold">External BOL and proof of delivery</h3>
    <p className="text-xs leading-5 text-muted-foreground">Attach the actual broker documents, then verify their vehicle and signature coverage. A driver&apos;s answer alone cannot satisfy invoice document requirements.</p>
    <LoadDocumentsSection loadId={task.loadId} canAttach={canReview} />
    {query.isError ? <p role="alert" className="text-sm text-danger">Documents could not load. {query.error.message}</p> : null}
    {canReview ? <>
      <label htmlFor={`${prefix}-document`} className="text-xs font-medium">Document to review</label>
      <Select value={documentId ?? undefined} onValueChange={(value) => { setDocumentId(value); setConfirmation(null); setCodes([]); setPhases([]); }}>
        <SelectTrigger id={`${prefix}-document`}><SelectValue placeholder="Choose an attached broker document" /></SelectTrigger>
        <SelectContent>{documents.map((document) => <SelectItem key={document.id} value={document.id}>{document.filename ?? "Attached evidence"}</SelectItem>)}</SelectContent>
      </Select>
      {documentId ? <a className="text-sm text-primary underline" href={loadDocumentDownloadHref(task.loadId, documentId)} target="_blank" rel="noopener noreferrer">Open the selected document</a> : null}
      <fieldset className="space-y-2"><legend className="mb-2 text-xs font-medium">Phases shown in the document</legend>
        {(["Pickup", "Delivery"] as const).map((phase) => <Checkbox key={phase} checked={phases.includes(phase)} onCheckedChange={(checked) => setPhases((current) => checked ? [...current, phase] : current.filter((value) => value !== phase))}>{phase}</Checkbox>)}
      </fieldset>
      <fieldset className="space-y-2"><legend className="mb-2 text-xs font-medium">What does the file substantiate?</legend>
        {EXTERNAL_DOCUMENT_CODES.map((code) => <Checkbox key={code} checked={codes.includes(code)} onCheckedChange={(checked) => setCodes((current) => checked ? [...current, code] : current.filter((value) => value !== code))}>{INVOICE_DOC_LABELS[code]}</Checkbox>)}
      </fieldset>
      <label htmlFor={`${prefix}-reason`} className="text-xs font-medium">Review note</label>
      <Textarea id={`${prefix}-reason`} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} placeholder="Describe the signatures, vehicle coverage and any documented exceptions." />
      <Checkbox checked={confirmed} disabled={!document || !codes.length || !phases.length || !reason.trim()} onCheckedChange={(checked) => {
        if (checked !== true || !document) { setConfirmation(null); return; }
        setConfirmation({ subject, payload: { documentId: document.id, loadId: task.loadId, providerId: task.policy.providerId,
          vehicleIds: [...task.documentVehicleIds], vehicleIdentities: task.documentVehicleIdentities.map((vehicle) => ({ ...vehicle })),
          phases: [...phases], codes: [...codes], reason: reason.trim() } });
      }}>I reviewed this file and confirmed it covers the selected phases and all {task.documentVehicleIdentities.length} listed vehicle identities.</Checkbox>
      {confirmation && !confirmed ? <p role="status" className="text-xs text-muted-foreground">The review details changed. Check the document and vehicle coverage again before confirming.</p> : null}
      <ul className="text-xs text-muted-foreground">{task.documentVehicleIdentities.map((vehicle) => <li key={vehicle.id}>{vehicle.vin ? `VIN ${vehicle.vin}` : "Vehicle without a VIN — verify the document against the order"}</li>)}</ul>
      <Button disabled={!documentId || !codes.length || !phases.length || !reason.trim() || !confirmed || mutation.isPending} onClick={() => {
        if (confirmed && confirmation && documentId && codes.length && phases.length && reason.trim()) {
          mutation.mutate(confirmation.payload);
        }
      }}>{mutation.isPending ? "Saving review…" : "Verify document coverage"}</Button>
      {mutation.isError ? <p role="alert" className="text-sm text-danger">{mutation.error.message}</p> : null}
      {mutation.isSuccess ? <p role="status" className="text-sm text-muted-foreground">Document coverage verified and recorded for invoicing.</p> : null}
    </> : null}
  </Card>;
}
