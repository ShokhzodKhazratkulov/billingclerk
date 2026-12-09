import { describe, expect, it } from 'vitest';
import type {
  MobileInspectionSummary,
  MobileLoad,
  MobileVehicle,
  MobileVehicleException,
} from '@/domain/types';
import { stopAccountabilitySentence } from '@/screens/stop-workspace-contract';
import {
  STOP_CLOSEOUT_COPY,
  stopCloseoutModel,
  type CodGate,
  type CloseoutRefusal,
} from './stop-closeout-model';

function vehicle(
  id: string,
  overrides: Partial<MobileVehicle> = {}
): MobileVehicle {
  return {
    id,
    vehicleInfo: '2019 Ford F-150',
    rawVin: null,
    vehicleColor: null,
    vinLast6: id.toUpperCase().padStart(6, '0').slice(-6),
    ...overrides,
  };
}

function waived(id: string): MobileVehicle {
  return vehicle(id, {
    exception: {
      id: `exc-${id}`,
      vehicleId: id,
      code: 'VehicleMissing',
      status: 'Waived',
      summary: 'Not at this facility',
      reportedAt: '2026-08-14T11:00:00.000Z',
      waivedAt: '2026-08-14T12:30:00.000Z',
      waiveReason: 'Auction releases it next run',
    } satisfies MobileVehicleException,
  });
}

function signed(
  vehicleId: string | null,
  phase: 'Pickup' | 'Delivery'
): MobileInspectionSummary {
  return {
    id: `insp-${vehicleId ?? 'legacy'}`,
    status: 'Active',
    vehicleId,
    pickupSignedAt: phase === 'Pickup' ? '2026-08-14T12:00:00.000Z' : null,
    deliverySignedAt: phase === 'Delivery' ? '2026-08-14T12:00:00.000Z' : null,
  };
}

function load(overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    id: 'load-1',
    origin: 'Manheim Newburgh',
    destination: 'Richmond, VA',
    vehicleInfo: null,
    vinLast6: null,
    vehicles: [],
    inspections: [],
    inspection: null,
    loadExceptions: [],
    isCod: false,
    codAmountCents: null,
    workflow: { state: 'VinVerified' },
    ...overrides,
  } as unknown as MobileLoad;
}

function model(
  overrides: Partial<MobileLoad>,
  options: {
    phase?: 'Pickup' | 'Delivery';
    locallyAccounted?: string[];
    marks?: number;
    vehiclesWithMarks?: number;
    markCounts?: [string, number][];
    cod?: CodGate;
    refusal?: CloseoutRefusal | null;
    deviceName?: string;
  } = {}
) {
  return stopCloseoutModel({
    load: load(overrides),
    phase: options.phase ?? 'Pickup',
    locallyAccounted: new Set(options.locallyAccounted ?? []),
    conditionSummary: {
      marks: options.marks ?? 0,
      vehiclesWithMarks: options.vehiclesWithMarks ?? 0,
    },
    markCounts: new Map(options.markCounts ?? []),
    cod: options.cod ?? 'unknown',
    refusal: options.refusal ?? null,
    deviceName: options.deviceName ?? 'iPhone',
  });
}

describe('the one accountability sentence attributes every clause', () => {
  it('reports the server, this device, and dispatch separately, in one line', () => {
    const result = model(
      {
        vehicles: [vehicle('v1'), vehicle('v2'), waived('v3')],
        inspections: [signed('v1', 'Pickup')],
      },
      { locallyAccounted: ['v2'] }
    );
    // Three clauses, one sentence, one screen — the composer both stop
    // surfaces share, so neither can word the two authorities its own way.
    expect(result.accountabilityLine).toBe(
      stopAccountabilitySentence(result.accountability, 'iPhone')
    );
    expect(result.accountabilityLine).toBe(
      '1 of 3 confirmed by the office · 1 saved on this iPhone · 1 released by dispatch'
    );
  });

  it('never folds a released vehicle into the confirmed count', () => {
    const result = model({
      vehicles: [vehicle('v1'), waived('v2')],
      inspections: [signed('v1', 'Pickup')],
    });
    expect(result.accountability.confirmed).toBe(1);
    expect(result.accountabilityLine).toContain('1 of 2 confirmed by the office');
    expect(result.accountabilityLine).not.toContain('2 of 2');
  });

  it('says the sync fact ONCE — the model exposes no second copy of it', () => {
    // D1-1, in the only form a node suite can hold: four components narrated
    // "not sent yet" on this screen, three of them reading fields off THIS
    // model (`summaryLines` twice over, the refusal banner once). A model
    // that grows a second phrasing of the same fact is how it comes back.
    const result = model(
      { vehicles: [vehicle('v1')], inspections: [] },
      { locallyAccounted: ['v1'] }
    );
    expect(result).not.toHaveProperty('summaryLines');
    const said = JSON.stringify({
      line: result.accountabilityLine,
      condition: result.conditionLine,
      notes: result.notes,
    });
    expect(said.match(/saved on this iPhone/g)).toHaveLength(1);
  });
});

describe('the primary explains what it will send (D1-6)', () => {
  it('captions the enabled primary with the queued inspections it releases', () => {
    // The screen reads "0 of 1 confirmed by the office" and the button is
    // live. That is intended — the confirms are queued here and the server
    // re-checks them — and this is the sentence that says so.
    const result = model(
      { vehicles: [vehicle('v1')], inspections: [] },
      { locallyAccounted: ['v1'] }
    );
    expect(result.accountability.confirmed).toBe(0);
    expect(result.action.enabled).toBe(true);
    expect(result.action.caption).toBe(
      'Sends 1 inspection saved on this iPhone'
    );
  });

  it('pluralises on the count, not on a guess', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')], inspections: [] },
      { locallyAccounted: ['v1', 'v2'] }
    );
    expect(result.action.caption).toBe(
      'Sends 2 inspections saved on this iPhone'
    );
  });

  it('captions nothing when the office has already confirmed everything', () => {
    const result = model({
      vehicles: [vehicle('v1')],
      inspections: [signed('v1', 'Pickup')],
    });
    expect(result.action.enabled).toBe(true);
    expect(result.action.caption).toBeNull();
  });

  it('captions nothing while the action is refused — it sends nothing', () => {
    const result = model({ vehicles: [vehicle('v1')], inspections: [] });
    expect(result.action.enabled).toBe(false);
    expect(result.action.disabledReason).toBe(STOP_CLOSEOUT_COPY.awaiting(1));
    expect(result.action.caption).toBeNull();
  });
});

describe('the clean claim', () => {
  it('is unqualified only when this device inspected every accounted car', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')] },
      { locallyAccounted: ['v1', 'v2'] }
    );
    expect(result.conditionIsDeviceScoped).toBe(false);
    expect(result.conditionLine).toBe(STOP_CLOSEOUT_COPY.cleanAll(2));
  });

  it('narrows to this device when a car was signed somewhere else', () => {
    // The sentence survives onto a bill of lading. Three cars signed on another
    // phone left no marks HERE, and saying they are clean asserts a fact from
    // an absence of evidence.
    const result = model(
      {
        vehicles: [vehicle('v1'), vehicle('v2'), vehicle('v3')],
        inspections: [
          signed('v1', 'Pickup'),
          signed('v2', 'Pickup'),
          signed('v3', 'Pickup'),
        ],
      },
      { locallyAccounted: [] }
    );
    expect(result.conditionIsDeviceScoped).toBe(true);
    expect(result.conditionLine).toBe(STOP_CLOSEOUT_COPY.cleanOnDevice(3));
    expect(result.conditionLine).toContain('on this device');
  });

  it('says the marks instead of any clean claim once marks exist', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')] },
      { locallyAccounted: ['v1', 'v2'], marks: 2, vehiclesWithMarks: 1 }
    );
    expect(result.conditionLine).toBe(STOP_CLOSEOUT_COPY.marks(2, 1));
    expect(result.conditionIsDeviceScoped).toBe(false);
  });

  it('ignores a released car when deciding whether the claim is local', () => {
    // Nobody inspected it, so it is not part of a condition claim either way.
    const result = model(
      { vehicles: [vehicle('v1'), waived('v2')] },
      { locallyAccounted: ['v1'] }
    );
    expect(result.conditionIsDeviceScoped).toBe(false);
  });
});

describe('rows', () => {
  it('puts the damaged car first and leaves the clean ones collapsed', () => {
    const vehicles = Array.from({ length: 9 }, (_, index) =>
      vehicle(`v${index + 1}`)
    );
    const result = model(
      { vehicles },
      {
        locallyAccounted: vehicles.map((item) => item.id),
        marks: 2,
        vehiclesWithMarks: 1,
        markCounts: [['v7', 2]],
      }
    );
    expect(result.rows).toHaveLength(9);
    expect(result.rows[0].id).toBe('v7');
    expect(result.rows.filter((row) => row.defaultExpanded)).toHaveLength(1);
    expect(result.rows.filter((row) => row.tone === 'clean')).toHaveLength(8);
  });

  it('keeps manifest order among rows of the same weight', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2'), vehicle('v3')] },
      { locallyAccounted: ['v1', 'v2', 'v3'] }
    );
    expect(result.rows.map((row) => row.id)).toEqual(['v1', 'v2', 'v3']);
  });

  it('draws a released car apart from a damaged one', () => {
    const result = model(
      { vehicles: [vehicle('v1'), waived('v2')] },
      { locallyAccounted: ['v1'], markCounts: [['v1', 1]] }
    );
    const released = result.rows.find((row) => row.id === 'v2');
    expect(released?.tone).toBe('info');
    expect(released?.detail).toBe('Auction releases it next run');
  });
});

describe('money', () => {
  it('renders every authoritative cent', () => {
    const result = model({ isCod: true, codAmountCents: 124999 as never }, { phase: 'Delivery' });
    expect(result.cod?.amount).toBe('$1,249.99');
    // The whole-dollar formatter would say $1,250 — D-2026-0729-3 / C-5.
    expect(result.cod?.amount).not.toBe('$1,250');
  });

  it('draws no COD block at all on a load that is not COD', () => {
    expect(model({ isCod: false }).cod).toBeNull();
  });
});

describe('the COD gate', () => {
  it('blocks the action only once the server has said no report exists', () => {
    const result = model(
      { isCod: true, codAmountCents: 50000 as never, vehicles: [vehicle('v1')] },
      { phase: 'Delivery', locallyAccounted: ['v1'], cod: 'owed' }
    );
    expect(result.cod?.blocking).toBe(true);
    expect(result.action.enabled).toBe(false);
    expect(result.action.disabledReason).toBe(STOP_CLOSEOUT_COPY.codBlocked);
  });

  it('does not block while the answer is unknown', () => {
    // A phone with no signal cannot know whether the report was filed. Treating
    // unknown as owed disables the driver's one action on every stop out of
    // coverage, on loads with no COD problem at all.
    const result = model(
      { isCod: true, codAmountCents: 50000 as never, vehicles: [vehicle('v1')] },
      { phase: 'Delivery', locallyAccounted: ['v1'], cod: 'unknown' }
    );
    expect(result.cod?.blocking).toBe(false);
    expect(result.action.enabled).toBe(true);
  });

  it('opens once a report exists', () => {
    const result = model(
      { isCod: true, codAmountCents: 50000 as never, vehicles: [vehicle('v1')] },
      { phase: 'Delivery', locallyAccounted: ['v1'], cod: 'satisfied' }
    );
    expect(result.action.enabled).toBe(true);
  });

  it('says the server owns the decision', () => {
    const result = model(
      { isCod: true, codAmountCents: 50000 as never },
      { phase: 'Delivery', cod: 'owed' }
    );
    expect(result.cod?.detail).toContain(STOP_CLOSEOUT_COPY.codAuthority);
  });
});

describe('the action', () => {
  it('is held shut while a vehicle is still owed, and names it', () => {
    const result = model({ vehicles: [vehicle('v1'), vehicle('v2')] });
    expect(result.action.enabled).toBe(false);
    expect(result.action.disabledReason).toBe(STOP_CLOSEOUT_COPY.awaiting(2));
  });

  it('opens on evidence this device holds', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')] },
      { locallyAccounted: ['v1', 'v2'] }
    );
    expect(result.action.enabled).toBe(true);
    expect(result.action.requiresConnectivity).toBe(false);
  });

  it('requires connectivity when nothing local carries the stop', () => {
    // `assertStopCloseout` has no session to write, so the confirm cannot ride
    // the outbox and has to be sent in the foreground.
    const result = model({
      vehicles: [vehicle('v1')],
      inspections: [signed('v1', 'Pickup')],
    });
    expect(result.action.enabled).toBe(true);
    expect(result.action.requiresConnectivity).toBe(true);
    expect(result.notes[0]).toBe(STOP_CLOSEOUT_COPY.otherDevice);
  });
});

describe('what this phase cannot compute', () => {
  it('says why no keys line is drawn at pickup', () => {
    const result = model({ vehicles: [vehicle('v1')] }, { phase: 'Pickup' });
    expect(result.notes).toContain(STOP_CLOSEOUT_COPY.keysNote);
  });

  it('draws no keys note at delivery, where the fields exist', () => {
    const result = model({ vehicles: [vehicle('v1')] }, { phase: 'Delivery' });
    expect(result.notes).not.toContain(STOP_CLOSEOUT_COPY.keysNote);
  });

  it('never claims this is the only way the load can complete', () => {
    // `POST /api/tma/start`, `POST /api/tma/deliver` and `PUT /api/loads` all
    // reach Delivered with weaker checks, owner-accepted.
    const result = model({ vehicles: [vehicle('v1')] });
    expect(result.notes).toContain(STOP_CLOSEOUT_COPY.officeNote);
    expect(result.notes.join(' ')).not.toMatch(/only way|cannot be completed/);
  });

  it('warns the evidence door closes', () => {
    expect(model({ vehicles: [vehicle('v1')] }).notes).toContain(
      STOP_CLOSEOUT_COPY.oneWay
    );
  });
});

describe('a server refusal', () => {
  it('renders the missing angles and offers another push', () => {
    const result = model(
      { vehicles: [vehicle('v1')] },
      {
        locallyAccounted: ['v1'],
        refusal: {
          reason: 'insufficient_evidence',
          detail: { missingAngles: ['rear', 'driver-side'] },
          error: 'Missing required photos',
        },
      }
    );
    expect(result.refusal?.missingAngles).toEqual(['rear', 'driver-side']);
    expect(result.refusal?.retryable).toBe(true);
    expect(result.refusal?.audience).toBe('driver-acts');
  });

  it('falls back to the server prose for a reason this build has never seen', () => {
    // A server that grows a reason must not make an older binary invent a
    // sentence about it.
    const result = model(
      { vehicles: [vehicle('v1')] },
      {
        locallyAccounted: ['v1'],
        refusal: {
          reason: 'some_future_reason',
          detail: null,
          error: 'The server said something new',
        },
      }
    );
    expect(result.refusal?.headline).toBe('The server said something new');
    expect(result.refusal?.audience).toBe('unknown');
    expect(result.refusal?.retryable).toBe(false);
  });

  it('offers no retry on a refusal only dispatch can clear', () => {
    const result = model(
      { vehicles: [waived('v1')] },
      {
        refusal: {
          reason: 'all_vehicles_waived',
          detail: null,
          error: 'Every vehicle waived',
        },
      }
    );
    expect(result.refusal?.audience).toBe('waiting');
    expect(result.refusal?.retryable).toBe(false);
  });

  it('is absent when the stop has not been refused', () => {
    expect(model({ vehicles: [vehicle('v1')] }).refusal).toBeNull();
  });

  it('tells the truth when this device already holds a signed session the server has not synced yet (M-32)', () => {
    // Store truth: every vehicle this device is accounting for is locally
    // accounted (signed here), nothing is left `awaiting` — the refusal
    // reason is `inspection_missing`, which is the SERVER's word for "not
    // inspected," and this device knows that is not what happened.
    const result = model(
      { vehicles: [vehicle('v1')] },
      {
        locallyAccounted: ['v1'],
        refusal: {
          reason: 'inspection_missing',
          detail: null,
          error: '1 vehicle still need evidence before this load can advance.',
        },
      }
    );
    expect(result.refusal?.headline).toBe(STOP_CLOSEOUT_COPY.signedNotSent);
    expect(result.refusal?.headline).not.toMatch(/still needs its inspection/);
    expect(result.refusal?.audience).toBe('waiting');
  });

  it('keeps the server "still needs its inspection" wording when this device is NOT holding a signed session for the awaiting car', () => {
    // The other side of M-32: a genuinely unsigned car must still read as
    // unsigned. Nobody has locally accounted for `v1`, so `awaiting` is
    // non-empty and the refusal is not a sync-pending one.
    const result = model(
      { vehicles: [vehicle('v1')] },
      {
        refusal: {
          reason: 'inspection_missing',
          detail: null,
          error: '1 vehicle still need evidence before this load can advance.',
        },
      }
    );
    expect(result.refusal?.headline).not.toBe(STOP_CLOSEOUT_COPY.signedNotSent);
  });

  it('falls back to the refusal\'s own server prose as `detail`, never the COD authority sentence (M-36)', () => {
    // A load with no COD at all must never see the COD authority sentence —
    // it used to be the unconditional fallback for EVERY refusal's detail,
    // regardless of `load.isCod`.
    const result = model(
      { vehicles: [vehicle('v1')], isCod: false },
      {
        locallyAccounted: ['v1'],
        refusal: {
          reason: 'some_future_reason',
          detail: null,
          error: 'The server said something new',
        },
      }
    );
    expect(result.cod).toBeNull();
    // The headline already carries the server's whole sentence here (no
    // `known` copy exists for this reason), so there is nothing left to add —
    // and, either way, never the COD authority sentence.
    expect(result.refusal?.detail).toBeNull();
  });

  it('adds the refusal detail only when the server said something the headline did not already say', () => {
    const result = model(
      { vehicles: [vehicle('v1')] },
      {
        locallyAccounted: ['v1'],
        refusal: {
          reason: 'insufficient_evidence',
          detail: { missingAngles: ['rear'] },
          error: 'Missing required photos: rear',
        },
      }
    );
    // `insufficient_evidence` has known copy, so the headline is OUR
    // sentence and the server's own prose is legitimate extra detail.
    expect(result.refusal?.detail).toBe('Missing required photos: rear');
    expect(result.refusal?.detail).not.toContain(STOP_CLOSEOUT_COPY.codAuthority);
  });
});

describe('the legacy single-VIN manifest', () => {
  it('still produces one row and one honest condition line', () => {
    const result = model(
      { vehicles: [], vinLast6: '123456' },
      { locallyAccounted: ['load-1'], markCounts: [['load-1', 3]], marks: 3, vehiclesWithMarks: 1 }
    );
    expect(result.rows).toHaveLength(1);
    // The car leads and the VIN fragment is meta, with the ellipsis that says
    // these are the last six of seventeen. A legacy manifest carries no
    // vehicleInfo, so the title falls back to the neutral noun rather than
    // promoting the identifier into the headline (D1-5).
    expect(result.rows[0].title).toBe('Vehicle');
    expect(result.rows[0].subtitle).toBe('VIN …123456');
    expect(result.rows[0].markCount).toBe(3);
    expect(result.conditionLine).toBe(STOP_CLOSEOUT_COPY.marks(3, 1));
  });
});
