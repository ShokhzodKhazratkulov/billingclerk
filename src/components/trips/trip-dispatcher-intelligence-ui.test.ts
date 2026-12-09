import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

describe("Trip dispatcher intelligence UI contracts", () => {
  it("keeps paid opportunity work bound to an explicit reviewed Trip version", () => {
    const finder = source("./trip-opportunity-panel.tsx");
    expect(finder).toContain("requestedVersion");
    expect(finder).toContain("const currentRequest = hasRequested && requestedVersion === tripVersion;");
    expect(finder).toContain("const currentReview = currentRequest && !query.isStale;");
    expect(finder).toContain("The Trip plan changed after these matches were calculated.");
    expect(finder).toContain("Trip facts changed after these matches were calculated.");
    expect(finder).toContain("!currentReview || accept.isPending");
  });

  it("keeps Auto-find manageable outside Planning and gates stale alerts", () => {
    const panel = source("./trip-opportunity-watch-panel.tsx");
    expect(panel).toContain("canManage");
    expect(panel).toContain("canConfigure");
    expect(panel).toContain("Auto-find paused when planning ended");
    expect(panel).toContain("Due after ${nextCheck(watch.nextRunAt)}");
    expect(panel).not.toContain("Next check ${nextCheck(watch.nextRunAt)}");
    expect(panel).toContain('alert.reviewState !== "current"');
    expect(panel).toContain('case "verification_deferred": return "Open this Trip to recheck the fit";');
    expect(panel).toContain("useViewTripOpportunityAlert");
    expect(panel).toContain("Mark reviewed");
    expect(panel).toContain("alertsQuery.data?.truncated");
  });

  it("requires explicit consent before committing without road analysis", () => {
    const workspace = source("./trip-scenario-workspace.tsx");
    expect(workspace).toContain("tripScenarioCommitRoadState");
    expect(workspace).toContain("buildWithoutRoadConfirmed");
    expect(workspace).toContain("routedScenario.isFetching");
    expect(workspace).toContain("I understand and want to build without road analysis");
    expect(workspace).toContain("[content-visibility:auto]");
    expect(workspace).not.toContain("<label className={`grid min-h-20");
  });

  it("keeps speculative-only comparisons out of the booked-route override path", () => {
    const workspace = source("./trip-scenario-workspace.tsx");
    expect(workspace).toContain("Create a real Planning Trip from this candidate-only scenario.");
    expect(workspace).toContain("Create Trip plan with ${candidates.length} candidate");
    expect(workspace).not.toContain("Add or create at least 1 booked load before building a Trip.");
  });

  it("commits booked freight while attaching versioned speculative planning records", () => {
    const workspace = source("./trip-scenario-workspace.tsx");
    expect(workspace).toContain("preview.bookedCommitFingerprint");
    expect(workspace).toContain("routedScenario.data?.baseline");
    expect(workspace).toContain("preview?.bookedCommit.capacity");
    expect(workspace).toContain("candidateSelections");
    expect(workspace).toContain("Candidates stay outside Billing and execution until promoted or dismissed.");
    expect(workspace).not.toContain("candidateBlocked");
    expect(workspace).not.toContain("Create or remove");
  });

  it("preserves a sandbox while a candidate is promoted through New Load", () => {
    const drawer = source("./trip-builder-drawer.tsx");
    const ingestion = source("../ingestion-sidebar.tsx");
    expect(drawer).toContain("setPendingPromotionId(candidate.candidateId)");
    expect(drawer).toContain("NEW_LOAD_CREATED_EVENT");
    expect(drawer).toContain("NEW_LOAD_CANCELLED_EVENT");
    expect(drawer).toContain("promotedCandidateId={promotedCandidateId}");
    expect(drawer).toContain("zIndex={90}");
    expect(ingestion).toContain("announceNewLoadCreated(load.id)");
    expect(ingestion).toContain("announceNewLoadCancelled()");
    expect(drawer).toContain("Discard this Trip sandbox?");
    expect(drawer).toContain("onDirtyChange={setScenarioDirty}");
    expect(drawer).toContain("if (scenarioDirty && !builtTripId)");
  });

  it("keeps speculative freight durable, versioned, and reachable after Trip creation", () => {
    const workspace = source("./trip-scenario-workspace.tsx");
    const shelf = source("./trip-planning-candidate-shelf.tsx");
    const modal = source("./trip-candidate-modal.tsx");
    const canvas = source("./trip-builder-canvas.tsx");
    expect(workspace).toContain('scope: "unassigned"');
    expect(workspace).toContain("scenarioCandidate ? [scenarioCandidate] : []");
    expect(workspace).toContain("expectedVersion: version");
    expect(modal).toContain("This planning record survives closing the Trip builder");
    expect(shelf).toContain('action: "update"');
    expect(shelf).toContain('action: "dismiss"');
    expect(shelf).toContain("expectedVersion: candidate.version");
    expect(modal).not.toContain("candidateId: globalThis.crypto.randomUUID()");
    expect(canvas).toContain('scope: "trip"');
    expect(canvas).toContain("addPromotedLoad");
    expect(canvas).toContain("Retry add to Trip");
  });

  it("makes an unscheduled Planning Trip editable instead of dead-ending", () => {
    const create = source("./trip-empty-plan-form.tsx");
    const editor = source("./trip-plan-editor.tsx");
    const canvas = source("./trip-builder-canvas.tsx");
    expect(create).toContain('{ value: "later", label: "Schedule later" }');
    expect(editor).toContain("useUpdateTripPlan");
    expect(editor).toContain('startAnchor: anchorMutation(startAction, startSelection)');
    expect(editor).toContain('endAnchor: anchorMutation(endAction, endSelection)');
    expect(editor).toContain("Save plan details");
    expect(canvas).toContain("<TripPlanEditor trip={trip} />");
  });

  it("keeps Trip workspaces edge-aligned on phones and defers deep-link portals until hydration", () => {
    const builder = source("./trip-builder-drawer.tsx");
    const detail = source("./trip-detail-drawer.tsx");
    expect(builder).toContain('size="min(1420px, 100vw)"');
    expect(detail).toContain('size="min(1040px, 100vw)"');
    expect(detail).toContain("React.useSyncExternalStore(emptySubscribe, () => true, () => false)");
    expect(detail).toContain("open={mounted && Boolean(tripId)}");
  });

  it("exposes route selection and candidate validation to assistive technology", () => {
    const map = source("./trip-route-map.tsx");
    const route = source("./trip-scenario-route-preview.tsx");
    const candidate = source("./trip-candidate-modal.tsx");
    const place = source("./trip-place-search-field.tsx");
    expect(map).toContain('selected.element.setAttribute("aria-pressed", "true")');
    expect(map).toContain("motion-reduce:transition-none");
    expect(route).toContain("aria-pressed={selectedPointId === point.id}");
    expect(candidate).toContain("onSubmit={(event)");
    expect(candidate).toContain('form={formId} size="lg" isLoading={saving}');
    expect(candidate).toContain('candidate ? "Save changes" : "Save candidate"');
    expect(candidate).toContain("globalThis.document.getElementById(invalidId)?.focus()");
    expect(candidate).toContain('aria-describedby={grossError ? "trip-candidate-gross-error"');
    expect(candidate).toContain("showRequiredError={submitted}");
    expect(candidate).toContain("centered");
    expect(candidate).toContain("mask={{ closable: !saving }}");
    expect(candidate).not.toContain("maskClosable");
    // D-2026-0824-3 geometry now lives in ONE shared object; the modal must
    // consume it, and that object still carries the whole expression.
    const dialogStyles = source("./trip-drawer-styles.ts");
    expect(candidate).toContain("styles={tripDialogModalStyles}");
    expect(dialogStyles).toContain('maxHeight: "calc(100svh');
    expect(dialogStyles).toContain('overflowY: "auto"');
    expect(dialogStyles).toContain('paddingBottom: "env(safe-area-inset-bottom)"');
    expect(place).toContain("retrieve.reset()");
    expect(place).toContain("disabled={retrieve.isPending}");
    expect(place).toContain('role="alert"');
  });

  it("answers every candidate submit with a visible reason instead of a silent return", () => {
    const modal = source("./trip-candidate-modal.tsx");
    const place = source("./trip-place-search-field.tsx");
    // One authority decides saveability, and the modal renders its issues.
    expect(modal).toContain("evaluateTripCandidateForm");
    expect(modal).toContain("const invalidId = evaluation.issues[0].field;");
    expect(modal).toContain('id="trip-candidate-form-error" role="alert"');
    expect(modal).toContain("{issues.map((issue) => <li key={issue.field}>{issue.message}</li>)}");
    for (const field of ["label", "reference", "gross", "vehicles", "notes"]) {
      expect(modal).toContain(`id="trip-candidate-${field}-error" role="alert"`);
    }
    expect(modal).toContain('issueMessage={issueFor("trip-candidate-pickup")}');
    expect(modal).toContain('issueMessage={issueFor("trip-candidate-delivery")}');
    // The superseded silent predicate must not come back.
    expect(modal).not.toContain("const canSave =");
    expect(modal).not.toContain("locationsPermanent");
    // A selected-but-temporary place renders an error, not only a hint.
    expect(place).toContain("issueMessage");
    expect(place).toContain("const errorMessage = queryError?.message ?? issueMessage ??");
    expect(place.indexOf("{errorMessage ? (")).toBeLessThan(place.indexOf(") : value ? ("));
  });

  it("keeps an editable, versioned affordance on every saved bench candidate", () => {
    const shelf = source("./trip-planning-candidate-shelf.tsx");
    // D-2026-0825-7: the edit affordance must be a VISIBLY LABELLED action.
    // An icon-only pencil read as "no edit affordance" to a live operator, so
    // the label is pinned here as well as the accessible name.
    expect(shelf).toContain("<PencilSimple /> Edit</Button>");
    expect(shelf).not.toContain('size="icon-xs" variant="ghost" aria-label={`Edit ${candidate.label}`}');
    // The labelled action shares the row with an icon action, so the row wraps
    // instead of squeezing the candidate summary at drawer width.
    // px-5 is the codified Trip builder-column inset (see trip-drawer-styles).
    expect(shelf).toContain('<div className="flex flex-wrap items-start gap-3 px-5 py-3">');
    expect(shelf).toContain("aria-label={`Edit ${candidate.label}`}");
    expect(shelf).toContain("onClick={() => { setEditing(candidate); setModalOpen(true); }}");
    expect(shelf).toContain("candidate={editing}");
    expect(shelf).toContain("expectedVersion: editing.version");
    expect(shelf).toContain("requestId: requestId()");
    expect(shelf).toContain("useMutateTripPlanningCandidate");
  });

  it("keeps Mapbox attribution beside every off-map provider surface", () => {
    const disclosure = source("./mapbox-service-disclosure.tsx");
    const routePanel = source("./trip-route-panel.tsx");
    const scenario = source("./trip-scenario-route-preview.tsx");
    const opportunity = source("./trip-opportunity-panel.tsx");
    const watch = source("./trip-opportunity-watch-panel.tsx");
    const place = source("./trip-place-search-field.tsx");
    expect(disclosure).toContain('service: "Directions" | "Search"');
    expect(disclosure).toContain("{service} powered by Mapbox");
    expect(disclosure).toContain("follow road signs, restrictions, current conditions, and traffic laws");
    for (const consumer of [routePanel, scenario, opportunity, watch]) {
      expect(consumer).toContain('<MapboxServiceDisclosure service="Directions"');
    }
    expect(place).toContain('<MapboxServiceDisclosure');
    expect(place).toContain('providerAttribution={suggestions.data?.attribution}');
    expect(place).toContain("providerAttribution={selectedAttribution}");
    expect(place).toContain("popupRender={(menu)");
  });

  it("uses the installed Ant 6 modal backdrop contract", () => {
    const editor = source("./trip-plan-editor.tsx");
    expect(editor).toContain("mask={{ closable: !update.isPending }}");
    expect(editor).not.toContain("maskClosable");
  });
});
