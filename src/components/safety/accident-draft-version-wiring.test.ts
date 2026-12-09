import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(join(process.cwd(), "src/components/safety", name), "utf8");

describe("accident retained drafts keep their originating version", () => {
  it("fences the edit form and strips adjudication keys for non-admin roles", () => {
    const source = read("accident-form.tsx");
    expect(source).toContain("useVersionedDraft(accident?.version ?? 0, serverValues)");
    expect(source).toContain("expectedVersion: draft.expectedVersion");
    expect(source).toContain("stripAdjudication(");
    expect(source).not.toMatch(/expectedVersion:\s*accident\.version/);
  });

  it("prefills a load-deep-linked create form from the resolved load", () => {
    const source = read("accident-form.tsx");
    expect(source).toContain("loads.find((load) => load.id === initialLoadId)");
    expect(source).toContain("driverId: initialLoad?.driverId ?? null");
    expect(source).toContain("truckId: initialLoad?.truckId ?? null");
    expect(source).toContain("trailerId: initialLoad?.trailerId ?? null");
    expect(source).toContain("tripId: initialLoad?.tripId ?? null");
  });

  it("retains one create request id across ambiguous failure, edit and retry", () => {
    const source = read("accident-form.tsx");
    expect(source).toContain("const [createRequestId, setCreateRequestId] = React.useState");
    expect(source).not.toContain("if (!accident) setCreateRequestId(globalThis.crypto.randomUUID())");
    expect(source).toContain("requestId: createRequestId");
    const success = source.slice(source.indexOf("onSuccess: ({ accident: created })"));
    expect(success).toContain("setCreateRequestId(globalThis.crypto.randomUUID())");
  });

  it("does not submit the accident while Enter commits its date picker", () => {
    const source = read("accident-form.tsx");
    expect(source).toContain('event.key === "Enter"');
    expect(source).toContain('.closest(".ant-picker")');
    expect(source).toContain("event.preventDefault()");
  });

  it("records explicit regulatory scope facts and never treats unknown as no", () => {
    const form = read("accident-form.tsx");
    const triage = read("accident-test-triage.tsx");
    expect(form).toContain("driverReceivedMovingTrafficCitationWithin32Hours");
    expect(form).toContain(
      "The involved CMV driver received a State/local moving-traffic citation arising from the accident within 32 hours"
    );
    expect(form).not.toContain("movingTrafficCitationWithin32Hours");
    expect(form).toContain("operatedOnPublicRoadInCommerce");
    expect(form).toContain("part382CoveredAndSafetySensitive");
    expect(form).toContain("excludedActivityOnly");
    expect(triage).toContain('<SelectItem value="unknown">Needs review</SelectItem>');
    expect(triage).toContain("unknown is never treated as a federal 'not required' decision");
    expect(triage).toContain("Controlled-substances test required");
  });

  it("makes stored subject provenance explicit when an existing load changes", () => {
    const source = read("accident-form.tsx");
    expect(source).toContain("Refresh linked subjects from this load?");
    expect(source).toContain("Refresh linked subjects from this trip?");
    expect(source).toContain('confirmLabel: "Refresh subjects"');
    expect(source).toContain('cancelLabel: "Keep current subjects"');
    expect(source).toContain("if (accident && !refreshStoredSubjects)");
  });

  it("captures the police-report version when the file picker opens", () => {
    const source = read("accident-detail-drawer.tsx");
    expect(source).toContain("setPickerVersion(accident.version)");
    expect(source).toContain("setFileSelection(null)");
    expect(source).toContain('event.currentTarget.value = ""');
    expect(source).toContain("expectedVersion: pickerVersion ?? accident.version");
    expect(source).toContain("upload.mutate(fileSelection)");
  });

  it("renders every accident-specific report attachment, not only the latest pointer", () => {
    const source = read("accident-detail-drawer.tsx");
    expect(source).toContain("accident.policeReports.map");
    expect(source).toContain("complianceVersionDownloadUrl(report.versionId)");
    expect(source).toContain('aria-label="Accident report attachments"');
  });

  it("captures archive/restore version before the confirmation wait", () => {
    const source = read("accident-detail-drawer.tsx");
    const action = source.slice(source.indexOf("const setArchived"));
    expect(action.indexOf("const expectedVersion = accident.version")).toBeLessThan(
      action.indexOf("await confirm")
    );
    expect(action).toContain("archive.mutate({ expectedVersion, archived })");
  });

  it("advances the open detail CAS version from the seed response before another edit", () => {
    const source = read("accident-detail-drawer.tsx");
    expect(source).toContain("queryClient.setQueryData<AccidentResponse>(accidentKey(id)");
    expect(source).toContain("version: result.accident.version");
  });

  it("remounts id-scoped drawer state when the selected accident changes", () => {
    const source = read("accident-detail-drawer.tsx");
    expect(source).toContain("<DetailBody key={accidentId} id={accidentId} />");
  });

  it("blocks seed, upload and archive while the edit draft is unsaved", () => {
    const form = read("accident-form.tsx");
    const detail = read("accident-detail-drawer.tsx");

    expect(form).toContain("onInteractionLockChange?.(draft.dirty || busy)");
    expect(detail).toContain("onInteractionLockChange={setEditInteractionLocked}");
    expect(detail).toContain("Save or discard register edits");
    expect(detail.match(/disabled=\{editInteractionLocked\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(detail).toContain("disabled={!fileSelection || editInteractionLocked}");
  });

  it("mirrors adjudication permissions and renders mutation refusals inline", () => {
    const form = read("accident-form.tsx");
    const detail = read("accident-detail-drawer.tsx");

    expect(form).toContain('PREVENTABILITY_LABELS[value] })), !canAdjudicate)');
    expect(form).toContain('role="alert"');
    expect(detail).toContain("upload.error.message");
    expect(detail).toContain("seed.error.message");
    expect(detail).toContain("archive.error.message");
  });
});
