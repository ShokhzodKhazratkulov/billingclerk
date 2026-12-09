import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import type { OfflineCommand } from './store';
import {
  beforeInspectionQaCommand,
  inspectionQaNetworkOffline,
  PHASE5_QA_CONTROL_KEY,
  PHASE5_QA_LEDGER_KEY,
  shouldFailNextInspectionStoreWrite,
} from './qa';

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
}));
const runtimeModes = vi.hoisted(() => ({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: true,
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => nativeState.values[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: runtimeModes,
}));

function command(kind: OfflineCommand['kind']): OfflineCommand {
  return {
    id: 'command-1',
    sessionKey: 'load-1:vehicle-1:Pickup',
    kind,
    entityId: 'photo-1',
    requestId: `request-${kind}`,
    status: 'syncing',
    attempts: 1,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    refusalResumedAt: null,
    supersededAt: null,
    signerName: null,
    resultId: null,
    createdAt: '2026-07-27T12:00:00.000Z',
    updatedAt: '2026-07-27T12:00:00.000Z',
    completedAt: null,
  };
}

function setControl(value: object) {
  nativeState.values[PHASE5_QA_CONTROL_KEY] = JSON.stringify(value);
}

beforeEach(() => {
  runtimeModes.phase5Qa = true;
  nativeState.values = {};
});

describe('signed Release Phase 5 QA controls', () => {
  it('reports a durable forced-offline state only in the opted-in build', async () => {
    setControl({ networkOffline: true });
    expect(await inspectionQaNetworkOffline()).toBe(true);

    runtimeModes.phase5Qa = false;
    expect(await inspectionQaNetworkOffline()).toBe(false);
  });

  it('consumes one transient failure and then permits the same command', async () => {
    setControl({
      fault: { kind: 'upload-evidence', mode: 'transient', remaining: 1 },
    });
    const upload = command('upload-evidence');

    await expect(beforeInspectionQaCommand(upload)).rejects.toBeInstanceOf(
      TypeError
    );
    await expect(beforeInspectionQaCommand(upload)).resolves.toBeUndefined();
    const ledger = JSON.parse(nativeState.values[PHASE5_QA_LEDGER_KEY] ?? '{}');
    expect(ledger.commands[upload.requestId]).toMatchObject({ attempts: 2 });
  });

  it('models server acceptance followed by a lost acknowledgement once', async () => {
    setControl({
      fault: { kind: 'upload-evidence', mode: 'lost-ack', remaining: 1 },
    });
    const upload = command('upload-evidence');

    await expect(beforeInspectionQaCommand(upload)).rejects.toBeInstanceOf(
      TypeError
    );
    await expect(beforeInspectionQaCommand(upload)).resolves.toBeUndefined();
    const ledger = JSON.parse(nativeState.values[PHASE5_QA_LEDGER_KEY] ?? '{}');
    expect(ledger.commands[upload.requestId]).toEqual({
      kind: 'upload-evidence',
      attempts: 2,
      acceptedEffects: 1,
    });
  });

  it('injects authentication and token-expiry status boundaries', async () => {
    setControl({
      fault: { kind: 'save-fields', mode: 'authentication', remaining: 1 },
    });
    await expect(beforeInspectionQaCommand(command('save-fields'))).rejects.toMatchObject({
      status: 401,
    } satisfies Partial<ApiRequestError>);

    setControl({
      fault: { kind: 'upload-damage', mode: 'token-expired', remaining: 1 },
    });
    await expect(
      beforeInspectionQaCommand(command('upload-damage'))
    ).rejects.toMatchObject({ status: 404 } satisfies Partial<ApiRequestError>);
  });

  it('consumes the next durable-store write failure exactly once', async () => {
    setControl({ failNextStoreWrite: true });
    expect(await shouldFailNextInspectionStoreWrite()).toBe(true);
    expect(await shouldFailNextInspectionStoreWrite()).toBe(false);
  });
});
