import { MoneyError, type Cents } from './money';
import { operationalMoney, type MoneyBearingLoad } from './load-money';
import { isDriverCollectionMethod } from './collection-method';

/** Only historical COD may inherit load gross. Missing COP due remains unknown. */
export function collectionDueCents(load: MoneyBearingLoad & {
  paymentMethod: string;
  collectionAmountCents?: number | null;
}): Cents | null {
  if (!isDriverCollectionMethod(load.paymentMethod)) return null;
  const amount = load.collectionAmountCents ?? (load.paymentMethod === 'COD' ? operationalMoney(load)?.gross : null);
  if (amount == null) return null;
  if (!Number.isSafeInteger(amount) || amount < 0) throw new MoneyError('Collection due must be whole non-negative cents.');
  return amount;
}
