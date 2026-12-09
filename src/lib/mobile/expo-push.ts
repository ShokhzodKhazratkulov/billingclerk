import "server-only";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
const MAX_MESSAGES_PER_REQUEST = 100;
const MAX_RECEIPTS_PER_REQUEST = 1_000;
const MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_DEADLINE_MS = 31_000;
const RETRY_BASE_DELAY_MS = 250;

export interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  sound?: "default";
  data: Record<string, string>;
}

export interface ExpoPushTicketFailure {
  code: string;
  message: string;
}

export interface ExpoPushSendResult {
  invalidTokens: string[];
  receipts: Array<{ id: string; expoPushToken: string }>;
  failures: ExpoPushTicketFailure[];
}

export interface ExpoPushReceiptResult {
  id: string;
  status: "ok" | "error";
  code: string | null;
  message: string | null;
}

export interface ExpoPushRequestOptions {
  fetchImpl?: typeof fetch;
  sleepImpl?: (delayMs: number) => Promise<void>;
  accessToken?: string | null;
  timeoutMs?: number;
  deadlineAt?: number;
  maxAttempts?: number;
  clock?: () => number;
}

export class ExpoPushDeadlineExceededError extends Error {
  constructor() {
    super("Expo push request deadline exceeded");
    this.name = "ExpoPushDeadlineExceededError";
  }
}

class ExpoPushAttemptTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Expo push request attempt timed out after ${timeoutMs}ms`);
    this.name = "ExpoPushAttemptTimeoutError";
  }
}

export function isExpoPushDeadlineExceeded(
  error: unknown
): error is ExpoPushDeadlineExceededError {
  return (
    error instanceof ExpoPushDeadlineExceededError ||
    (error instanceof Error && error.name === "ExpoPushDeadlineExceededError")
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function ticketError(ticket: Record<string, unknown>): ExpoPushTicketFailure {
  const details = record(ticket.details);
  return {
    code:
      typeof details?.error === "string" ? details.error : "UnknownTicketError",
    message:
      typeof ticket.message === "string"
        ? ticket.message
        : "Expo rejected a push notification.",
  };
}

export function parseExpoPushTickets(
  payload: unknown,
  messages: readonly ExpoPushMessage[]
): ExpoPushSendResult {
  const envelope = record(payload);
  if (!envelope || !Array.isArray(envelope.data)) {
    throw new Error("Expo push response did not contain a ticket array");
  }
  if (envelope.data.length !== messages.length) {
    throw new Error("Expo push response ticket count did not match the request");
  }

  const result: ExpoPushSendResult = {
    invalidTokens: [],
    receipts: [],
    failures: [],
  };
  envelope.data.forEach((rawTicket, index) => {
    const ticket = record(rawTicket);
    if (!ticket || (ticket.status !== "ok" && ticket.status !== "error")) {
      throw new Error("Expo push response contained an invalid ticket");
    }
    if (ticket.status === "ok") {
      if (typeof ticket.id !== "string" || ticket.id.length === 0) {
        throw new Error("Expo push success ticket did not contain a receipt ID");
      }
      result.receipts.push({
        id: ticket.id,
        expoPushToken: messages[index].to,
      });
      return;
    }

    const failure = ticketError(ticket);
    if (failure.code === "DeviceNotRegistered") {
      result.invalidTokens.push(messages[index].to);
      return;
    }
    result.failures.push(failure);
  });
  return result;
}

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function cancelResponseBody(response: Response): void {
  // Cancellation is cleanup, not part of delivery correctness. Some custom
  // streams return a promise that never settles from cancel(); awaiting it
  // would let a rejected Expo response escape both the attempt timeout and the
  // absolute worker deadline.
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // A hostile/non-standard Response body must not hide the HTTP failure.
  }
}

async function defaultSleep(delayMs: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

function positiveNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number`);
  }
  return value;
}

function boundedAttempts(requested: number | undefined): number {
  if (requested === undefined) return MAX_ATTEMPTS;
  if (!Number.isInteger(requested) || requested < 1 || requested > MAX_ATTEMPTS) {
    throw new Error(`Expo push maxAttempts must be an integer from 1 to ${MAX_ATTEMPTS}`);
  }
  return requested;
}

function settleBeforeDeadline<T>(input: {
  operation: () => Promise<T>;
  deadlineAt: number;
  clock: () => number;
  timeoutError: () => Error;
  onTimeout?: () => void;
}): Promise<T> {
  const remainingMs = input.deadlineAt - input.clock();
  if (remainingMs <= 0) return Promise.reject(input.timeoutError());

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const rejectForTimeout = () => {
      if (settled) return;
      settled = true;
      input.onTimeout?.();
      reject(input.timeoutError());
    };
    const timeout = setTimeout(rejectForTimeout, Math.max(1, remainingMs));
    let operation: Promise<T>;
    try {
      operation = input.operation();
    } catch (error) {
      settled = true;
      clearTimeout(timeout);
      reject(error);
      return;
    }
    void operation.then(
      (value) => {
        if (settled) return;
        if (input.clock() >= input.deadlineAt) {
          rejectForTimeout();
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      }
    );
  });
}

async function sleepBeforeRetry(input: {
  attempt: number;
  deadlineAt: number;
  clock: () => number;
  sleep: (delayMs: number) => Promise<void>;
}): Promise<void> {
  const requestedDelayMs = RETRY_BASE_DELAY_MS * 2 ** (input.attempt - 1);
  const remainingMs = input.deadlineAt - input.clock();
  if (remainingMs <= 0) throw new ExpoPushDeadlineExceededError();
  const delayMs = Math.min(requestedDelayMs, remainingMs);
  await settleBeforeDeadline({
    operation: () => input.sleep(delayMs),
    deadlineAt: input.deadlineAt,
    clock: input.clock,
    timeoutError: () => new ExpoPushDeadlineExceededError(),
  });
  if (delayMs < requestedDelayMs || input.clock() >= input.deadlineAt) {
    throw new ExpoPushDeadlineExceededError();
  }
}

async function expoPost(
  url: string,
  body: unknown,
  options: ExpoPushRequestOptions
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const accessToken = options.accessToken ?? process.env.EXPO_ACCESS_TOKEN?.trim();
  const clock = options.clock ?? Date.now;
  const timeoutMs = positiveNumber(
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    "Expo push timeoutMs"
  );
  const maxAttempts = boundedAttempts(options.maxAttempts);
  const deadlineAt =
    options.deadlineAt ?? clock() + DEFAULT_DEADLINE_MS;
  if (!Number.isFinite(deadlineAt)) {
    throw new Error("Expo push deadlineAt must be finite");
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const attemptStartedAt = clock();
    if (attemptStartedAt >= deadlineAt) {
      throw new ExpoPushDeadlineExceededError();
    }
    const attemptDeadlineAt = Math.min(
      deadlineAt,
      attemptStartedAt + timeoutMs
    );
    const overallDeadlineIsAttemptLimit = attemptDeadlineAt === deadlineAt;
    const controller = new AbortController();
    const timeoutError = () =>
      overallDeadlineIsAttemptLimit
        ? new ExpoPushDeadlineExceededError()
        : new ExpoPushAttemptTimeoutError(timeoutMs);
    let response: Response;
    try {
      response = await settleBeforeDeadline({
        operation: () =>
          fetchImpl(url, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          }),
        deadlineAt: attemptDeadlineAt,
        clock,
        timeoutError,
        onTimeout: () => controller.abort(),
      });
    } catch (error) {
      if (isExpoPushDeadlineExceeded(error) || attempt === maxAttempts) throw error;
      await sleepBeforeRetry({
        attempt,
        deadlineAt,
        clock,
        sleep: sleepImpl,
      });
      continue;
    }

    if (response.ok) {
      try {
        return await settleBeforeDeadline({
          operation: () => response.json() as Promise<unknown>,
          deadlineAt: attemptDeadlineAt,
          clock,
          timeoutError,
          onTimeout: () => controller.abort(),
        });
      } catch (error) {
        if (isExpoPushDeadlineExceeded(error)) throw error;
        if (!(error instanceof ExpoPushAttemptTimeoutError) || attempt === maxAttempts) {
          throw error;
        }
        await sleepBeforeRetry({
          attempt,
          deadlineAt,
          clock,
          sleep: sleepImpl,
        });
        continue;
      }
    }
    if (!retryableStatus(response.status) || attempt === maxAttempts) {
      cancelResponseBody(response);
      throw new Error(`Expo push request failed (${response.status})`);
    }
    cancelResponseBody(response);
    await sleepBeforeRetry({
      attempt,
      deadlineAt,
      clock,
      sleep: sleepImpl,
    });
  }

  throw new Error("Expo push request exhausted its retry budget");
}

export async function sendExpoPushMessages(
  messages: readonly ExpoPushMessage[],
  options: ExpoPushRequestOptions = {}
): Promise<ExpoPushSendResult> {
  if (messages.length === 0) {
    return { invalidTokens: [], receipts: [], failures: [] };
  }
  if (messages.length > MAX_MESSAGES_PER_REQUEST) {
    throw new Error("Expo push requests may contain at most 100 messages");
  }
  return parseExpoPushTickets(
    await expoPost(EXPO_PUSH_URL, messages, options),
    messages
  );
}

export function parseExpoPushReceipts(
  payload: unknown,
  requestedIds: readonly string[]
): ExpoPushReceiptResult[] {
  const envelope = record(payload);
  const data = record(envelope?.data);
  if (!data) {
    throw new Error("Expo receipt response did not contain a receipt object");
  }
  const requested = new Set(requestedIds);
  const results: ExpoPushReceiptResult[] = [];
  for (const [id, rawReceipt] of Object.entries(data)) {
    if (!requested.has(id)) {
      throw new Error("Expo receipt response contained an unrequested receipt ID");
    }
    const receipt = record(rawReceipt);
    if (!receipt || (receipt.status !== "ok" && receipt.status !== "error")) {
      throw new Error("Expo receipt response contained an invalid receipt");
    }
    if (receipt.status === "ok") {
      results.push({ id, status: "ok", code: null, message: null });
      continue;
    }
    const failure = ticketError(receipt);
    results.push({
      id,
      status: "error",
      code: failure.code,
      message: failure.message,
    });
  }
  return results;
}

export async function getExpoPushReceipts(
  receiptIds: readonly string[],
  options: ExpoPushRequestOptions = {}
): Promise<ExpoPushReceiptResult[]> {
  const uniqueIds = [...new Set(receiptIds)];
  if (uniqueIds.length === 0) return [];
  if (uniqueIds.length !== receiptIds.length) {
    throw new Error("Expo receipt request IDs must be unique");
  }
  if (uniqueIds.length > MAX_RECEIPTS_PER_REQUEST) {
    throw new Error("Expo receipt requests may contain at most 1000 IDs");
  }
  return parseExpoPushReceipts(
    await expoPost(EXPO_RECEIPTS_URL, { ids: uniqueIds }, options),
    uniqueIds
  );
}
