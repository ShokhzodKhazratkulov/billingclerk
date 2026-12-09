"use client";

/** AI/manual review form; money remains dollar strings until the API boundary. */
import * as React from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "@/components/kit/toast";
import {
  CurrencyDollar as DollarSign,
  Buildings as Building2,
  Car,
  WarningCircle as AlertCircle,
} from "@/components/kit/icons";
import { toCents, settle, formatUSD } from "@/lib/money";
import { parseMoneyInput, formatMoneyOnBlur } from "@/lib/form-format";
import { loadFormSchema, type LoadFormValues, type LoadFormInput } from "@/lib/validation";
import {
  defaultsFrom,
  invalidFieldLabels,
  normalizePaymentTermsValue,
  shouldOverwriteTerms,
} from "@/lib/load-review-form-defaults";
import { SectionHeader } from "@/components/section-header";
import { BrokerCombobox } from "@/components/kit/broker-combobox";
import { KitButton } from "@/components/kit/button";

import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { useConfirm } from "@/components/kit/confirm";
import type { Customer, Driver, CreateLoadInput } from "@/lib/hooks/use-loads";
import { isActiveDriver } from "@/lib/driver-status";
import type { ParsedDocument } from "@/lib/validation";
import { VehicleFields } from "@/components/ingestion/vehicle-fields";
import { CollectionFields } from "@/components/ingestion/collection-fields";
import { LoadReviewRouteFields } from "@/components/ingestion/load-review-route-fields";
import { LoadReviewDriverField } from "@/components/ingestion/load-review-driver-field";
import { focusInvalidLoadField } from "@/components/ingestion/focus-invalid-load-field";
import {
  ControlledLoadInput,
  ControlledLoadTextarea,
} from "@/components/ingestion/controlled-load-field";
import {
  parsedDocumentQuality,
  parsedVehicleExpectedCount,
} from "@/lib/ingestion/parsed-document-normalization";
import { unchangedTripLocationReceipts } from "@/lib/trips/candidate-promotion";
import { BrokerCreditRisk } from "@/components/ingestion/broker-credit-risk";
import { DocumentSourceReview } from "@/components/ingestion/document-source-review";
import { sourceReviewRequired, hasMissingManifest, hasReviewedVehicleIdentity } from "@/lib/ingestion/document-review";



export function LoadReviewForm({
  aiData,
  drivers,
  customers,
  onStartOver,
  onSave,
  sourceDocumentKey,
  contentHash,
  isSaving,
  prefill,
  tripLocationReceipts,
  onDirtyChange,
}: {
  aiData: ParsedDocument | null;
  drivers: Driver[];
  customers: Customer[];
  onStartOver: () => void;
  onSave: (data: CreateLoadInput) => void;
  sourceDocumentKey: string | null;
  contentHash: string | null;
  isSaving: boolean;
  /** Week-Board quick-add: seeds the VISIBLE pickup date + driver. A parsed
   *  document's own values still win; never stamped silently onto the payload. */
  prefill?: { driverId?: string; pickupDate?: string };
  /** Server-signed permanent facts; the API rejects them if route text changed. */
  tripLocationReceipts?: { pickup: string; delivery: string };
  /** Reports formState.isDirty up so the sidebar can guard a dirty dismiss. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const confirm = useConfirm();
  const formRef = React.useRef<HTMLFormElement>(null);
  const activeDrivers = React.useMemo(() => drivers.filter(isActiveDriver), [drivers]);
  const customerNames = React.useMemo(() => customers.map((c) => c.name), [customers]);
  const customerByName = React.useMemo(() => {
    const m = new Map<string, Customer>();
    for (const c of customers) m.set(c.name.trim().toLowerCase(), c);
    return m;
  }, [customers]);

  const {
    handleSubmit,
    watch,
    control,
    setValue,
    setError,
    getValues,
    reset,
    formState: { errors, isDirty },
  } = useForm<LoadFormInput, unknown, LoadFormValues>({
    resolver: zodResolver(loadFormSchema),
    defaultValues: defaultsFrom(aiData, prefill),
    mode: "onBlur",
  });

  // The terms value the broker-autofill last wrote — so switching brokers updates
  // terms but an OCR/hand-typed value is never clobbered.
  const lastAutoTerms = React.useRef("");
  // Guard the settle auto-calc from fighting a user who is hand-editing driverPay:
  // once the user types into driverPay, a gross change no longer re-derives it
  // from the margin (that would silently discard the manual amount — real money).
  // Picking a driver is a deliberate "recompute my split" gesture and clears this.
  const driverPayManual = React.useRef(false);
  const [vehicleRemovalAttempted, setVehicleRemovalAttempted] = React.useState(false);

  // Re-seed the whole form when a NEW doc parses (or manual entry blanks it).
  // reset() replaces the old per-input key-remount trick and clears dirty state.
  const seededHash = React.useRef<string | null>(null);
  React.useEffect(() => {
    const marker = aiData ? (contentHash ?? JSON.stringify(aiData)) : "__manual__";
    if (seededHash.current === marker) return;
    seededHash.current = marker;
    reset(defaultsFrom(aiData, prefill));
    lastAutoTerms.current = "";
    driverPayManual.current = false;
    setVehicleRemovalAttempted(false);
    resolvedBrokerFor.current = null; // let the directory-resolve effect re-run for the new parse
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiData, contentHash]);

  const [blockedCustomer, setBlocked] = React.useState<Customer | null>(null);
  // Which seed marker we've already auto-resolved the broker for, so the resolve
  // effect fires once per parse but STILL fires when the customer directory
  // arrives late (useCustomers is async — [] until it loads, up to the 30s
  // staleTime on a cold session). Keyed on the marker, not a bare bool, so a new
  // parse re-arms it; the seed effect above resets it to null.
  const resolvedBrokerFor = React.useRef<string | null>(null);

  // Resolve the parsed broker against the directory: banner for a Blocked broker
  // + terms autofill. SEPARATE from the seed effect and keyed on customerByName
  // too, so if the directory is still empty when a doc parses (cold-session race),
  // this re-runs the moment customers resolve — the seed effect's one-shot guard
  // would otherwise leave the banner/terms silently missing for that parse. Reads
  // the CURRENT field values (not the seed snapshot) so a broker the user already
  // re-picked by hand isn't clobbered.
  React.useEffect(() => {
    if (!aiData) return;
    const marker = contentHash ?? JSON.stringify(aiData);
    if (resolvedBrokerFor.current === marker) return;
    const ocrName = (getValues("customerName") ?? "").trim().toLowerCase();
    if (!ocrName) return;
    const match = customerByName.get(ocrName);
    // Directory not loaded yet (empty map) → no match found → try again on the
    // next customerByName change. Only mark resolved once we've actually looked
    // against a populated directory OR confirmed the name isn't in a loaded one.
    if (customerByName.size === 0) return;
    resolvedBrokerFor.current = marker;
    setBlocked(match?.status === "Blocked" ? match : null);
    if (match?.paymentTerms && (getValues("paymentTerms") ?? "").trim() === "") {
      setValue("paymentTerms", match.paymentTerms);
      lastAutoTerms.current = match.paymentTerms;
    }
  }, [aiData, contentHash, customerByName, getValues, setValue]);

  // Push dirty state up for the sidebar's dismiss guard.
  React.useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);

  const selectedDriverId = watch("driverId");
  const grossRate = watch("grossRate");
  const selectedCustomer = customerByName.get((watch("customerName") ?? "").trim().toLowerCase()) ?? null;
  const reviewedVehicles = watch("vehicles") ?? [];
  const vehicleRemovalReason = watch("vehicleRemovalReason") ?? "";
  const parsedVehicleCount = React.useMemo(
    () => parsedVehicleExpectedCount(aiData),
    [aiData]
  );
  const parseQuality = React.useMemo(() => parsedDocumentQuality(aiData), [aiData]);
  const requiresVehicleRemovalReason =
    aiData != null && reviewedVehicles.length < parsedVehicleCount;

  // Settlement auto-calc: on a driver pick OR a gross change, recompute the
  // driver's pay from the company margin and write it into the field. Mirrors the
  // old previewDriverPay/handleGrossChange/handleDriverChange trio. Runs only when
  // we have a margin driver and a positive gross; otherwise leaves driverPay alone
  // (a manual-pay load with no margin driver keeps whatever the user typed).
  const applyMarginPay = React.useCallback(
    (grossDollars: string, driverId: string) => {
      // Never overwrite a driverPay the user hand-typed (real money the dispatcher
      // set deliberately, e.g. a flat-rate load). Only a fresh driver pick clears
      // this flag; a gross edit that changes the field the user owns must not.
      if (driverPayManual.current) return;
      const driver = drivers.find((d) => d.id === driverId);
      if (!driver || !(driver.marginPercent > 0)) return;
      const grossCents = toCents(grossDollars);
      if (!(grossCents > 0)) return;
      try {
        const { driverPay } = settle(grossCents, driver.marginPercent);
        setValue("driverPay", formatMoneyOnBlur((driverPay / 100).toFixed(2)), {
          shouldValidate: true,
        });
      } catch {
        /* impossible money — leave the field for the user/schema to resolve */
      }
    },
    [drivers, setValue]
  );

  // Discrete broker pick (combobox onSelect): blocked flag + terms autofill.
  const applyBrokerPick = (val: string) => {
    const match = customerByName.get(val.trim().toLowerCase());
    setBlocked(match?.status === "Blocked" ? match : null);
    if (match?.paymentTerms) {
      if (shouldOverwriteTerms(getValues("paymentTerms") ?? "", lastAutoTerms.current)) {
        setValue("paymentTerms", match.paymentTerms, { shouldDirty: true });
        lastAutoTerms.current = match.paymentTerms;
      }
    } else if (!match) {
      lastAutoTerms.current = "";
    }
  };

  // Root cause of the silent-block bug: <form noValidate> + handleSubmit with NO
  // invalid callback means a failing field OFF-SCREEN (e.g. a below-the-fold VIN
  // or the driver select) makes the submit button do nothing visible — the
  // operator has no idea why "Verify & Commit Asset" isn't saving. This names the
  // failing field(s) via a toast and scrolls the first invalid control into view.
  // aria-invalid is what the scroll selector hunts for; every control that can
  // fail validation must render it. FieldControl injects it automatically onto
  // its single child (Input, Textarea, and SelectTrigger). The scroll contract
  // must not silently break if an optional control ever becomes required.
  const onInvalid = (errs: FieldErrors<LoadFormInput>) => {
    const labels = invalidFieldLabels(errs);
    toast.error(
      labels.length > 0
        ? `Fix before saving: ${labels.join(", ")}`
        : "Fix the highlighted fields before saving."
    );
    // Wait until RHF has painted aria-invalid, then scope focus to this form.
    focusInvalidLoadField(formRef.current);
  };

  // handleSubmit(onValid, onInvalid): the second arg is what was missing before
  // this fix — with only one callback, a failing field made the submit button a
  // silent no-op (see onInvalid's doc above).
  const submit = handleSubmit(async (values) => {
    if (sourceReviewRequired(aiData) && (values.sourceReviewReason?.trim().length ?? 0) < 3) {
      setError("sourceReviewReason", { message: "Record how you resolved the source discrepancy." }, { shouldFocus: true });
      return;
    }
    const unknownVehicle = hasMissingManifest(aiData) ? values.vehicles.findIndex((vehicle) => !hasReviewedVehicleIdentity(vehicle)) : -1;
    if (unknownVehicle >= 0) {
      setError(`vehicles.${unknownVehicle}.vehicleInfo`, { message: "Complete this vehicle from the missing manifest before saving." }, { shouldFocus: true });
      return;
    }
    if (
      requiresVehicleRemovalReason &&
      (values.vehicleRemovalReason ?? "").trim().length < 3
    ) {
      setVehicleRemovalAttempted(true);
      toast.error(
        `Explain why the rate confirmation's ${parsedVehicleCount} vehicles should be saved as ${values.vehicles.length}.`
      );
      requestAnimationFrame(() => {
        document.querySelector<HTMLInputElement>("[data-vehicle-removal-reason]")?.focus();
      });
      return;
    }

    // Q4: soft gate on a blocked broker — a money-risk override, app-styled
    // destructive confirm (not a hard block; the dispatcher may have a reason).
    // The routine "Commit this load?" restate-and-confirm ahead of this was
    // removed: loads are fully editable after creation, so it only restated
    // visible form data back at the dispatcher with no real decision to make.
    // This gate stays — it's the one confirm that carries a real money risk.
    if (blockedCustomer && !(await confirm({
      title: `${blockedCustomer.name} is marked BLOCKED (non-paying).`,
      body: "Add this load anyway? You may never get paid for it.",
      confirmLabel: "Add load anyway",
      destructive: true,
    }))) return;

    // Assemble the flat form values into the nested CreateLoadInput the route
    // expects. Money stays a dollar STRING — toCents() converts server-side.
    onSave({
      customerName: values.customerName || undefined,
      // Phase 1a delivery gap: the broker email off the parsed rate-con — no form
      // field to edit it yet (out of scope here), just forward the AI's read
      // through so resolveCustomerId can seed/fill it on the matched/created
      // Customer. Absent/garbage is dropped server-side, never blocks the save.
      brokerEmail: aiData?.brokerEmail || undefined,
      loadNumber: values.loadNumber || undefined,
      schemaVersion: 2,
      sourceReviewReason: sourceReviewRequired(aiData) ? values.sourceReviewReason?.trim() : undefined,
      declaredVehicleCount: values.vehicles.length,
      vehicles: values.vehicles.map((vehicle) => ({
        vehicleInfo: vehicle.vehicleInfo || null,
        rawVin: vehicle.rawVin || null,
        vehicleType: vehicle.vehicleType || null,
        vehicleColor: vehicle.vehicleColor || null,
        vehicleWeight: vehicle.vehicleWeight || null,
        vehicleDimensions: vehicle.vehicleDimensions || null,
        vehicleLotNumber: vehicle.vehicleLotNumber || null,
      })),
      vehicleRemovalReason: requiresVehicleRemovalReason
        ? values.vehicleRemovalReason?.trim()
        : undefined,
      // Transitional mirrors consumed by old deployments and flat readers.
      vehicleInfo: values.vehicles[0]?.vehicleInfo || undefined,
      vin: values.vehicles[0]?.rawVin || undefined,
      vehicleCount: values.vehicles.length,
      origin: values.origin,
      destination: values.destination,
      tripLocationReceipts: unchangedTripLocationReceipts({
        receipts: tripLocationReceipts,
        initial: aiData,
        submitted: {
          origin: values.origin,
          originAddress: values.originAddress,
          destination: values.destination,
          destinationAddress: values.destinationAddress,
        },
      }),
      originAddress: values.originAddress || undefined,
      destinationAddress: values.destinationAddress || undefined,
      pickupDate: values.pickupDate || undefined,
      deliveryDate: values.deliveryDate || undefined,
      promisedDeliveryDate: values.promisedDeliveryDate || undefined,
      distanceMiles: values.distanceMiles || undefined,
      paymentTerms: normalizePaymentTermsValue(values.paymentTerms) || undefined,
      // loadFormSchema's refine type-predicate narrows this to "BILL" | "COD"
      // (no "" survives to LoadFormValues) — the wire schema (loadCreateSchema)
      // treats it as optional (bot/legacy callers omit it), but the review form
      // always sends an explicit operator choice.
      paymentMethod: values.paymentMethod,
      collectionAmountCents: values.paymentMethod !== "BILL" && values.collectionAmount ? toCents(values.collectionAmount) : null,
      collectionPayer: values.paymentMethod === "BILL" ? null : values.collectionPayer || null,
      collectionInstrument: values.paymentMethod === "BILL" ? null : values.collectionInstrument || null,
      carrierMC: values.carrierMC || undefined,
      specialInstructions: values.specialInstructions || undefined,
      driverId: values.driverId || undefined,
      sourceDocumentKey: sourceDocumentKey || undefined,
      contentHash: contentHash || undefined,
      financials: {
        // Blur and Enter-submit share money.ts rounding with the server.
        grossRate: parseMoneyInput(values.grossRate),
        driverPay: parseMoneyInput(values.driverPay),
        invoiceStatus: "Pending",
      },
    });
  }, onInvalid);

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-6" noValidate>
      <div className="flex items-center justify-between pb-1">
        <p className="text-xs font-medium text-muted-foreground">
          {aiData ? "Review the parsed details before saving" : "Enter the load details"}
        </p>
        <KitButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={onStartOver}
          disabled={isSaving}
          className="h-auto px-0 text-xs font-medium text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground"
        >
          ← Start over
        </KitButton>
      </div>

      {aiData?.needsReview === true && (
        <div
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs text-warning"
          role="alert"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <p>
            Automatic extraction was incomplete or inconsistent. Verify every
            field against the rate confirmation before saving
            {parseQuality?.issueCodes.length
              ? ` (${parseQuality.issueCodes.length} check${parseQuality.issueCodes.length === 1 ? "" : "s"} flagged).`
              : "."}
          </p>
        </div>
      )}

      <DocumentSourceReview data={aiData} control={control} errors={errors} />
      <div className="space-y-4">
        <SectionHeader icon={Building2} title="Load information" />
        <Field error={errors.customerName?.message}>
          <FieldLabel>Customer</FieldLabel>
          {/* Combobox off the seeded directory: a pick binds an existing Customer
              and fires onSelect → terms-autofill + blocked-broker check. Free
              typing still allowed for a genuinely-new broker. */}
          <FieldControl>
            <BrokerCombobox
              name="customerName"
              required
              value={watch("customerName") ?? ""}
              onChange={(v) => setValue("customerName", v, { shouldDirty: true })}
              onSelect={applyBrokerPick}
              options={customerNames}
              placeholder="Customer/Broker Name"
              className="w-full"
            />
          </FieldControl>
        </Field>
        <BrokerCreditRisk
          customer={selectedCustomer}
          blockedCustomer={blockedCustomer}
          newLoadDollars={grossRate}
        />
        <Field error={errors.loadNumber?.message}>
          <FieldLabel>Load / Order ID</FieldLabel>
          <FieldControl>
            <ControlledLoadInput control={control} name="loadNumber" uiSize="lg" placeholder="Load/Order ID" />
          </FieldControl>
        </Field>
      </div>

      <div className="space-y-4">
        <SectionHeader icon={Car} title="Vehicles" subtitle="Every car on this order" />
        <VehicleFields
          control={control}
          errors={errors}
        />
        {requiresVehicleRemovalReason && (
          <Field
            error={
              vehicleRemovalAttempted && vehicleRemovalReason.trim().length < 3
                ? "Enter a specific correction reason"
                : undefined
            }
            description={`The rate confirmation declares or identifies ${parsedVehicleCount} vehicles; this load currently has ${reviewedVehicles.length}. The reason is recorded in activity history.`}
          >
            <FieldLabel>Reason for removing vehicle(s)</FieldLabel>
            <FieldControl>
              <ControlledLoadInput
                control={control}
                name="vehicleRemovalReason"
                data-vehicle-removal-reason
                uiSize="lg"
                placeholder="Example: duplicate OCR row; rate con actually lists one unit"
                aria-required="true"
                onValueChange={() => setVehicleRemovalAttempted(false)}
              />
            </FieldControl>
          </Field>
        )}
      </div>

      <LoadReviewRouteFields control={control} errors={errors} />

      <LoadReviewDriverField
        control={control}
        activeDrivers={activeDrivers}
        error={errors.driverId?.message}
        onDriverChange={(driverId) => {
          // Picking a driver is an explicit "compute my split for this operator"
          // action, so it re-arms the auto-calc after a manual pay edit.
          driverPayManual.current = false;
          applyMarginPay(getValues("grossRate") ?? "", driverId);
        }}
      />

      <div className="space-y-4">
        <SectionHeader icon={DollarSign} title="Rate & Terms" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field error={errors.grossRate?.message}>
            <FieldLabel>Gross rate</FieldLabel>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground font-medium text-xs z-10 pointer-events-none">$</span>
              <FieldControl>
                <ControlledLoadInput
                  control={control}
                  name="grossRate"
                  uiSize="lg"
                  inputMode="decimal"
                  placeholder="Gross Rate"
                  className="pl-8"
                  onValueBlur={(value) => {
                    const formatted = formatMoneyOnBlur(value);
                    setValue("grossRate", formatted, { shouldValidate: true, shouldDirty: true });
                    applyMarginPay(formatted, getValues("driverId") ?? "");
                  }}
                />
              </FieldControl>
            </div>
          </Field>
          <Field error={errors.driverPay?.message}>
            <FieldLabel>Driver pay</FieldLabel>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground font-medium text-xs z-10 pointer-events-none">$</span>
              <FieldControl>
                <ControlledLoadInput
                  control={control}
                  name="driverPay"
                  uiSize="lg"
                  inputMode="decimal"
                  placeholder="Driver Pay"
                  className="pl-8"
                  // A keystroke here marks the pay as hand-set, so a later gross
                  // edit's auto-calc won't silently overwrite it (see applyMarginPay).
                  onValueChange={() => { driverPayManual.current = true; }}
                  onValueBlur={(value) =>
                    setValue("driverPay", formatMoneyOnBlur(value), { shouldValidate: true, shouldDirty: true })
                  }
                />
              </FieldControl>
            </div>
          </Field>
        </div>
        {(() => {
          const driver = drivers.find((d) => d.id === selectedDriverId);
          const gross = toCents(grossRate);
          if (!driver || !(driver.marginPercent > 0) || !(gross > 0)) return null;
          let split;
          try { split = settle(gross, driver.marginPercent); } catch { return null; }
          const driverPct = Math.round((split.driverPay / gross) * 100);
          return (
            <div className="flex items-center justify-between text-xs font-medium bg-muted/50 border rounded-md px-4 py-2.5">
              <span className="text-success">Company keeps {formatUSD(split.netProfit)} ({driver.marginPercent}%)</span>
              <span className="text-muted-foreground/40">·</span>
              <span className="text-money-neg">Driver gets {formatUSD(split.driverPay)} ({driverPct}%)</span>
            </div>
          );
        })()}
        <CollectionFields control={control} errors={errors} />
        <Field error={errors.carrierMC?.message} description="If listed on the rate-con">
          <FieldLabel>Carrier MC#</FieldLabel>
          <FieldControl>
            <ControlledLoadInput control={control} name="carrierMC" uiSize="lg" placeholder="Carrier MC# (if listed)" />
          </FieldControl>
        </Field>
      </div>

      <div className="space-y-4">
        <SectionHeader icon={AlertCircle} title="Notes" subtitle="Gate codes, contacts, instructions" />
        <Field error={errors.specialInstructions?.message}>
          <FieldLabel className="sr-only">Special instructions</FieldLabel>
          <FieldControl>
            <ControlledLoadTextarea
              control={control}
              name="specialInstructions"
              placeholder="Special instructions from the rate-con"
              rows={3}
              className="resize-y px-4 py-3"
            />
          </FieldControl>
        </Field>
      </div>

      <div className="sticky bottom-0 z-10 border-t bg-background py-3">
        <KitButton type="submit" isLoading={isSaving} className="w-full h-10">Create load</KitButton>
      </div>
    </form>
  );
}
