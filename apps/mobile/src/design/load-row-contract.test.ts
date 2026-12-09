import { describe, expect, it } from 'vitest';
import { cents } from '@/domain/format';
import type { MobileLoad } from '@/domain/types';
import {
  EXCEPTION_SHORT_FORMS,
  EXCEPTION_WORD_BUDGET,
  GENERIC_EXCEPTION_WORD,
  loadDateRange,
  loadExceptionWord,
  loadRowModel,
  shortExceptionWord,
  stopDotTone,
} from './load-row-contract';

function load(overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    id: 'load-1',
    loadNumber: 'BC-10482',
    status: 'InTransit',
    origin: 'Manheim, PA',
    destination: 'Raleigh, NC',
    originAddress: null,
    destinationAddress: null,
    originContact: null,
    destinationContact: null,
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: '2026-07-24T13:00:00.000Z',
    deliveryDate: null,
    promisedDeliveryDate: '2026-07-25T13:00:00.000Z',
    vehicleInfo: '2024 BMW X5',
    vehicleColor: null,
    vehicleType: null,
    vin: null,
    vinLast6: null,
    vehicles: [],
    customerName: 'Acme Auto Logistics',
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: null,
    delayReason: null,
    driver: { id: 'driver-1', name: 'Marcus Reed', phone: null },
    isCod: false,
    driverPayCents: null,
    codAmountCents: null,
    grossRateCents: null,
    invoiceStatus: null,
    dueDate: null,
    paidAmountCents: null,
    inspection: null,
    ...overrides,
  } as unknown as MobileLoad;
}

describe('loadDateRange', () => {
  it('collapses a same-month pickup/delivery into one abbreviated month', () => {
    expect(
      loadDateRange('2026-07-24T13:00:00.000Z', '2026-07-25T13:00:00.000Z')
    ).toBe('Jul 24–25');
  });

  it('names both months when the range crosses one', () => {
    expect(
      loadDateRange('2026-07-30T13:00:00.000Z', '2026-08-02T13:00:00.000Z')
    ).toBe('Jul 30 – Aug 2');
  });

  it('falls back to a single date when only one side is known', () => {
    expect(loadDateRange('2026-07-24T13:00:00.000Z', null)).toBe('Jul 24');
    expect(loadDateRange(null, '2026-07-25T13:00:00.000Z')).toBe('Jul 25');
  });

  it('is null when neither side is known', () => {
    expect(loadDateRange(null, null)).toBeNull();
  });

  it('parses the day-string prefix directly, never drifting a day across a TZ', () => {
    // A UTC midnight timestamp on the last day of a month must not roll over.
    expect(loadDateRange('2026-01-31T00:00:00.000Z', null)).toBe('Jan 31');
  });
});

describe('loadExceptionWord', () => {
  it('shows a real delay reason verbatim — the office wrote it, never recategorized', () => {
    expect(
      loadExceptionWord(load({ delayReason: 'Auction release pending' }))
    ).toBe('Auction release pending');
  });

  it('falls back to "COD due" for an unresolved COD load with no delay reason', () => {
    expect(loadExceptionWord(load({ isCod: true, status: 'InTransit' }))).toBe(
      'COD due'
    );
  });

  it('never claims COD is due once the load has delivered', () => {
    expect(
      loadExceptionWord(load({ isCod: true, status: 'Delivered' }))
    ).toBeNull();
  });

  it('is null for an ordinary load with neither signal', () => {
    expect(loadExceptionWord(load())).toBeNull();
  });

  it('a real delay reason wins over COD when both are present', () => {
    expect(
      loadExceptionWord(
        load({ isCod: true, status: 'InTransit', delayReason: 'Gate closed early' })
      )
    ).toBe('Gate closed early');
  });
});

describe('loadRowModel', () => {
  it('titles the row with the load number and the route, arrow-joined', () => {
    const row = loadRowModel(load(), { money: cents(90000), showDriver: true });
    expect(row.title).toBe('BC-10482 · Manheim, PA → Raleigh, NC');
  });

  it('falls back to "Unnumbered" when the load has no number', () => {
    const row = loadRowModel(load({ loadNumber: null }), {
      money: null,
      showDriver: false,
    });
    expect(row.title).toBe('Unnumbered · Manheim, PA → Raleigh, NC');
  });

  it('the meta line leads with status, then vehicle, then driver, then dates', () => {
    const row = loadRowModel(load(), { money: cents(90000), showDriver: true });
    expect(row.meta).toBe('In Transit · 2024 BMW X5 · Marcus Reed · Jul 24–25');
  });

  it('omits the driver name when showDriver is false — the driver reading their own list', () => {
    const row = loadRowModel(load(), { money: cents(90000), showDriver: false });
    expect(row.meta).toBe('In Transit · 2024 BMW X5 · Jul 24–25');
  });

  it('falls back to a pluralized vehicle count when there is no vehicleInfo string', () => {
    const row = loadRowModel(
      load({ vehicleInfo: null, vehicles: [{}, {}, {}, {}] as MobileLoad['vehicles'] }),
      { money: null, showDriver: false }
    );
    expect(row.meta).toContain('4 vehicles');
  });

  it('appends nextAction to the end of the meta line, never a separate band', () => {
    const row = loadRowModel(load(), {
      money: null,
      nextAction: 'Arrived — start delivery',
      showDriver: false,
    });
    expect(row.meta).toBe('In Transit · 2024 BMW X5 · Jul 24–25 · Arrived — start delivery');
  });

  it('shortens the drawn exception word but keeps the office wording as the detail', () => {
    const row = loadRowModel(load({ delayReason: 'Auction release pending' }), {
      money: cents(90000),
      showDriver: false,
    });
    // A4: the long form is what pushed "Baltimore, MD" out of the title.
    expect(row.exceptionWord).toBe('Auction hold');
    expect(row.exceptionDetail).toBe('Auction release pending');
    expect(row.money).toBe('$900');
  });

  it('leaves a row with no exception with neither a word nor a detail', () => {
    const row = loadRowModel(load(), { money: cents(90000), showDriver: false });
    expect(row.exceptionWord).toBeNull();
    expect(row.exceptionDetail).toBeNull();
  });

  it('passes COD through as both the word and the detail', () => {
    const row = loadRowModel(load({ isCod: true, status: 'Pending' }), {
      money: cents(115000),
      showDriver: false,
    });
    expect(row.exceptionWord).toBe('COD due');
    expect(row.exceptionDetail).toBe('COD due');
  });
});

describe('shortExceptionWord — the row\'s amber slot is capped at two words', () => {
  function words(text: string): number {
    return text.trim().split(/\s+/).filter(Boolean).length;
  }

  it('maps a reviewed long reason to its short form', () => {
    expect(shortExceptionWord('Auction release pending')).toBe('Auction hold');
  });

  it('matches the table case-insensitively and ignores surrounding whitespace', () => {
    expect(shortExceptionWord('  AUCTION RELEASE PENDING ')).toBe('Auction hold');
  });

  it('shows a short reason verbatim — the office keeps its own words', () => {
    expect(shortExceptionWord('COD due')).toBe('COD due');
    expect(shortExceptionWord('Late')).toBe('Late');
  });

  it('falls back to the generic category instead of inventing a paraphrase', () => {
    // Never machine-clip an unknown sentence into a claim nobody made (C-31).
    expect(shortExceptionWord('Consignee refused delivery this morning')).toBe(
      GENERIC_EXCEPTION_WORD
    );
  });

  it('treats blank and null reasons as no exception at all', () => {
    expect(shortExceptionWord(null)).toBeNull();
    expect(shortExceptionWord('   ')).toBeNull();
  });

  it('never returns more than the budget, for any table entry or fallback', () => {
    for (const value of Object.values(EXCEPTION_SHORT_FORMS)) {
      expect(words(value)).toBeLessThanOrEqual(EXCEPTION_WORD_BUDGET);
    }
    expect(words(GENERIC_EXCEPTION_WORD)).toBeLessThanOrEqual(EXCEPTION_WORD_BUDGET);
  });

  it('keys the table in lower case so a lookup can never silently miss', () => {
    for (const key of Object.keys(EXCEPTION_SHORT_FORMS)) {
      expect(key).toBe(key.toLowerCase());
    }
  });
});

describe('stopDotTone — the route rail colours state, not stop type', () => {
  it('is muted for an ordinary stop, at either end of the route', () => {
    expect(stopDotTone(undefined)).toBe('muted');
    expect(stopDotTone({})).toBe('muted');
    expect(stopDotTone({ completed: false, exception: false })).toBe('muted');
  });

  it('is green only when the stop is completed', () => {
    expect(stopDotTone({ completed: true })).toBe('success');
  });

  it('is amber only when the stop carries a real exception', () => {
    expect(stopDotTone({ exception: true })).toBe('warning');
  });

  it('lets an exception outrank completion — a done stop with a problem still needs you', () => {
    expect(stopDotTone({ completed: true, exception: true })).toBe('warning');
  });
});
