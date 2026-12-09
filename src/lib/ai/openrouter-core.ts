/**
 * Server-only OpenRouter transport for document intelligence.
 *
 * This module owns HTTP/auth/timeouts and the OpenRouter response envelope only.
 * Domain trust stays with the caller: rate-confirmation parsing and payment
 * evidence deliberately validate different schemas and apply different review
 * rules. No document bytes, text, model output, names, addresses, VINs, or money
 * are ever logged here.
 */
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { fetchWithTimeout, TimeoutError } from "@/lib/fetch-timeout";
import { captureError, observeWarning } from "@/lib/observe";

/** One pinned model for every product AI capability. Keeping the model in code
 * makes provider/cost changes reviewable instead of silently env-controlled. */
export const OPENROUTER_MODEL = "google/gemini-3-flash-preview";
/** Compatibility name retained for document-specific callers. */
export const OPENROUTER_DOCUMENT_MODEL = OPENROUTER_MODEL;
export const OPENROUTER_DOCUMENT_PROVIDER = "openrouter";
export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const OPENROUTER_MAX_ALBUM_BYTES = 40 * 1024 * 1024;

export interface OpenRouterDocumentPart {
  base64: string;
  mimeType: string;
  filename?: string;
}

export interface OpenRouterProvenance {
  provider: typeof OPENROUTER_DOCUMENT_PROVIDER;
  model: string;
  requestId: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

export type OpenRouterFailureReason =
  | "unconfigured"
  | "unsupported_media"
  | "size_exceeded"
  | "timeout"
  | "provider_error"
  | "invalid_response";

export type OpenRouterJsonResult =
  | { ok: true; data: Record<string, unknown>; provenance: OpenRouterProvenance }
  | { ok: false; reason: OpenRouterFailureReason };

export interface OpenRouterStructuredJsonArgs {
  system: string;
  schemaName: string;
  schema: Record<string, unknown>;
  userText?: string;
  parts?: readonly OpenRouterDocumentPart[];
  userInstruction?: string;
  maxTokens: number;
  timeoutMs: number;
  maxInputBytes?: number;
  maxPartBytes?: number;
}

type OpenRouterContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file: { filename: string; file_data: string } };

interface OpenRouterEnvelope {
  id?: unknown;
  model?: unknown;
  choices?: unknown;
  usage?: unknown;
}

const SUPPORTED_IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const SUPPORTED_DOCUMENT_MIMES = new Set(["application/pdf"]);
const SAFE_SCHEMA_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isOpenRouterConfigured(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY?.trim());
}

/** Compatibility name retained for document-specific health checks. */
export const isOpenRouterDocumentConfigured = isOpenRouterConfigured;

function normalizedMime(mimeType: string): string {
  const mime = mimeType.trim().toLowerCase();
  return mime === "image/jpg" ? "image/jpeg" : mime;
}

function decodedBase64Bytes(base64: string): number {
  const compact = base64.replace(/\s+/g, "");
  if (compact.length === 0) return 0;
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((compact.length * 3) / 4) - padding);
}

function buildContent(
  args: OpenRouterStructuredJsonArgs
): { content: OpenRouterContentPart[]; hasPdf: boolean } | OpenRouterFailureReason {
  const content: OpenRouterContentPart[] = [];
  const instruction = args.userInstruction?.trim();
  const userText = args.userText?.trim();
  if (instruction) content.push({ type: "text", text: instruction });
  if (userText) content.push({ type: "text", text: userText });

  const maxBytes = args.maxInputBytes ?? OPENROUTER_MAX_DOCUMENT_BYTES;
  const maxPartBytes = args.maxPartBytes ?? OPENROUTER_MAX_DOCUMENT_BYTES;
  let totalBytes = Buffer.byteLength(args.userText ?? "", "utf8");
  if (totalBytes > maxBytes) return "size_exceeded";
  let hasPdf = false;

  for (const [index, part] of (args.parts ?? []).entries()) {
    const mime = normalizedMime(part.mimeType);
    const bytes = decodedBase64Bytes(part.base64);
    if (bytes === 0 || bytes > maxPartBytes) return "size_exceeded";
    totalBytes += bytes;
    if (totalBytes > maxBytes) return "size_exceeded";
    const dataUrl = `data:${mime};base64,${part.base64}`;

    if (SUPPORTED_DOCUMENT_MIMES.has(mime)) {
      hasPdf = true;
      content.push({
        type: "file",
        file: {
          filename: part.filename?.trim() || `document-${index + 1}.pdf`,
          file_data: dataUrl,
        },
      });
      continue;
    }
    if (SUPPORTED_IMAGE_MIMES.has(mime)) {
      content.push({ type: "image_url", image_url: { url: dataUrl } });
      continue;
    }
    return "unsupported_media";
  }

  if (!userText && !(args.parts?.length)) {
    return "invalid_response";
  }
  return { content, hasPdf };
}

function textFromMessage(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content.trim() || null;
  if (!Array.isArray(content)) return null;
  const text = content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const value = (part as { text?: unknown }).text;
      return typeof value === "string" ? value : "";
    })
    .join("")
    .trim();
  return text || null;
}

function finiteUsage(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseEnvelope(json: unknown): { data: Record<string, unknown>; provenance: OpenRouterProvenance } | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const envelope = json as OpenRouterEnvelope;
  if (!Array.isArray(envelope.choices) || envelope.choices.length === 0) return null;
  const first = envelope.choices[0];
  if (!first || typeof first !== "object") return null;
  // A syntactically valid JSON prefix is not a complete document read. Only a
  // normal stop may cross the transport boundary; length/content-filter/error
  // (and unknown future reasons) are reviewable invalid responses.
  if ((first as { finish_reason?: unknown }).finish_reason !== "stop") return null;
  const text = textFromMessage((first as { message?: unknown }).message);
  if (!text) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const usage = envelope.usage && typeof envelope.usage === "object"
    ? envelope.usage as { prompt_tokens?: unknown; completion_tokens?: unknown }
    : null;
  return {
    data: parsed as Record<string, unknown>,
    provenance: {
      provider: OPENROUTER_DOCUMENT_PROVIDER,
      model: typeof envelope.model === "string" && envelope.model.trim()
        ? envelope.model.trim()
        : OPENROUTER_DOCUMENT_MODEL,
      requestId: typeof envelope.id === "string" && envelope.id.trim() ? envelope.id.trim() : null,
      promptTokens: finiteUsage(usage?.prompt_tokens),
      completionTokens: finiteUsage(usage?.completion_tokens),
    },
  };
}

/** Consume the response under the same abort signal that governs the fetch. Native
 * fetch resolves at headers, so the body must remain inside the request deadline too. */
function jsonBeforeAbort(response: Response, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) return Promise.reject(new TimeoutError("OpenRouter response timed out"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new TimeoutError("OpenRouter response timed out"));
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

/**
 * Call the pinned Gemini model through OpenRouter and return one JSON object.
 * The JSON Schema is a provider constraint, not a trust boundary; every caller
 * must still validate `data` with its domain schema before using it.
 */
export async function openRouterStructuredJson(
  args: OpenRouterStructuredJsonArgs
): Promise<OpenRouterJsonResult> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return { ok: false, reason: "unconfigured" };
  if (!SAFE_SCHEMA_NAME_RE.test(args.schemaName)) return { ok: false, reason: "invalid_response" };

  const built = buildContent(args);
  if (typeof built === "string") return { ok: false, reason: built };

  const body: Record<string, unknown> = {
    model: OPENROUTER_DOCUMENT_MODEL,
    messages: [
      { role: "system", content: args.system },
      { role: "user", content: built.content },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: args.schemaName, strict: true, schema: args.schema },
    },
    // Logistics documents routinely contain customer addresses, VINs, rates,
    // and contact details. Refuse any route that may collect prompts and require
    // a zero-data-retention endpoint even if the OpenRouter account-level policy
    // is later changed. A privacy-compatible route being unavailable is an
    // honest provider failure; the domain callers surface manual review.
    provider: {
      require_parameters: true,
      data_collection: "deny",
      zdr: true,
    },
    temperature: 0,
    max_tokens: args.maxTokens,
  };
  if (built.hasPdf) {
    body.plugins = [{ id: "file-parser", pdf: { engine: "native" } }];
  }

  const requestController = new AbortController();
  const deadline = setTimeout(() => requestController.abort(), args.timeoutMs);
  let response: Response;
  try {
    response = await fetchWithTimeout(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-OpenRouter-Title": HAULSPAN_IDENTITY.webProductName,
      },
      body: JSON.stringify(body),
      timeoutMs: args.timeoutMs,
      signal: requestController.signal,
    });
  } catch (error) {
    clearTimeout(deadline);
    if (requestController.signal.aborted || error instanceof TimeoutError) {
      return { ok: false, reason: "timeout" };
    }
    captureError(error, { scope: "ai.openrouter.fetch" });
    return { ok: false, reason: "provider_error" };
  }

  if (!response.ok) {
    clearTimeout(deadline);
    // Provider HTTP failures are retryable operational outcomes. The domain
    // boundary reports final exhaustion once; emitting one Sentry exception per
    // independent read turns a single failed upload into duplicate alerts.
    observeWarning(`OpenRouter HTTP ${response.status}`, {
      scope: "ai.openrouter.http",
      extra: { status: response.status, model: OPENROUTER_DOCUMENT_MODEL },
    });
    return { ok: false, reason: "provider_error" };
  }

  let json: unknown;
  try {
    json = await jsonBeforeAbort(response, requestController.signal);
  } catch (error) {
    if (requestController.signal.aborted || error instanceof TimeoutError) {
      return { ok: false, reason: "timeout" };
    }
    return { ok: false, reason: "invalid_response" };
  } finally {
    clearTimeout(deadline);
  }
  const parsed = parseEnvelope(json);
  return parsed ? { ok: true, ...parsed } : { ok: false, reason: "invalid_response" };
}
