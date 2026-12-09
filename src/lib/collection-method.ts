/** Driver collection timing is separate from invoice terms and payment instrument. */
export const LOAD_PAYMENT_METHODS = ['BILL', 'COP', 'COD'] as const;
export type LoadPaymentMethod = (typeof LOAD_PAYMENT_METHODS)[number];
export type DriverCollectionMethod = 'COP' | 'COD';
export type CollectionStage = 'Pickup' | 'Delivery';
export const COLLECTION_INSTRUMENTS = ['cash', 'cashiers_check', 'check', 'other'] as const;
export type CollectionInstrument = (typeof COLLECTION_INSTRUMENTS)[number];

export function isDriverCollectionMethod(method: unknown): method is DriverCollectionMethod {
  return method === 'COP' || method === 'COD';
}

export function collectionStageForMethod(method: unknown): CollectionStage | null {
  return method === 'COP' ? 'Pickup' : method === 'COD' ? 'Delivery' : null;
}

/** Missing stage is only the historical COD delivery contract, never COP. */
export function collectionReportMatchesStage(
  method: unknown,
  report: { collectionStage?: string | null } | null | undefined,
  phase: CollectionStage,
): boolean {
  if (!report || collectionStageForMethod(method) !== phase) return false;
  return report.collectionStage === phase || (method === 'COD' && report.collectionStage == null);
}

export function collectionLabel(method: unknown): string {
  return method === 'COP' ? 'COP at pickup' : method === 'COD' ? 'COD at delivery' : 'Invoice / AR';
}

/** Amount reported is cash/instrument received by the driver, not office receipt. */
export function collectionOutcomeError(outcome: string, amountCents: number, dueCents: number): string | null {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || !Number.isSafeInteger(dueCents) || dueCents < 0) return 'Use whole, non-negative cents.';
  if (amountCents > dueCents) return 'The reported amount exceeds the collection due.';
  if (outcome === 'full' && amountCents !== dueCents) return 'Collected in full must match the amount due.';
  if ((outcome === 'none' || outcome === 'office') && amountCents !== 0) return 'No driver collection must record zero.';
  if (outcome === 'partial' && (amountCents <= 0 || amountCents >= dueCents)) return 'A partial collection must be above zero and below the amount due.';
  return null;
}
