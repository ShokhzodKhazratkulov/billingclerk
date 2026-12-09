import { afterEach, describe, expect, it, vi } from "vitest";
import { appUrl, esc, chunkText, TELEGRAM_TEXT_LIMIT } from "@/lib/telegram/format";

describe("appUrl", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("joins the prod base with a path exactly once", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("BETTER_AUTH_URL", "");
    expect(appUrl("/billing")).toBe("https://haulspan.app/billing");
    expect(appUrl("billing")).toBe("https://haulspan.app/billing");
  });

  it("honors the established auth URL outside production", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000/");
    expect(appUrl("/billing")).toBe("http://localhost:3000/billing");
  });

  it("prefers the explicit public app URL when both are configured", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://preview.example/");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    expect(appUrl("/billing")).toBe("https://preview.example/billing");
  });

  it("fails closed for a configured URL with a path", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://preview.example/not-an-origin");
    expect(() => appUrl("/billing")).toThrow("absolute HTTP(S) origin");
  });
});

describe("esc", () => {
  it("escapes the three HTML-significant characters", () => {
    expect(esc("A&B <Logistics>")).toBe("A&amp;B &lt;Logistics&gt;");
  });

  it("leaves Markdown-significant characters alone (HTML mode ignores them)", () => {
    // The exact class of name that broke parse_mode:"Markdown" sends.
    expect(esc("A_B *Logistics* [TX]")).toBe("A_B *Logistics* [TX]");
  });

  it("stringifies null/undefined/numbers safely", () => {
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
    expect(esc(4412)).toBe("4412");
  });
});

describe("chunkText", () => {
  it("returns short text as a single chunk", () => {
    expect(chunkText("hello")).toEqual(["hello"]);
  });

  it("splits on line boundaries and loses no content", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `• Broker ${i} — load L${i} ($1,234.00)`);
    const text = lines.join("\n");
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(chunks.join("\n")).toBe(text);
  });

  it("hard-splits a single pathological oversize line", () => {
    const text = "x".repeat(9000);
    const chunks = chunkText(text);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(chunks.join("")).toBe(text);
  });

  it("never emits an empty chunk", () => {
    for (const chunks of [chunkText(""), chunkText("a\n\nb"), chunkText("x".repeat(5000))]) {
      for (const c of chunks.slice(0, -1)) expect(c.length).toBeGreaterThan(0);
    }
  });
});
