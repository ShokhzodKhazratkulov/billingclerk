"use client";

/**
 * Load detail DRAWER (P-DISPATCH.1.1) — replaces the old expand-to-a-hero-card +
 * map "dossier". A dispatcher wants to scan + edit fields fast, not admire a load.
 * Fields open explicit Save/Cancel editors; assignment and operational actions
 * retain their own immediate persistence. No map centrepiece.
 *
 * Editing goes through useUpdateLoad (PATCH /api/loads → loadUpdateSchema), the
 * same governed path the table's inline actions use. Money is DOLLARS in the form;
 * the API converts to cents at its boundary.
 */
import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Drawer } from "antd";
import { Plus, Trash as Trash2, Phone, MapPin, IdentificationCard, Warning, Copy } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { formatUSD, toDollars } from "@/lib/money";
import { rpmCents } from "@/lib/cockpit-engine";
import {
  useUpdateLoad,
  useDeleteLoad,
  useDrivers,
  type Load,
  type UpdateLoadInput,
} from "@/lib/hooks/use-loads";
import { useConfirm } from "@/components/kit/confirm";
import { StatusDot } from "@/components/kit/status-dot";
import { KitButton } from "@/components/kit/button";
import { CopyButton } from "@/components/kit/copy-button";
import { loadStatusVariant, loadStatusLabel } from "@/lib/status-colors";
import { DriverAssign, StatusChange } from "@/components/dispatch-inline";
import { LoadDocumentsSection } from "@/components/load-documents";
import { toast } from "@/components/kit/toast";
import { LoadReviewAlert } from "@/components/load-review-alert";
import { LoadDelayControl } from "@/components/load-delay-control";
import { useMe } from "@/lib/hooks/use-me";
import { canMarkPaidRole } from "@/lib/mark-paid-eligibility";
import { PaymentPostDialog } from "@/components/billing/payment-post-dialog";
import { PaymentHistoryPanel } from "@/components/billing/payment-history-panel";
import { AccessorialPanel } from "@/components/billing/accessorial-panel";
import { CollectionInstructionsEditor } from "@/components/collection-instructions-editor";
import { CollectionReviewPanel } from "@/components/billing/collection-review-panel";
import { FactorAssignmentPanel } from "@/components/billing/factor-assignment-panel";
import { InvoiceStatusControl } from "@/components/billing/invoice-status-control";
import { duplicateLoadPrefill } from "@/lib/duplicate-load";
import { requestNewLoad } from "@/lib/new-load-event";
import { LoadHistorySection } from "@/components/load-history-section";
import { LoadVehicleEditor } from "@/components/load-vehicle-editor";
import { OrderSplitControl } from "@/components/order-split-control";
import { EmailQuickAction } from "@/components/email/email-quick-action";
import { LoadDrawerSectionNav } from "@/components/load-drawer-section-nav";
import { LoadDrawerCheckins } from "@/components/load-drawer-checkins";
import { LoadDrawerInspections } from "@/components/load-drawer-inspections";
import {
  canCreateDispatchLoad,
  canDeleteDispatchLoad,
  canManageDispatchDelay,
  canUpdateDispatchLoad,
} from "@/lib/dispatch-week-signals";
import { allowDispatchReassignment } from "@/components/dispatch-reassignment-feedback";
import { canEditOrderVehicles } from "@/lib/p6/vehicle-contract";
import { isTripExecutedLoad } from "@/lib/trips/execution-scope";
import {
  canAttachLoadDocuments,
  canManageCustomerUpdates,
  canManageLoadInspections,
  canVoidLoadInspections,
} from "@/lib/load-drawer-permissions";
import { useLoadDrawerNavigation } from "@/components/load-drawer-navigation";
import { DateField, Field, LoadFieldDraftContext } from "@/components/load-drawer-fields";
const LoadCustomerUpdates = dynamic(() =>
  import("@/components/load-customer-updates").then(
    (module) => module.LoadCustomerUpdates
  )
);

interface LoadDrawerProps {
  load: Load | null;
  onClose: () => void;
  focusSection?: "history";
  /** The product control that opened the drawer; restored when the close state commits. */
  returnFocusTarget?: HTMLElement | null;
}

export function LoadDrawer({ load, onClose, focusSection, returnFocusTarget }: LoadDrawerProps) {
  const { data: drivers = [] } = useDrivers();
  const { data: me } = useMe();
  const update = useUpdateLoad({ onError: (e) => toast.error(e.message) });
  const del = useDeleteLoad({ onError: (e) => toast.error(e.message) });
  const confirm = useConfirm();
  const canEdit = canUpdateDispatchLoad(me?.role);
  const canCreate = canCreateDispatchLoad(me?.role);
  const canDelete = canDeleteDispatchLoad(me?.role);
  const canEditDelay = canManageDispatchDelay(me?.role);
  const canEditVehicles = canEditOrderVehicles(me?.role);
  const canAttachDocuments = canAttachLoadDocuments(me?.role);
  const canManageUpdates = canManageCustomerUpdates(me?.role);
  const canManageInspections = canManageLoadInspections(me?.role);
  const canVoidInspections = canVoidLoadInspections(me?.role);

  // Patch one field. Money/financials fields route through the financials object;
  // everything else is a top-level Load column.
  const patch = (data: Omit<UpdateLoadInput, "id" | "__undo">) => {
    if (load && canEdit) update.mutate({ id: load.id, ...data });
  };

  const commit = async (data: Omit<UpdateLoadInput, "id" | "__undo">) => {
    if (!load || !canEdit) throw new Error("You do not have permission to edit this load.");
    await update.mutateAsync({ id: load.id, ...data });
  };
  const [dirtyFields, setDirtyFields] = React.useState<Set<string>>(new Set());
  const reportDirtyField = React.useCallback((id: string, dirty: boolean) => {
    setDirtyFields((current) => { if (current.has(id) === dirty) return current; const next = new Set(current); if (dirty) next.add(id); else next.delete(id); return next; });
  }, []);
  const { requestClose, onLinkClickCapture } = useLoadDrawerNavigation({ dirty: dirtyFields.size > 0, saving: update.isPending, onClose });

  // AR-agent substrate (governed Mark-Paid pattern, mirrors billing-view.tsx):
  // flipping invoiceStatus to "Paid" REQUIRES the amount received — the server
  // 400s a bare Paid transition (C-2, enforced in PUT /api/loads). So this
  // control never writes Paid directly; it opens the canonical ledger dialog.
  const [markPaidOpen, setMarkPaidOpen] = React.useState(false);

  const onDelete = async () => {
    // In-flight guard: DELETE is not idempotent-safe against a double-fire — a
    // second click while the first is pending must be a no-op.
    if (!load || del.isPending) return;
    if (!(await confirm({ title: "Delete this load?", body: "This permanently removes the load. This cannot be undone.", confirmLabel: "Delete load" }))) return;
    del.mutate(load.id, { onSuccess: () => { toast.success("Load deleted."); onClose(); } });
  };

  const open = load !== null;
  const tripExecuted = load ? isTripExecutedLoad(load) : false;
  const operationalGross = load?.compensation?.allocationStatus === "Confirmed"
    ? load.compensation.allocatedGrossCents
    : load?.financials?.grossRate;
  const operationalProfit = load?.compensation?.allocationStatus === "Confirmed"
    ? load.compensation.netProfitCents
    : load?.financials?.netProfit;
  const rpm = load ? rpmCents(operationalGross, load.distanceMiles) : null;
  const sharedOrder = !!load?.order?.vehicles.some(
    (vehicle) => vehicle.assignedLoadId != null && vehicle.assignedLoadId !== load.id
  );

  // Ant Drawer uses a 720px inspection workspace. zIndex comes from
  // tokens.ts's Drawer.zIndexPopup:100
  // component token (no hardcoded z here — that token is the one place it's
  // set, C-3). `closable={false}` + `title={null}` so antd never renders its
  // own header slot — the custom identity/status/driver header below is kept
  // 1:1 (same content, same urgency-rail accent) as a plain div instead of
  // fighting antd's title/extra slot API for a bespoke layout.
  //
  // FOCUS (C-10 migration lens): the old Sheet intercepted Radix's default
  // "focus first focusable descendant" behavior because it landed on the
  // header's CopyButton, whose focus-opened Tooltip swallows the FIRST
  // Escape (dismissing the tooltip instead of closing the drawer — the
  // exact class of bug docs/DEFECT_LOG.md C-10 names). antd Drawer has no
  // equivalent "focus the panel, not the first child" prop, so this mirrors
  // the old fix's INTENT instead: `afterOpenChange` (antd's own
  // post-transition hook) focuses the scrollable body only when focus is
  // still on document.body. A user can interact during the opening motion;
  // in that case the delayed callback must preserve their newer focus (for
  // example, the portaled DriverAssign search) instead of stealing it and
  // dismissing the popover. Verify both Escape-close and the interaction-
  // during-motion path via E2E.
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const wasOpenRef = React.useRef(open);
  React.useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!wasOpen || open) return;

    const target = returnFocusTarget;
    if (!target) return;
    // destroyOnHidden can bypass rc-drawer's post-motion callback entirely.
    // Once open=false has disabled the trap, restore the product-owned opener
    // on the next frame instead of depending on rc-drawer's internal capture.
    const frame = window.requestAnimationFrame(() => {
      if (target.isConnected) target.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, returnFocusTarget]);
  const titleId = React.useId();
  const titleText = load?.customerName.trim() || load?.loadNumber?.trim() || "Load details";
  return (
    <Drawer
      open={open}
      onClose={() => void requestClose()}
      placement="right"
      size={720}
      closable={false}
      title={null}
      aria-label={titleText}
      aria-labelledby={load ? titleId : undefined}
      destroyOnHidden
      afterOpenChange={(isOpen) => {
        if (isOpen && document.activeElement === document.body) {
          bodyRef.current?.focus();
        }
      }}
      styles={{ wrapper: { maxWidth: "100vw" }, body: { padding: 0, display: "flex", flexDirection: "column" } }}
    >
      {load && (
        <LoadFieldDraftContext.Provider key={load.id} value={reportDirtyField}>
          {/* Header — identity + the two high-frequency actions inline, + close.
              Peripheral urgency rail (color-depth sprint): a 3px edge flags the
              open load's most urgent state at a glance — Overdue billing (danger)
              beats an active delay (warning) when both are true, since an unpaid
              invoice outranks an in-flight delay note. Neither state → no rail
              (scarcity is the point). */}
          <div
            className={cn(
              "flex flex-row items-start justify-between gap-4 border-b px-5 py-4",
              load.financials?.invoiceStatus === "Overdue"
                ? "border-l-[3px] border-l-danger"
                : load.delayReason
                  ? "border-l-[3px] border-l-warning"
                  : undefined
            )}
          >
            <div className="min-w-0">
              <p className="flex items-center gap-1 text-xs text-muted-foreground mb-1">
                Order ID {load.order?.externalOrderId || load.loadNumber || "Unlinked"}
                {load.loadNumber && <CopyButton value={load.loadNumber} label={`Copy load number ${load.loadNumber}`} />}
              </p>
              <p className="text-2xs text-muted-foreground">Load {load.splitSequence ?? 1}</p>
              <h2 id={titleId} className="break-words text-lg font-semibold text-foreground">{titleText}</h2>
              <div className="flex items-center gap-2 mt-2.5">
                {canEdit ? (
                  <StatusChange status={load.status} loadNumber={load.loadNumber ?? load.id} onChange={(st) => patch({ status: st })}>
                    <StatusDot variant={loadStatusVariant(load.status)}>{loadStatusLabel(load.status)}</StatusDot>
                  </StatusChange>
                ) : (
                  <StatusDot variant={loadStatusVariant(load.status)}>{loadStatusLabel(load.status)}</StatusDot>
                )}
                {canEdit ? (
                  <DriverAssign
                    driverId={load.driverId}
                    driverName={load.driver?.name ?? null}
                    drivers={drivers}
                    onAssign={(id) => {
                      if (allowDispatchReassignment(load, id)) patch({ driverId: id });
                    }}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">{load.driver?.name ?? "Unassigned"}</span>
                )}
              </div>
            </div>
            <KitButton aria-label="Close panel" variant="outline" size="icon" className="size-9 rounded-md text-muted-foreground shrink-0" onClick={() => void requestClose()}>
              <Plus className="w-5 h-5 rotate-45" weight="light" />
            </KitButton>
          </div>

          <LoadDrawerSectionNav />
          <p className="border-b bg-muted/20 px-5 py-2 text-xs text-muted-foreground">{canEdit ? "Use Edit, then Save or Cancel for fields. Status, assignment and document actions save separately." : "Read-only load details."}</p>

          <div ref={bodyRef} onClickCapture={onLinkClickCapture} tabIndex={-1} className="flex-1 overflow-y-auto p-5 space-y-5 outline-none">
              {load.needsReview && <LoadReviewAlert loadId={load.id} vin={load.vin} grossRateCents={load.financials?.grossRate} />}
              {/* Rate strip — the money at a glance, including the derived RPM. */}
              <div id="load-drawer-overview" className="grid grid-cols-3 gap-3 scroll-mt-4">
                <Stat label={sharedOrder ? "Allocated" : "Gross"} value={formatUSD(operationalGross ?? 0)} />
                <Stat
                  label={tripExecuted ? "Contribution" : "Margin"}
                  value={tripExecuted ? "Trip-level" : formatUSD(operationalProfit ?? 0)}
                  tone={tripExecuted ? undefined : (operationalProfit ?? 0) >= 0 ? "pos" : "neg"}
                />
                <Stat label="RPM" value={rpm != null ? `${formatUSD(rpm)}/mi` : "—"} />
              </div>

              <Section title="Route" id="load-drawer-route">
                <Field label="Origin" value={load.origin ?? ""} onCommit={(v) => commit({ origin: v })} disabled={!canEdit} />
                <Field label="Destination" value={load.destination ?? ""} onCommit={(v) => commit({ destination: v })} disabled={!canEdit} />
                <Field label="Pickup address" value={load.originAddress ?? ""} onCommit={(v) => commit({ originAddress: v })} disabled={!canEdit} full />
                <Field label="Delivery address" value={load.destinationAddress ?? ""} onCommit={(v) => commit({ destinationAddress: v })} disabled={!canEdit} full />
                {/* "Miles (est.)" when the number came from the lane calculator
                    rather than the rate-con — an estimate must never be mistaken
                    for a contract figure a broker could be held to. Editing the
                    field stamps milesSource="manual" server-side, so the label
                    reverts to plain "Miles" on the next read. */}
                <Field
                  label={load.milesSource === "calculated" ? "Miles (est.)" : "Miles"}
                  type="number"
                  value={load.distanceMiles?.toString() ?? ""}
                  placeholder="e.g. 740"
                  onCommit={(v) => commit({ distanceMiles: v === "" ? null : Number(v) })}
                  disabled={!canEdit}
                />
              </Section>

              <Section title="Schedule" id="load-drawer-schedule">
                <DateField label="Pickup date" value={isoDay(load.pickupDate)} onCommit={(v) => commit({ pickupDate: v || null })} disabled={!canEdit} />
                <DateField label="Delivery date" value={isoDay(load.deliveryDate)} onCommit={(v) => commit({ deliveryDate: v || null })} disabled={!canEdit} />
                <DateField label="Promised by" value={isoDay(load.promisedDeliveryDate)} onCommit={(v) => commit({ promisedDeliveryDate: v || null })} disabled={!canEdit} />
              </Section>

              <Section title="Equipment" id="load-drawer-equipment">
                <div className="flex flex-col gap-1">
                  <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">Truck</span>
                  <span className="text-sm text-foreground">{load.truck?.unitNumber ?? "Not linked"}</span>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">Trailer</span>
                  <span className="text-sm text-foreground">{load.trailer?.unitNumber ?? "Not linked"}</span>
                </div>
                {load.equipmentSource === "trip" ? (
                  <p className="col-span-2 text-xs text-muted-foreground">
                    Equipment and driver pay come from {load.tripNumber ?? "the active Trip"}.{" "}
                    {load.tripId && (
                      <Link
                        href={`/trips?trip=${encodeURIComponent(load.tripId)}`}
                        className="font-medium text-primary hover:underline"
                      >
                        Open Trip
                      </Link>
                    )}
                  </p>
                ) : load.driverId ? (
                  <p className="col-span-2 text-xs text-muted-foreground">
                    Equipment is linked to the driver profile. {" "}
                    <Link
                      href={`/drivers?driver=${encodeURIComponent(load.driverId)}`}
                      className="font-medium text-primary hover:underline"
                    >
                      Manage {load.driver?.name ?? "driver"} equipment
                    </Link>
                  </p>
                ) : null}
              </Section>

              <LoadDelayControl load={load} canEdit={canEditDelay} />

              <div id="load-drawer-vehicles" className="scroll-mt-14">
                <LoadVehicleEditor key={load.id} load={load} canEdit={canEditVehicles} />
              </div>
              {canEditVehicles && <OrderSplitControl load={load} drivers={drivers} />}

              <Section title="Billing" id="load-drawer-billing">
                {/* Load # is the broker's order/ref id and the dedup key
                    (@@unique(orgId, loadNumber) — a taken value comes back as the
                    PUT's 409 with a human message via the mutation's error toast).
                    Empty commits NULL, not "": '' would occupy the unique slot and
                    block the next id-less load from ever being saved blank. */}
                <div className="min-w-0 space-y-1.5"><p className="text-xs font-medium text-muted-foreground">Order ID</p><p className="min-h-8 break-words font-mono text-sm">{load.order?.externalOrderId ?? load.loadNumber ?? "Not set"}</p></div>
                <Field label="Load reference" value={load.loadNumber ?? ""} onCommit={(v) => commit({ loadNumber: v.trim() || null })} disabled={!canEdit} mono />
                <Field label="Broker" value={load.customerName ?? ""} onCommit={(v) => commit({ customerName: v })} disabled={!canEdit} />
                {/* Q5: linked-broker contact card — read-only, "who to call to chase
                    this load." Renders only when the load is linked to a Customer
                    (customerId set + the API include resolved). Edit the broker record
                    in the Contact Book; this is a glanceable reference, not a form. */}
                {load.customer && (
                  <div className="col-span-2 rounded-md border bg-muted/30 px-3 py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">Broker contact</span>
                      {load.customer.status === "Blocked" && (
                        <span className="inline-flex items-center gap-1 text-2xs font-semibold text-destructive">
                          <Warning className="w-3.5 h-3.5" weight="fill" /> Blocked
                        </span>
                      )}
                    </div>
                    {load.customer.contactName && <div className="text-sm font-medium text-foreground">{load.customer.contactName}</div>}
                    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                      {load.customer.phone && (
                        <a href={`tel:${load.customer.phone}`} className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors w-fit">
                          <Phone className="w-3.5 h-3.5" weight="bold" /> {load.customer.phone}
                        </a>
                      )}
                      {load.customer.email && (
                        <EmailQuickAction
                          email={load.customer.email}
                          subject={`Load ${load.loadNumber ?? load.customerName ?? ""}`.trim()}
                        />
                      )}
                      {load.customer.mcNumber && (
                        <span className="inline-flex items-center gap-1.5">
                          <IdentificationCard className="w-3.5 h-3.5" weight="bold" /> MC# {load.customer.mcNumber}
                        </span>
                      )}
                      {load.customer.address && (
                        <span className="inline-flex items-start gap-1.5">
                          <MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0" weight="bold" /> {load.customer.address}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                <Field label="Carrier MC#" value={load.carrierMC ?? ""} onCommit={(v) => commit({ carrierMC: v })} disabled={!canEdit} />
                <CollectionInstructionsEditor load={load} disabled={!canEdit} />
                <Field label="Payment terms" value={load.paymentTerms ?? ""} onCommit={(v) => commit({ paymentTerms: v })} disabled={!canEdit} />
                {(load.paymentMethod === "COP" || load.paymentMethod === "COD") && <CollectionReviewPanel loadId={load.id} />}
                <InvoiceStatusControl
                  load={load}
                  role={me?.role}
                  onMarkPaidClick={() => setMarkPaidOpen(true)}
                />
                {load.financials ? (
                  <FactorAssignmentPanel
                    loadId={load.id}
                    financialsId={load.financials.id}
                    assignedFactorId={load.financials.assignedFactorId}
                    paymentMethod={load.paymentMethod}
                    role={me?.role}
                  />
                ) : null}
                {load.financials ? (
                  <AccessorialPanel loadId={load.id} financialsId={load.financials.id} grossRateCents={load.financials.grossRate} invoiceStatus={load.financials.invoiceStatus} invoiceNumber={load.financials.invoiceNumber} role={me?.role} />
                ) : null}
                {load.financials && canMarkPaidRole(me?.role) ? (
                  <PaymentHistoryPanel financialsId={load.financials.id} />
                ) : null}
                {tripExecuted ? (
                  <div className="col-span-2 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
                    Gross remains attached to this commercial Load. Driver pay and contribution are confirmed once for {load.tripNumber ?? "its Trip"}, never repeated here.
                    {load.tripId && (
                      <>{" "}<Link href={`/trips?trip=${encodeURIComponent(load.tripId)}`} className="font-medium text-primary hover:underline">Review Trip pay</Link></>
                    )}
                  </div>
                ) : sharedOrder ? (
                  <div className="col-span-2 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    Order total {formatUSD(load.order?.financials?.grossRate)} · this Load allocation {formatUSD(load.compensation?.allocatedGrossCents)} · driver pay {formatUSD(load.compensation?.driverPayCents)}. Change split money through the reviewed allocation workflow.
                  </div>
                ) : (
                  <>
                    <Field label="Gross rate ($)" type="number" value={load.financials ? toDollars(load.financials.grossRate).toFixed(2) : ""} onCommit={(v) => commit({ financials: { grossRate: v } })} disabled={!canEdit} />
                    <Field label="Driver pay ($)" type="number" value={load.financials ? toDollars(load.financials.driverPay).toFixed(2) : ""} onCommit={(v) => commit({ financials: { driverPay: v } })} disabled={!canEdit} />
                  </>
                )}
              </Section>

              <Section title="Notes" id="load-drawer-notes" oneCol>
                <Field label="Special instructions" value={load.specialInstructions ?? ""} onCommit={(v) => commit({ specialInstructions: v })} disabled={!canEdit} full />
                <Field label="Internal notes" value={load.additionalNotes ?? ""} onCommit={(v) => commit({ additionalNotes: v })} disabled={!canEdit} full />
              </Section>

              {/* Smart Customer Updates: collapsed by default; Gmail accounts,
                  policy, and delivery history load only after expansion. */}
              <div id="load-drawer-customer-updates" className="scroll-mt-14">
                <LoadCustomerUpdates key={load.id} load={load} canManage={canManageUpdates} />
              </div>

              {/* Documents (D2): attached evidence (rate-con, POD, remittance) —
                  lazy like History, the GET fires only once expanded. */}
              <div id="load-drawer-documents" className="scroll-mt-14">
                <LoadDocumentsSection loadId={load.id} canAttach={canAttachDocuments} />
              </div>

              {/* Inspections (eBOL) + Claims (SAF-4a): both lazy sections live in
                  load-drawer-inspections.tsx (LOC ratchet — spec §4.6). */}
              <LoadDrawerInspections
                load={load}
                canManage={canManageInspections}
                canVoid={canVoidInspections}
              />

              {/* Driver GPS check-ins (gap-fix B): the TMA writes them, this is
                  the dispatcher's read. Lazy like History. */}
              <div id="load-drawer-checkins" className="scroll-mt-14">
                <LoadDrawerCheckins loadId={load.id} />
              </div>

              {/* History (Q-A): collapsed by default — most dispatchers never need
                  it, so the audit fetch is lazy (enabled only while expanded) rather
                  than firing on every drawer open. Its own internal sectionRef
                  already carries scroll-mt-4 for the focusSection="history" deep
                  link; this outer id is only the section-nav chip's target. */}
              <div id="load-drawer-history" className="scroll-mt-14">
                <LoadHistorySection
                  key={`${load.id}:${focusSection ?? "closed"}`}
                  loadId={load.id}
                  financialsId={load.financials?.id}
                  autoOpen={focusSection === "history"}
                />
              </div>

            <div className="grid grid-cols-2 gap-2">
              {canCreate && (
                <KitButton onClick={() => { requestNewLoad(duplicateLoadPrefill(load)); onClose(); }} variant="outline" className="h-10 gap-2 rounded-md">
                  <Copy className="w-4 h-4" /> Duplicate
                </KitButton>
              )}
              {canDelete && (
                <KitButton onClick={onDelete} isLoading={del.isPending} variant="destructive" className="h-10 gap-2 rounded-md">
                  <Trash2 className="w-4 h-4" weight="light" /> Delete load
                </KitButton>
              )}
            </div>
          </div>

          {/* Structured payment capture renders outside the drawer scroll area so
              the portal cannot be clipped by overflow-y-auto. */}
          <PaymentPostDialog
            open={markPaidOpen}
            onOpenChange={setMarkPaidOpen}
            financialsId={load.financials?.id}
            grossCents={load.financials?.grossRate}
            invoiceAccessorialCents={load.financials?.invoiceAccessorialCents}
            paidAmountCents={load.financials?.paidAmountCents}
            writeOffCents={load.financials?.writeOffCents}
            loadLabel={load.loadNumber ?? load.id}
            onPosted={(result) => {
              toast.success(
                result.deduplicated
                  ? "That payment was already recorded."
                  : result.becamePaid
                    ? "Payment posted — invoice is paid."
                    : "Payment posted — the remaining balance stays open.",
              );
            }}
          />
        </LoadFieldDraftContext.Provider>
      )}
    </Drawer>
  );
}

function Section({ title, children, oneCol, id }: { title: string; children: React.ReactNode; oneCol?: boolean; id?: string }) {
  return (
    <div id={id} className={cn("space-y-3", id && "scroll-mt-14")}>
      {/* Section landmark (color-depth sprint): a faint primary-tinted band
          replaces the plain gray heading — a subtle "you are here" marker, not
          a banner. Token-based (bg-primary/5, same alpha-on-token convention as
          dispatch-board-kanban's drop-target tint), so it holds up in dark mode
          without a hardcoded hex. */}
      <h3 className="rounded-md bg-primary/5 px-2 py-1 text-xs font-semibold text-foreground uppercase tracking-wide">{title}</h3>
      <div className={cn("grid gap-3", oneCol ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2")}>{children}</div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "pos" | "neg" }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <p className="text-2xs text-muted-foreground">{label}</p>
      <p className={cn("text-sm font-semibold tabular-nums mt-1", tone === "pos" ? "text-money-pos" : tone === "neg" ? "text-money-neg" : "text-foreground")}>{value}</p>
    </div>
  );
}

/** ISO date (YYYY-MM-DD) for a date input, or "" — the input needs the day only. */
function isoDay(d: string | null | undefined): string {
  if (!d) return "";
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? "" : dt.toISOString().slice(0, 10);
}
