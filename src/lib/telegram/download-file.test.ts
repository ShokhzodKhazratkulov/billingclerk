import { afterEach, describe, expect, it, vi } from "vitest";
import { TimeoutError } from "@/lib/fetch-timeout";
import {
  downloadTelegramFileBytes,
  fetchTelegramFilePath,
  TelegramFileTooLargeError,
} from "./download-file";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("downloadTelegramFileBytes", () => {
  it("keeps one deadline active while getFile metadata JSON is stalled", async () => {
    vi.useFakeTimers();
    const stalled = new ReadableStream<Uint8Array>({ start() {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stalled, { status: 200 }))
    );

    const pending = fetchTelegramFilePath("https://telegram.test/redacted", 50);
    const rejection = expect(pending).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(51);
    await rejection;
  });

  it("reads a valid getFile path without exposing the token-bearing URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, result: { file_path: "photos/a.jpg" } }))
      )
    );

    await expect(
      fetchTelegramFilePath("https://telegram.test/secret")
    ).resolves.toBe("photos/a.jpg");
  });

  it("keeps the deadline active while the response body is stalled", async () => {
    vi.useFakeTimers();
    const stalled = new ReadableStream<Uint8Array>({ start() {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stalled, { status: 200 }))
    );

    const pending = downloadTelegramFileBytes("https://telegram.test/secret", 10, 50);
    const rejection = expect(pending).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(51);
    await rejection;
  });

  it("rejects an oversized content length before reading the body", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(body, {
          status: 200,
          headers: { "content-length": "11" },
        })
      )
    );

    await expect(
      downloadTelegramFileBytes("https://telegram.test/secret", 10)
    ).rejects.toBeInstanceOf(TelegramFileTooLargeError);
  });

  it("stops a chunked body as soon as its accumulated bytes exceed the cap", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6]));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 200 }))
    );

    await expect(
      downloadTelegramFileBytes("https://telegram.test/secret", 5)
    ).rejects.toBeInstanceOf(TelegramFileTooLargeError);
  });
});
