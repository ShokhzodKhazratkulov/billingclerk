import Storage from 'expo-sqlite/kv-store';
import { ApiRequestError } from '@/lib/api-error';
import { mobileRuntimeModes } from '@/lib/runtime-modes';
import type { OfflineCommand, OfflineCommandKind } from './store';

export const PHASE5_QA_CONTROL_KEY = 'billingclerk.phase5.qa.control.v1';
export const PHASE5_QA_LEDGER_KEY = 'billingclerk.phase5.qa.ledger.v1';

type QaFaultMode =
  | 'delay'
  | 'transient'
  | 'authentication'
  | 'token-expired'
  | 'lost-ack';

interface QaControl {
  networkOffline?: boolean;
  failNextStoreWrite?: boolean;
  fault?: {
    kind: OfflineCommandKind;
    mode: QaFaultMode;
    remaining: number;
    delayMs?: number;
  } | null;
}

interface QaLedgerEntry {
  kind: OfflineCommandKind;
  attempts: number;
  acceptedEffects: number;
}

interface QaLedger {
  commands: Record<string, QaLedgerEntry>;
}

function enabled(): boolean {
  return mobileRuntimeModes.phase5Qa;
}

function parseObject<T extends object>(
  raw: string | null,
  fallback: T,
  label: string
): T {
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch (cause) {
    throw new Error(`Phase 5 QA ${label} is unreadable.`, { cause });
  }
  throw new Error(`Phase 5 QA ${label} is unreadable.`);
}

async function readControl(): Promise<QaControl> {
  return parseObject(await Storage.getItem(PHASE5_QA_CONTROL_KEY), {}, 'control');
}

async function writeControl(control: QaControl): Promise<void> {
  await Storage.setItem(PHASE5_QA_CONTROL_KEY, JSON.stringify(control));
}

async function readLedger(): Promise<QaLedger> {
  return parseObject(
    await Storage.getItem(PHASE5_QA_LEDGER_KEY),
    { commands: {} },
    'ledger'
  );
}

async function recordAttempt(command: OfflineCommand): Promise<QaLedger> {
  const ledger = await readLedger();
  const prior = ledger.commands[command.requestId];
  ledger.commands[command.requestId] = {
    kind: command.kind,
    attempts: (prior?.attempts ?? 0) + 1,
    acceptedEffects: prior?.acceptedEffects ?? 0,
  };
  await Storage.setItem(PHASE5_QA_LEDGER_KEY, JSON.stringify(ledger));
  return ledger;
}

export async function inspectionQaNetworkOffline(): Promise<boolean> {
  return enabled() && (await readControl()).networkOffline === true;
}

export async function beforeInspectionQaCommand(
  command: OfflineCommand
): Promise<void> {
  if (!enabled()) return;
  const ledger = await recordAttempt(command);
  const control = await readControl();
  const fault = control.fault;
  if (
    !fault ||
    fault.remaining <= 0 ||
    fault.kind !== command.kind
  ) {
    return;
  }

  fault.remaining -= 1;
  await writeControl(control);
  if (fault.mode === 'delay') {
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.max(100, fault.delayMs ?? 10_000))
    );
    return;
  }
  if (fault.mode === 'lost-ack') {
    const entry = ledger.commands[command.requestId];
    if (entry) entry.acceptedEffects = Math.max(1, entry.acceptedEffects);
    await Storage.setItem(PHASE5_QA_LEDGER_KEY, JSON.stringify(ledger));
    throw new TypeError('Phase 5 QA: acknowledgement was lost after acceptance.');
  }
  if (fault.mode === 'authentication') {
    throw new ApiRequestError(401, 'Phase 5 QA: authentication expired.');
  }
  if (fault.mode === 'token-expired') {
    throw new ApiRequestError(404, 'Phase 5 QA: inspection token expired.');
  }
  throw new TypeError('Phase 5 QA: transient transport failure.');
}

export async function shouldFailNextInspectionStoreWrite(): Promise<boolean> {
  if (!enabled()) return false;
  const control = await readControl();
  if (control.failNextStoreWrite !== true) return false;
  control.failNextStoreWrite = false;
  await writeControl(control);
  return true;
}
