import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ExpoPushDeadlineExceededError,
  getExpoPushReceipts,
  parseExpoPushReceipts,
  parseExpoPushTickets,
  sendExpoPushMessages,
  type ExpoPushMessage,
} from "./expo-push";

const messages: ExpoPushMessage[] = [
  {
    to: "ExponentPushToken[one]",
    title: "Dispatch message",
    body: "Call dispatch",
    sound: "default",
    data: { route: "inbox", conversationId: "conversation-1" },
  },
  {
    to: "ExponentPushToken[two]",
    title: "Dispatch message",
    body: "Call dispatch",
    sound: "default",
    data: { route: "inbox", conversationId: "conversation-1" },
  },
];

describe("Expo push delivery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps receipt tickets and invalid-device tickets to their request tokens", () => {
    expect(
      parseExpoPushTickets(
        {
          data: [
            { status: "ok", id: "receipt-1" },
            {
              status: "error",
              message: "Device is no longer registered",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        },
        messages
      )
    ).toEqual({
      failures: [],
      invalidTokens: ["ExponentPushToken[two]"],
      receipts: [
        { id: "receipt-1", expoPushToken: "ExponentPushToken[one]" },
      ],
    });
  });

  it("surfaces non-device ticket errors instead of treating HTTP 200 as delivery", () => {
    expect(
      parseExpoPushTickets(
        {
          data: [
            {
              status: "error",
              message: "APNs credentials are invalid",
              details: { error: "InvalidCredentials" },
            },
          ],
        },
        messages.slice(0, 1)
      )
    ).toEqual({
      failures: [
        {
          code: "InvalidCredentials",
          message: "APNs credentials are invalid",
        },
      ],
      invalidTokens: [],
      receipts: [],
    });
  });

  it("rejects malformed or misaligned ticket arrays", () => {
    expect(() => parseExpoPushTickets({}, messages)).toThrow(/ticket array/);
    expect(() =>
      parseExpoPushTickets({ data: [{ status: "ok", id: "receipt-1" }] }, messages)
    ).toThrow(/ticket count/);
    expect(() =>
      parseExpoPushTickets({ data: [{ status: "ok" }] }, messages.slice(0, 1))
    ).toThrow(/receipt ID/);
  });

  it("retries throttling and sends an optional enhanced-security token", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(
        Response.json({ data: [{ status: "ok", id: "receipt-1" }] })
      );
    const sleepImpl = vi.fn(async () => undefined);

    await expect(
      sendExpoPushMessages(messages.slice(0, 1), {
        accessToken: "push-access-token",
        fetchImpl,
        sleepImpl,
      })
    ).resolves.toEqual({
      failures: [],
      invalidTokens: [],
      receipts: [
        { id: "receipt-1", expoPushToken: "ExponentPushToken[one]" },
      ],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledWith(250);
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer push-access-token",
    });
  });

  it("does not retry a permanent HTTP rejection", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 400 }));
    const sleepImpl = vi.fn(async () => undefined);

    await expect(
      sendExpoPushMessages(messages.slice(0, 1), { fetchImpl, sleepImpl })
    ).rejects.toThrow("Expo push request failed (400)");
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(sleepImpl).not.toHaveBeenCalled();
  });

  it("cancels an error response body before retrying or returning", async () => {
    const retryBody = {
      cancel: vi.fn(async () => undefined),
    };
    const finalBody = {
      cancel: vi.fn(async () => undefined),
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce({ status: 503, ok: false, body: retryBody } as unknown as Response)
      .mockResolvedValueOnce({ status: 400, ok: false, body: finalBody } as unknown as Response);

    await expect(
      sendExpoPushMessages(messages.slice(0, 1), {
        fetchImpl,
        sleepImpl: async () => undefined,
      })
    ).rejects.toThrow("Expo push request failed (400)");
    expect(retryBody.cancel).toHaveBeenCalledOnce();
    expect(finalBody.cancel).toHaveBeenCalledOnce();
  });

  it("does not await a response body cancellation that never settles", async () => {
    const body = {
      cancel: vi.fn(() => new Promise<void>(() => undefined)),
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue({ status: 400, ok: false, body } as unknown as Response);

    await expect(
      sendExpoPushMessages(messages.slice(0, 1), { fetchImpl })
    ).rejects.toThrow("Expo push request failed (400)");
    expect(body.cancel).toHaveBeenCalledOnce();
  });

  it("enforces the absolute deadline while waiting for response headers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-12T17:00:00.000Z"));
    const fetchImpl = vi.fn<typeof fetch>(
      () => new Promise<Response>(() => undefined)
    );
    const request = getExpoPushReceipts(["receipt-1"], {
      deadlineAt: Date.now() + 100,
      fetchImpl,
      timeoutMs: 10_000,
    });
    const rejection = expect(request).rejects.toBeInstanceOf(
      ExpoPushDeadlineExceededError
    );

    await vi.advanceTimersByTimeAsync(100);

    await rejection;
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[1]?.signal).toMatchObject({ aborted: true });
  });

  it("enforces the same absolute deadline while parsing the response body", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-12T17:00:00.000Z"));
    const response = new Response(
      new ReadableStream<Uint8Array>({ start: () => undefined }),
      { status: 200 }
    );
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response);
    const request = getExpoPushReceipts(["receipt-1"], {
      deadlineAt: Date.now() + 100,
      fetchImpl,
      timeoutMs: 10_000,
    });
    const rejection = expect(request).rejects.toBeInstanceOf(
      ExpoPushDeadlineExceededError
    );

    await vi.advanceTimersByTimeAsync(100);

    await rejection;
    expect(response.bodyUsed).toBe(true);
    expect(fetchImpl.mock.calls[0]?.[1]?.signal).toMatchObject({ aborted: true });
  });

  it("does not let retry backoff outlive the absolute request deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-12T17:00:00.000Z"));
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 429 }));
    const sleepImpl = vi.fn(() => new Promise<void>(() => undefined));
    const request = sendExpoPushMessages(messages.slice(0, 1), {
      deadlineAt: Date.now() + 100,
      fetchImpl,
      sleepImpl,
      timeoutMs: 10_000,
    });
    const rejection = expect(request).rejects.toBeInstanceOf(
      ExpoPushDeadlineExceededError
    );

    await vi.advanceTimersByTimeAsync(100);

    await rejection;
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(sleepImpl).toHaveBeenCalledWith(100);
  });

  it("parses terminal APNs receipts and leaves omitted IDs pending", () => {
    expect(
      parseExpoPushReceipts(
        {
          data: {
            "receipt-1": { status: "ok" },
            "receipt-2": {
              status: "error",
              message: "Device is no longer registered",
              details: { error: "DeviceNotRegistered" },
            },
          },
        },
        ["receipt-1", "receipt-2", "receipt-pending"]
      )
    ).toEqual([
      { id: "receipt-1", status: "ok", code: null, message: null },
      {
        id: "receipt-2",
        status: "error",
        code: "DeviceNotRegistered",
        message: "Device is no longer registered",
      },
    ]);
  });

  it("rejects unrequested receipt IDs and duplicate requests", async () => {
    expect(() =>
      parseExpoPushReceipts(
        { data: { "receipt-other": { status: "ok" } } },
        ["receipt-1"]
      )
    ).toThrow(/unrequested/);
    await expect(
      getExpoPushReceipts(["receipt-1", "receipt-1"])
    ).rejects.toThrow(/unique/);
  });
});
