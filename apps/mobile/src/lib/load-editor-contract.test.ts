import { describe, expect, it } from 'vitest';
import {
  buildLoadEditorWrite, editorAmountCents, loadEditorDefaults, loadEditorRecordSchema,
} from './load-editor-contract';

const record = loadEditorRecordSchema.parse({
  id: 'load-1', loadNumber: 'REF-1', status: 'Pending', customerName: 'Customer',
  origin: 'Newark', destination: 'Richmond', originAddress: null, destinationAddress: null,
  pickupDate: '2026-09-12', deliveryDate: null, promisedDeliveryDate: null,
  distanceMiles: 350, paymentTerms: 'Net 30', paymentMethod: 'BILL',
  collectionAmountCents: null, collectionPayer: null, collectionInstrument: null,
  specialInstructions: 'Call first', additionalNotes: null, driverId: 'driver-1',
  driver: { id: 'driver-1', name: 'Driver' },
  financials: { grossRateCents: 125050, driverPayCents: 100000 },
  assignedVehicles: [{ id: 'car-1', vehicleInfo: 'Car', rawVin: 'VIN', vehicleColor: null, vehicleType: null }],
});

function createValues() {
  return { ...loadEditorDefaults(null), loadNumber: ' REF-2 ', customerName: 'Customer', origin: 'Newark', destination: 'Richmond', pickupDate: '2026-09-12', grossRate: '$1,250.50', driverPay: '1000' };
}

describe('load editor request contract', () => {
  it('keeps missing edit financials blank and does not write money on an unrelated edit', () => {
    const missing = { ...record, financials: null };
    const values = loadEditorDefaults(missing);
    expect(values.grossRate).toBe('');
    expect(values.driverPay).toBe('');
    expect(buildLoadEditorWrite({ ...values, specialInstructions: 'New note' }, missing)).toEqual({ ok: true, body: { id: 'load-1', specialInstructions: 'New note' } });
  });

  it('converts cents to dollar strings at the form edge and sends only edited financial fields', () => {
    const values = loadEditorDefaults(record);
    expect(values.grossRate).toBe('1250.50');
    expect(buildLoadEditorWrite({ ...values, driverPay: '950.25' }, record)).toEqual({ ok: true, body: { id: 'load-1', financials: { driverPay: '950.25' } } });
  });

  it('creates versioned vehicles and keeps legacy financial writes in dollars', () => {
    const result = buildLoadEditorWrite(createValues(), null);
    expect(result).toMatchObject({ ok: true, body: { loadNumber: 'REF-2', schemaVersion: 2, declaredVehicleCount: 1, financials: { grossRate: '1250.50', driverPay: '1000.00' } } });
  });

  it('records operator-entered creation mileage as manual', () => {
    expect(buildLoadEditorWrite({ ...createValues(), distanceMiles: '350' }, null)).toMatchObject({
      ok: true, body: { distanceMiles: 350, milesSource: 'manual' },
    });
  });

  it('requires a stable reference, valid pickup day and complete create money', () => {
    const result = buildLoadEditorWrite({ ...createValues(), loadNumber: ' ', pickupDate: '2026-02-30', grossRate: '' }, null);
    expect(result).toMatchObject({ ok: false, errors: { loadNumber: expect.any(String), pickupDate: expect.any(String), grossRate: expect.any(String) } });
  });

  it.each(['12-15', 'NaN', '-1', '1.999', 'Infinity', '21474836.48', ''])('rejects unreadable or unsupported dollars %s', (value) => {
    expect(editorAmountCents(value)).toBeNull();
  });

  it('allows intentional zero, rejects overpay, and requires both amounts when adding missing financials', () => {
    expect(editorAmountCents('0')).toBe(0);
    expect(buildLoadEditorWrite({ ...createValues(), driverPay: '2000' }, null)).toMatchObject({ ok: false, errors: { driverPay: expect.any(String) } });
    const missing = { ...record, financials: null };
    expect(buildLoadEditorWrite({ ...loadEditorDefaults(missing), grossRate: '1000' }, missing)).toMatchObject({ ok: false, errors: { driverPay: expect.any(String) } });
  });

  it('uses integer cents for COP collection and requires the amount', () => {
    expect(buildLoadEditorWrite({ ...createValues(), paymentMethod: 'COP', collectionAmount: '' }, null)).toMatchObject({ ok: false, errors: { collectionAmount: expect.any(String) } });
    expect(buildLoadEditorWrite({ ...createValues(), paymentMethod: 'COP', collectionAmount: '250.15' }, null)).toMatchObject({ ok: true, body: { collectionAmountCents: 25015 } });
  });

  it('never sends the existing vehicle manifest through load PATCH', () => {
    const values = { ...loadEditorDefaults(record), vehicles: [], origin: 'Trenton' };
    expect(buildLoadEditorWrite(values, record)).toEqual({ ok: true, body: { id: 'load-1', origin: 'Trenton' } });
  });

  it('uses documented nullable clears and the assignment clear sentinel', () => {
    const values = { ...loadEditorDefaults(record), loadNumber: '', specialInstructions: '', distanceMiles: '', driverId: '' };
    expect(buildLoadEditorWrite(values, record)).toEqual({ ok: true, body: { id: 'load-1', loadNumber: null, specialInstructions: null, distanceMiles: null, driverId: '' } });
  });

  it('limits new manifests to 1 through 12 rows', () => {
    const values = createValues();
    expect(buildLoadEditorWrite({ ...values, vehicles: [] }, null)).toMatchObject({ ok: false });
    expect(buildLoadEditorWrite({ ...values, vehicles: Array(13).fill(values.vehicles[0]) }, null)).toMatchObject({ ok: false });
    expect(buildLoadEditorWrite({ ...values, vehicles: Array(12).fill(values.vehicles[0]) }, null)).toMatchObject({ ok: true });
  });
});
