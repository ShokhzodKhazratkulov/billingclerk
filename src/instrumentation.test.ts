import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  dropSensitiveOutboundBreadcrumb,
  redactSensitiveOutboundSpan,
} from "./lib/sentry-sanitizers";

function span(data: Record<string, string>, description: string) {
  return {
    data,
    description,
    span_id: "0123456789abcdef",
    start_timestamp: 1,
    trace_id: "0123456789abcdef0123456789abcdef",
  };
}

describe("server tracing redaction", () => {
  it("wires both sanitizers into server and browser Sentry", () => {
    for (const filename of ["instrumentation.ts", "instrumentation-client.ts"]) {
      const source = readFileSync(new URL(filename, import.meta.url), "utf8");
      expect(source).toContain("beforeSendSpan: redactSensitiveOutboundSpan");
      expect(source).toContain("beforeBreadcrumb: dropSensitiveOutboundBreadcrumb");
    }
  });

  it("removes the Mapbox credential and coordinates before export", () => {
    const secret = "sk.live-super-secret";
    const coordinates = "-90.1,35.2;-89.3,36.4";
    const original = span({
      "server.address": "api.mapbox.com",
      "net.peer.name": "api.mapbox.com",
      "http.url": `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinates}?access_token=${secret}`,
      "http.target": `/directions/v5/mapbox/driving/${coordinates}?access_token=${secret}`,
      "url.full": `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinates}?access_token=${secret}`,
      "url.path": `/directions/v5/mapbox/driving/${coordinates}`,
      "url.query": `access_token=${secret}`,
    }, `GET https://api.mapbox.com/directions/v5/mapbox/driving/${coordinates}`);

    const sanitized = redactSensitiveOutboundSpan(original);
    const serialized = JSON.stringify(sanitized);

    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(coordinates);
    expect(serialized).not.toContain("access_token");
    expect(serialized).not.toContain("directions/v5");
    expect(sanitized.data["server.address"]).toBe("mapbox.com");
    expect(sanitized.data["net.peer.name"]).toBe("mapbox.com");
    expect(sanitized.description).toBe("Mapbox request");
  });

  it("does not rewrite unrelated spans", () => {
    const original = span(
      { "server.address": "api.openrouter.ai", "url.path": "/v1/chat" },
      "OpenRouter request"
    );

    expect(redactSensitiveOutboundSpan(original)).toBe(original);
  });

  it("drops the installed NodeFetch Mapbox breadcrumb shape", () => {
    const breadcrumb = {
      category: "http",
      type: "http",
      data: {
        status_code: 200,
        url: "https://api.mapbox.com/directions/v5/mapbox/driving/-90.1,35.2;-89.3,36.4",
        "http.method": "GET",
        "http.query": "?access_token=sk.runtime-secret",
      },
    };

    expect(dropSensitiveOutboundBreadcrumb(breadcrumb)).toBeNull();
  });

  it("removes the installed browser http.url span shape", () => {
    const secret = "pk.browser-public-token";
    const original = span({
      "http.url": `https://api.mapbox.com/styles/v1/haulspan/tiles/12/1203/1534?access_token=${secret}`,
      "url.domain": "api.mapbox.com",
    }, "GET Mapbox tile");

    const serialized = JSON.stringify(redactSensitiveOutboundSpan(original));

    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("/tiles/");
    expect(serialized).not.toContain("http.url");
  });

  it("retains unrelated HTTP breadcrumbs", () => {
    const breadcrumb = {
      category: "http",
      type: "http",
      data: { url: "https://api.openrouter.ai/v1/chat", "http.method": "POST" },
    };

    expect(dropSensitiveOutboundBreadcrumb(breadcrumb)).toBe(breadcrumb);
  });
});
