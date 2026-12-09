/** Bounded Telegram file-body reader. Keeps the deadline active after headers. */
import "server-only";

import { TimeoutError } from "@/lib/fetch-timeout";

export const TELEGRAM_FILE_DOWNLOAD_TIMEOUT_MS = 30_000;
export const TELEGRAM_FILE_METADATA_TIMEOUT_MS = 15_000;

export class TelegramFileTooLargeError extends Error {
  constructor() {
    super("File too large (Max 10MB)");
    this.name = "TelegramFileTooLargeError";
  }
}

function declaredContentLength(response: Response): number | null {
  const value = response.headers.get("content-length");
  if (value == null || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function readBeforeAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    return Promise.reject(new TimeoutError("Telegram file download timed out"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
      reject(new TimeoutError("Telegram file download timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function jsonBeforeAbort(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    return Promise.reject(new TimeoutError("Telegram file metadata timed out"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      void response.body?.cancel().catch(() => undefined);
      reject(new TimeoutError("Telegram file metadata timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    response.json().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/** Fetch and consume Telegram's getFile response under one total deadline. */
export async function fetchTelegramFilePath(
  url: string,
  timeoutMs = TELEGRAM_FILE_METADATA_TIMEOUT_MS
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Telegram getFile failed: ${response.status}`);
    }
    const metadata = await jsonBeforeAbort(response, controller.signal);
    const result = metadata && typeof metadata === "object"
      ? (metadata as { result?: unknown }).result
      : null;
    const filePath = result && typeof result === "object"
      ? (result as { file_path?: unknown }).file_path
      : null;
    if (typeof filePath !== "string" || filePath.trim() === "") {
      const description = metadata && typeof metadata === "object"
        ? (metadata as { description?: unknown }).description
        : null;
      throw new Error(
        `getFile returned no file_path (${JSON.stringify(description ?? "invalid response")})`
      );
    }
    return filePath;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new TimeoutError(`Telegram file metadata timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch a Telegram file under one connect+headers+body deadline and stop reading
 * as soon as the byte cap is crossed. The URL can contain the bot token, so no
 * thrown error includes the URL.
 */
export async function downloadTelegramFileBytes(
  url: string,
  maxBytes: number,
  timeoutMs = TELEGRAM_FILE_DOWNLOAD_TIMEOUT_MS
): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Telegram file download failed: ${response.status}`);
    }
    const declared = declaredContentLength(response);
    if (declared != null && declared > maxBytes) {
      controller.abort();
      throw new TelegramFileTooLargeError();
    }
    if (!response.body) {
      throw new Error("Telegram file download returned no body");
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await readBeforeAbort(reader, controller.signal);
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => undefined);
        throw new TelegramFileTooLargeError();
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, totalBytes);
  } catch (error) {
    if (controller.signal.aborted && !(error instanceof TelegramFileTooLargeError)) {
      throw new TimeoutError(`Telegram file download timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
