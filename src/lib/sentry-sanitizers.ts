import type * as Sentry from "@sentry/nextjs";

type SentryInitOptions = Parameters<typeof Sentry.init>[0];
type SentrySpan = Parameters<NonNullable<SentryInitOptions["beforeSendSpan"]>>[0];
type SentryBreadcrumb = Parameters<
  NonNullable<SentryInitOptions["beforeBreadcrumb"]>
>[0];

function containsMapboxHost(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsMapboxHost);
  return typeof value === "string" && value.includes(".mapbox.com");
}

const URL_BEARING_SPAN_FIELDS = [
  "http.url",
  "http.target",
  "http.query",
  "http.route",
  "url.full",
  "url.original",
  "url.path",
  "url.query",
  "url.fragment",
] as const;

const HOST_ONLY_SPAN_FIELDS = new Set([
  "http.host",
  "net.peer.name",
  "server.address",
  "url.domain",
]);

/**
 * Mapbox navigation URLs can contain a routing credential and dispatcher
 * coordinates. Strip the complete path/query before a span leaves the process.
 */
export function redactSensitiveOutboundSpan(span: SentrySpan): SentrySpan {
  const isMapbox = containsMapboxHost(span.description) ||
    Object.values(span.data).some(containsMapboxHost);
  if (!isMapbox) return span;

  const data = { ...span.data };
  for (const field of URL_BEARING_SPAN_FIELDS) delete data[field];
  for (const [field, value] of Object.entries(data)) {
    if (!containsMapboxHost(value)) continue;
    if (HOST_ONLY_SPAN_FIELDS.has(field)) data[field] = "mapbox.com";
    else delete data[field];
  }
  data["server.address"] = "mapbox.com";
  return {
    ...span,
    description: "Mapbox request",
    data,
  };
}

/** HTTP breadcrumbs are a separate Sentry export path from trace spans. */
export function dropSensitiveOutboundBreadcrumb(
  breadcrumb: SentryBreadcrumb
): SentryBreadcrumb | null {
  const isMapbox = containsMapboxHost(breadcrumb.message) ||
    Object.values(breadcrumb.data ?? {}).some(containsMapboxHost);
  return isMapbox ? null : breadcrumb;
}
