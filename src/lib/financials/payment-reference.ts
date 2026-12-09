export type PaymentReferenceResolution =
  | { rejected: true; patch: Record<string, never> }
  | { rejected: false; patch: { paymentReference?: string } };

/** Manual references are fill-only so an existing reconciliation reference is never overwritten. */
export function resolvePaymentReference(
  incoming: string | null | undefined,
  current: string | null | undefined,
  effectivePaid: boolean
): PaymentReferenceResolution {
  const value = incoming?.trim();
  if (!value) return { rejected: false, patch: {} };
  if (!effectivePaid) return { rejected: true, patch: {} };
  if (current?.trim()) return { rejected: false, patch: {} };
  return { rejected: false, patch: { paymentReference: value } };
}
