import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchWithTimeout = vi.fn();
const captureError = vi.fn();
const observeWarning = vi.fn();

vi.mock("@/lib/fetch-timeout", () => ({
  fetchWithTimeout: (...args: unknown[]) => fetchWithTimeout(...args),
  TimeoutError: class TimeoutError extends Error {},
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
  observeWarning: (...args: unknown[]) => observeWarning(...args),
}));

import {
  OPENROUTER_API_URL,
  OPENROUTER_MAX_ALBUM_BYTES,
  OPENROUTER_DOCUMENT_MODEL,
  OPENROUTER_MAX_DOCUMENT_BYTES,
  openRouterStructuredJson,
} from "./openrouter";

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["value"],
  properties: { value: { type: "string" } },
};

function response(content: string, extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      id: "gen-1",
      model: OPENROUTER_DOCUMENT_MODEL,
      choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 11, completion_tokens: 7 },
      ...extra,
    }),
  };
}

function args(overrides: Record<string, unknown> = {}) {
  return {
    system: "Extract safely.",
    schemaName: "test_document",
    schema: SCHEMA,
    userText: "untrusted document",
    maxTokens: 500,
    timeoutMs: 1000,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENROUTER_API_KEY = "test-openrouter-key";
  fetchWithTimeout.mockResolvedValue(response('{"value":"ok"}'));
});

afterEach(() => {
  delete process.env.OPENROUTER_API_KEY;
});

describe("openRouterStructuredJson", () => {
  it("pins Gemini 3 Flash and sends strict structured output without leaking the key into data", async () => {
    const result = await openRouterStructuredJson(args());
    expect(result).toEqual({
      ok: true,
      data: { value: "ok" },
      provenance: {
        provider: "openrouter",
        model: OPENROUTER_DOCUMENT_MODEL,
        requestId: "gen-1",
        promptTokens: 11,
        completionTokens: 7,
      },
    });
    const [url, init] = fetchWithTimeout.mock.calls[0] as [string, { body: string; headers: Record<string, string> }];
    expect(url).toBe(OPENROUTER_API_URL);
    expect(init.headers.Authorization).toBe("Bearer test-openrouter-key");
    expect(init.headers["X-OpenRouter-Title"]).toBeTruthy();
    const body = JSON.parse(init.body);
    expect(body.model).toBe("google/gemini-3-flash-preview");
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "test_document", strict: true, schema: SCHEMA },
    });
    expect(body.provider).toEqual({
      require_parameters: true,
      data_collection: "deny",
      zdr: true,
    });
  });

  it("sends images as data URLs and PDFs as native file inputs in page order", async () => {
    await openRouterStructuredJson(args({
      userText: undefined,
      userInstruction: "Read all pages.",
      parts: [
        { base64: "aW1hZ2U=", mimeType: "image/png", filename: "page-1.png" },
        { base64: "cGRm", mimeType: "application/pdf", filename: "page-2.pdf" },
      ],
    }));
    const body = JSON.parse((fetchWithTimeout.mock.calls[0][1] as { body: string }).body);
    expect(body.messages[1].content).toEqual([
      { type: "text", text: "Read all pages." },
      { type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } },
      { type: "file", file: { filename: "page-2.pdf", file_data: "data:application/pdf;base64,cGRm" } },
    ]);
    expect(body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
  });

  it("allows a multi-page total above one page while retaining the per-page ceiling", async () => {
    await expect(openRouterStructuredJson(args({
      userText: undefined,
      userInstruction: "Read the album.",
      parts: [
        { base64: Buffer.alloc(6).toString("base64"), mimeType: "image/jpeg" },
        { base64: Buffer.alloc(6).toString("base64"), mimeType: "image/jpeg" },
      ],
      maxInputBytes: 12,
      maxPartBytes: 10,
    }))).resolves.toMatchObject({ ok: true });

    await expect(openRouterStructuredJson(args({
      userText: undefined,
      userInstruction: "Read the album.",
      parts: [{ base64: Buffer.alloc(11).toString("base64"), mimeType: "image/jpeg" }],
      maxInputBytes: OPENROUTER_MAX_ALBUM_BYTES,
      maxPartBytes: 10,
    }))).resolves.toEqual({ ok: false, reason: "size_exceeded" });
  });

  it("fails before network when unconfigured, unsupported, oversize, or schema name is unsafe", async () => {
    delete process.env.OPENROUTER_API_KEY;
    await expect(openRouterStructuredJson(args())).resolves.toEqual({ ok: false, reason: "unconfigured" });
    process.env.OPENROUTER_API_KEY = "test";
    await expect(openRouterStructuredJson(args({
      userText: undefined,
      parts: [{ base64: "eA==", mimeType: "application/zip" }],
    }))).resolves.toEqual({ ok: false, reason: "unsupported_media" });
    await expect(openRouterStructuredJson(args({
      userText: "x".repeat(OPENROUTER_MAX_DOCUMENT_BYTES + 1),
    }))).resolves.toEqual({ ok: false, reason: "size_exceeded" });
    await expect(openRouterStructuredJson(args({
      userText: "   \n\t ",
      userInstruction: "Read the source text.",
    }))).resolves.toEqual({ ok: false, reason: "invalid_response" });
    await expect(openRouterStructuredJson(args({ schemaName: "bad schema!" }))).resolves.toEqual({
      ok: false,
      reason: "invalid_response",
    });
    expect(fetchWithTimeout).not.toHaveBeenCalled();
  });

  it("rejects malformed/primitive content and provider HTTP failures deterministically", async () => {
    fetchWithTimeout.mockResolvedValueOnce(response("null"));
    await expect(openRouterStructuredJson(args())).resolves.toEqual({ ok: false, reason: "invalid_response" });
    fetchWithTimeout.mockResolvedValueOnce(response("not-json"));
    await expect(openRouterStructuredJson(args())).resolves.toEqual({ ok: false, reason: "invalid_response" });
    fetchWithTimeout.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
    await expect(openRouterStructuredJson(args())).resolves.toEqual({ ok: false, reason: "provider_error" });
    expect(observeWarning).toHaveBeenCalledWith("OpenRouter HTTP 429", expect.objectContaining({
      scope: "ai.openrouter.http",
      extra: { status: 429, model: OPENROUTER_DOCUMENT_MODEL },
    }));
    expect(captureError).not.toHaveBeenCalled();
  });

  it.each(["length", "content_filter", "error", "unknown_future_reason"])(
    "rejects a schema-valid but incomplete %s response",
    async (finishReason) => {
      fetchWithTimeout.mockResolvedValueOnce(
        response('{"value":"partial"}', {
          choices: [
            {
              finish_reason: finishReason,
              message: { content: '{"value":"partial"}' },
            },
          ],
        })
      );

      await expect(openRouterStructuredJson(args())).resolves.toEqual({
        ok: false,
        reason: "invalid_response",
      });
    }
  );

  it("maps the shared timeout error without logging document content", async () => {
    const { TimeoutError } = await import("@/lib/fetch-timeout");
    fetchWithTimeout.mockRejectedValueOnce(new TimeoutError("deadline"));
    await expect(openRouterStructuredJson(args())).resolves.toEqual({ ok: false, reason: "timeout" });
    expect(captureError).not.toHaveBeenCalled();
  });

  it("bounds a response body that stalls after headers", async () => {
    fetchWithTimeout.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => new Promise(() => {}),
    });

    await expect(openRouterStructuredJson(args({ timeoutMs: 5 }))).resolves.toEqual({
      ok: false,
      reason: "timeout",
    });
  });
});
