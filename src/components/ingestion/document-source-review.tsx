"use client";

import type { Control, FieldErrors } from "react-hook-form";
import type { LoadFormInput, LoadFormValues, ParsedDocument } from "@/lib/validation";
import { carrierRateValues, hasInvalidCarrierRate, hasMissingManifest, paymentMethodValues, sourceReviewRequired } from "@/lib/ingestion/document-review";
import { formatUSD } from "@/lib/money";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { ControlledLoadTextarea } from "./controlled-load-field";

export function DocumentSourceReview({ data, control, errors }: {
  data: ParsedDocument | null;
  control: Control<LoadFormInput, unknown, LoadFormValues>;
  errors: FieldErrors<LoadFormInput>;
}) {
  if (!sourceReviewRequired(data)) return null;
  const rates = carrierRateValues(data);
  const methods = paymentMethodValues(data);
  return <div className="space-y-3 rounded-md border border-warning/40 bg-warning-bg p-3">
    <div role="alert" className="space-y-2 text-sm">
      {methods.length > 1 && <p><strong>Conflicting payment methods: {methods.join(" and ")}.</strong> Verify whether payment is invoiced or collected by the driver, then choose the authorized method below.</p>}
      {hasInvalidCarrierRate(data) && <p><strong>The carrier rate could not be read reliably.</strong> Verify the source and enter the authorized Gross rate before saving.</p>}
      {rates.length > 1 && <p><strong>Conflicting carrier rates: {rates.map((rate) => formatUSD(rate)).join(" and ")}.</strong> Check which rate is authorized, then enter it in Gross rate below. No rate has been selected.</p>}
      {hasMissingManifest(data) && <p><strong>Vehicle manifest is missing.</strong> Obtain the missing details and complete every vehicle before saving. A page reference is not a vehicle identity.</p>}
    </div>
    <Field error={errors.sourceReviewReason?.message}>
      <FieldLabel>Source verification note</FieldLabel>
      <FieldControl><ControlledLoadTextarea control={control} name="sourceReviewReason" aria-required="true" placeholder="Record the verified payment instructions, authorized rate or completed manifest." /></FieldControl>
    </Field>
  </div>;
}
