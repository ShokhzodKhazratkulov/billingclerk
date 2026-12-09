import { z } from 'zod';
import { parseDateDayStrict } from '@billingclerk/shared/date-utils';
import { normalizeDollarInput, toCents, toCSVDecimal } from '@billingclerk/shared/money';
import { MAX_ORDER_VEHICLES } from '@billingclerk/shared/p6/vehicle-contract';

const nullableText = z.string().nullable();
const cents = z.number().int().nonnegative().max(2_147_483_647);
export const loadEditorRecordSchema = z.object({
  id: z.string(), loadNumber: nullableText, status: z.string(), customerName: z.string(),
  origin: z.string(), destination: z.string(), originAddress: nullableText, destinationAddress: nullableText,
  pickupDate: nullableText, deliveryDate: nullableText, promisedDeliveryDate: nullableText,
  distanceMiles: z.number().int().nullable(), paymentTerms: nullableText,
  paymentMethod: z.enum(['BILL', 'COP', 'COD']), collectionAmountCents: cents.nullable(),
  collectionPayer: nullableText, collectionInstrument: nullableText,
  specialInstructions: nullableText, additionalNotes: nullableText, driverId: nullableText,
  driver: z.object({ id: z.string(), name: z.string() }).nullable(),
  financials: z.object({ grossRateCents: cents, driverPayCents: cents }).nullable(),
  assignedVehicles: z.array(z.object({
    id: z.string(), vehicleInfo: nullableText, rawVin: nullableText,
    vehicleColor: nullableText, vehicleType: nullableText,
  })),
});
export const loadEditorResponseSchema = z.object({
  load: loadEditorRecordSchema.nullable(),
  customers: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type LoadEditorRecord = z.infer<typeof loadEditorRecordSchema>;
export type LoadEditorResponse = z.infer<typeof loadEditorResponseSchema>;
export interface EditorVehicle {
  vehicleInfo: string;
  rawVin: string;
  vehicleColor: string;
  vehicleType: string;
}
export interface LoadEditorValues {
  loadNumber: string;
  customerName: string;
  origin: string;
  destination: string;
  originAddress: string;
  destinationAddress: string;
  pickupDate: string;
  deliveryDate: string;
  promisedDeliveryDate: string;
  distanceMiles: string;
  paymentTerms: string;
  paymentMethod: 'BILL' | 'COP' | 'COD';
  collectionAmount: string;
  collectionPayer: string;
  collectionInstrument: string;
  specialInstructions: string;
  additionalNotes: string;
  driverId: string;
  grossRate: string;
  driverPay: string;
  vehicles: EditorVehicle[];
}
export type LoadEditorErrors = Partial<Record<keyof LoadEditorValues, string>>;
export const emptyEditorVehicle = (): EditorVehicle => ({
  vehicleInfo: '', rawVin: '', vehicleColor: '', vehicleType: '',
});

/** Unknown money stays blank. Loading an incomplete edit never fabricates $0. */
export function loadEditorDefaults(load: LoadEditorRecord | null): LoadEditorValues {
  return {
    loadNumber: load?.loadNumber ?? '', customerName: load?.customerName ?? '',
    origin: load?.origin ?? '', destination: load?.destination ?? '',
    originAddress: load?.originAddress ?? '', destinationAddress: load?.destinationAddress ?? '',
    pickupDate: load?.pickupDate ?? '', deliveryDate: load?.deliveryDate ?? '',
    promisedDeliveryDate: load?.promisedDeliveryDate ?? '',
    distanceMiles: load?.distanceMiles == null ? '' : String(load.distanceMiles),
    paymentTerms: load?.paymentTerms ?? '', paymentMethod: load?.paymentMethod ?? 'BILL',
    collectionAmount: load?.collectionAmountCents == null ? '' : toCSVDecimal(load.collectionAmountCents),
    collectionPayer: load?.collectionPayer ?? '', collectionInstrument: load?.collectionInstrument ?? '',
    specialInstructions: load?.specialInstructions ?? '', additionalNotes: load?.additionalNotes ?? '',
    driverId: load?.driverId ?? '',
    grossRate: load?.financials == null ? '' : toCSVDecimal(load.financials.grossRateCents),
    driverPay: load?.financials == null ? '' : toCSVDecimal(load.financials.driverPayCents),
    vehicles: load ? load.assignedVehicles.map((vehicle) => ({
      vehicleInfo: vehicle.vehicleInfo ?? '', rawVin: vehicle.rawVin ?? '',
      vehicleColor: vehicle.vehicleColor ?? '', vehicleType: vehicle.vehicleType ?? '',
    })) : [emptyEditorVehicle()],
  };
}

/** Validate completely before delegating conversion to the shared money authority. */
export function editorAmountCents(value: string): number | null {
  const normalized = normalizeDollarInput(value);
  if (!normalized || !/^\d+(?:\.\d{0,2})?$/.test(normalized)) return null;
  const amount = toCents(normalized);
  return Number.isSafeInteger(amount) && amount <= 2_147_483_647 ? amount : null;
}

export interface LoadEditorWriteBody {
  id?: string;
  loadNumber?: string | null;
  customerName?: string;
  origin?: string;
  destination?: string;
  originAddress?: string | null;
  destinationAddress?: string | null;
  pickupDate?: string | null;
  deliveryDate?: string | null;
  promisedDeliveryDate?: string | null;
  distanceMiles?: number | null;
  milesSource?: 'manual';
  paymentTerms?: string | null;
  paymentMethod?: 'BILL' | 'COP' | 'COD';
  collectionAmountCents?: number | null;
  collectionPayer?: string | null;
  collectionInstrument?: string | null;
  specialInstructions?: string | null;
  additionalNotes?: string | null;
  driverId?: string;
  financials?: { grossRate?: string; driverPay?: string };
  schemaVersion?: 2;
  declaredVehicleCount?: number;
  vehicles?: EditorVehicle[];
}

export type LoadEditorValidation =
  | { ok: true; body: LoadEditorWriteBody }
  | { ok: false; errors: LoadEditorErrors };

/** Only explicitly changed edit fields cross the wire, including nullable clears. */
export function buildLoadEditorWrite(
  values: LoadEditorValues,
  initial: LoadEditorRecord | null
): LoadEditorValidation {
  const baseline = loadEditorDefaults(initial);
  const changed = (key: keyof LoadEditorValues) => !initial || values[key] !== baseline[key];
  const errors: LoadEditorErrors = {};
  const body: LoadEditorWriteBody = initial ? { id: initial.id } : {};
  if (!initial && !values.loadNumber.trim()) errors.loadNumber = 'Enter a unique load or order reference.';
  if (values.loadNumber.length > 120) errors.loadNumber = 'Use 120 characters or fewer.';
  if (changed('loadNumber')) body.loadNumber = values.loadNumber.trim() || null;
  for (const key of ['customerName', 'origin', 'destination'] as const) {
    if (!changed(key)) continue;
    const value = values[key].trim();
    if (!value) errors[key] = {
      customerName: 'Enter the customer name.',
      origin: 'Enter the pickup city.',
      destination: 'Enter the delivery city.',
    }[key];
    else if (value.length > 300) errors[key] = 'Use 300 characters or fewer.';
    body[key] = value;
  }
  for (const key of ['originAddress', 'destinationAddress', 'paymentTerms', 'specialInstructions', 'additionalNotes'] as const) {
    if (!changed(key) || (!initial && key === 'additionalNotes')) continue;
    const value = values[key].trim();
    const max = key === 'paymentTerms' ? 120 : key.includes('Notes') || key === 'specialInstructions' ? 2000 : 300;
    if (value.length > max) errors[key] = `Use ${max} characters or fewer.`;
    // Create text fields are optional, while PUT expressly supports null clears.
    if (initial || value) body[key] = value || null;
  }
  for (const key of ['pickupDate', 'deliveryDate', 'promisedDeliveryDate'] as const) {
    if (!changed(key)) continue;
    const value = values[key].trim();
    if (!initial && key === 'pickupDate' && !value) errors[key] = 'Enter the pickup date.';
    else if (value && !parseDateDayStrict(value)) errors[key] = 'Enter a valid date as YYYY-MM-DD.';
    if (initial || value) body[key] = value || null;
  }
  if (changed('distanceMiles')) {
    const miles = values.distanceMiles.trim();
    if (miles && (!/^\d+$/.test(miles) || Number(miles) < 1 || Number(miles) > 20_000)) {
      errors.distanceMiles = 'Enter whole miles from 1 to 20,000.';
    }
    if (initial || miles) body.distanceMiles = miles ? Number(miles) : null;
    if (!initial && miles) body.milesSource = 'manual';
  }
  if (changed('driverId')) body.driverId = values.driverId;
  const moneyChanged = changed('grossRate') || changed('driverPay');
  if (moneyChanged) {
    const gross = editorAmountCents(values.grossRate);
    const pay = editorAmountCents(values.driverPay);
    if (gross == null) errors.grossRate = 'Enter the gross rate in dollars, using at most two decimals. Enter 0 if no rate applies.';
    if (pay == null) errors.driverPay = 'Enter the driver pay in dollars, using at most two decimals. Enter 0 if no pay applies.';
    if (gross != null && pay != null && pay > gross) errors.driverPay = 'Driver pay cannot exceed gross rate.';
    body.financials = {
      ...(changed('grossRate') && gross != null ? { grossRate: toCSVDecimal(gross) } : {}),
      ...(changed('driverPay') && pay != null ? { driverPay: toCSVDecimal(pay) } : {}),
    };
  }
  if (changed('paymentMethod')) body.paymentMethod = values.paymentMethod;
  const collectionChanged = changed('paymentMethod') || changed('collectionAmount') || changed('collectionPayer') || changed('collectionInstrument');
  if (collectionChanged) {
    if (values.paymentMethod === 'BILL') {
      if (changed('paymentMethod')) Object.assign(body, { collectionAmountCents: null, collectionPayer: null, collectionInstrument: null });
    } else {
      const amount = values.collectionAmount.trim() ? editorAmountCents(values.collectionAmount) : null;
      if (values.collectionAmount.trim() && amount == null) errors.collectionAmount = 'Enter a valid dollar amount.';
      if (values.paymentMethod === 'COP' && amount == null) errors.collectionAmount = 'Enter the amount to collect at pickup.';
      if (changed('collectionAmount') || changed('paymentMethod')) body.collectionAmountCents = amount;
      if (values.collectionPayer.length > 300) errors.collectionPayer = 'Use 300 characters or fewer.';
      if (changed('collectionPayer')) body.collectionPayer = values.collectionPayer.trim() || null;
      if (changed('collectionInstrument')) {
        if (!['', 'cash', 'cashiers_check', 'check', 'other'].includes(values.collectionInstrument)) errors.collectionInstrument = 'Choose a collection method.';
        body.collectionInstrument = values.collectionInstrument || null;
      }
    }
  }
  if (!initial) {
    if (values.vehicles.length < 1 || values.vehicles.length > MAX_ORDER_VEHICLES) errors.vehicles = 'Add between 1 and 12 vehicles.';
    for (const vehicle of values.vehicles) {
      if (vehicle.vehicleInfo.length > 300 || vehicle.rawVin.length > 40 || vehicle.vehicleColor.length > 80 || vehicle.vehicleType.length > 120) {
        errors.vehicles = 'Check vehicle details: description 300, VIN 40, color 80 and type 120 characters maximum.';
      }
    }
    body.schemaVersion = 2;
    body.declaredVehicleCount = values.vehicles.length;
    body.vehicles = values.vehicles.map((vehicle) => ({
      vehicleInfo: vehicle.vehicleInfo.trim(), rawVin: vehicle.rawVin.trim(),
      vehicleColor: vehicle.vehicleColor.trim(), vehicleType: vehicle.vehicleType.trim(),
    }));
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, body };
}

export function editorHasChanges(values: LoadEditorValues, initial: LoadEditorRecord | null): boolean {
  return JSON.stringify(values) !== JSON.stringify(loadEditorDefaults(initial));
}
