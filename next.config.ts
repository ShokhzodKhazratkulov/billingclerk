import type { NextConfig } from "next";
import path from "node:path";
import { withSentryConfig } from "@sentry/nextjs";

/**
 * Sentry's CSP-report ingest endpoint, derived from the DSN at BUILD time
 * (headers() is build-time config; Vercel prod builds have the prod DSN).
 * Without this, Report-Only violations only ever land in individual users'
 * devtools consoles — nothing aggregates anywhere reviewable.
 */
function sentryCspReportUri(): string | null {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN;
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const projectId = u.pathname.replace(/^\//, "");
    if (!u.username || !projectId) return null;
    return `https://${u.host}/api/${projectId}/security/?sentry_key=${u.username}`;
  } catch {
    return null;
  }
}

/**
 * Security headers, applied to every route. CSP ships in REPORT-ONLY mode
 * first: Next inline scripts need nonces to enforce script-src without
 * 'unsafe-inline', so enforcement waits until report noise is reviewed —
 * flipping the key to "Content-Security-Policy" is the (later) enforcement
 * step. All other headers are enforcing from day one.
 */
const SECURITY_HEADERS = [
  // Force HTTPS for 2 years incl. subdomains (Vercel serves HTTPS-only anyway;
  // this pins browsers so a downgrade attempt never gets a first request).
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // A billing tool has no business being framed — blocks clickjacking.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // We use no camera/mic/geolocation anywhere.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Content-Security-Policy-Report-Only",
    value: [
      "default-src 'self'",
      // 'unsafe-inline'/'unsafe-eval': Next inline runtime + dev tooling; see note above.
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://va.vercel-scripts.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      // Sentry browser ingest + Vercel vitals + authenticated Mapbox map tiles.
      // Directions requests remain server-side; these two origins are the
      // official GL JS CSP contract for styles, tiles, sessions and telemetry.
      "connect-src 'self' https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://vitals.vercel-insights.com https://api.mapbox.com https://events.mapbox.com",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      // report-uri is deprecated-but-universally-supported; report-to needs a
      // separate Reporting-Endpoints header and still isn't everywhere. For a
      // review-the-noise phase, report-uri to Sentry is the pragmatic choice.
      ...(sentryCspReportUri() ? [`report-uri ${sentryCspReportUri()}`] : []),
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  // Pin the workspace root to this project. Without this, Turbopack walks up and
  // can infer a parent directory (e.g. a stray ~/package-lock.json) as the root,
  // pulling in unrelated files like ~/src/instrumentation.ts and breaking the build.
  turbopack: {
    root: path.resolve(__dirname),
  },
  experimental: {
    optimizePackageImports: ["@hugeicons/react", "@phosphor-icons/react", "antd"],
  },
  /**
   * SAF-4a chargeback packet (spec §0.5 / D-4 / R1-F5). The packet route reads
   * the 16 car-frame PNGs from public/frames with `fs` and embeds them in the
   * PDF; a serverless function bundle does not carry public/ by default, so
   * they are traced in HERE. The key is a picomatch route glob and MUST be the
   * ESCAPED form — an unescaped `[id]` is a character class matching one "i"
   * or "d" and traces nothing (the Next docs' own example escapes brackets).
   * Zero precedent in this repo and UNVERIFIED for a Turbopack production
   * build until the preview-deployment packet GET (the BLOCKING pre-merge
   * gate) proves the bytes travelled; the reader hard-fails (500) on a missing
   * PNG rather than printing a blank diagram, and the self-fetch fallback is
   * the measured escape if tracing does not hold.
   */
  outputFileTracingIncludes: {
    "/api/claims/\\[id\\]/packet": ["./public/frames/**/*"],
  },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  /**
   * R11 — `/agents` IS A BOOKMARK CATCH, NOT A LEGACY ESCAPE HATCH.
   *
   * Owner ruling D10 (docs/INBOX_CONTRACT.md §9): the new surface originally
   * lived at `/inbox`, "with `/agents` a permanent 308. A redirect is a
   * bookmark catch, not a legacy escape hatch — it renders the new surface, so
   * it cannot become a hiding place. The `?legacy=1` branch and both fail-safe
   * legacy renders are deleted."
   *
   * All three of those are gone from the tree; this rule is what makes the old
   * URL land somewhere real instead of on a 404. It is declared HERE rather than
   * as a stub `page.tsx` calling `redirect()` for one measurable reason: a route
   * file returns 307 by default and would need `permanentRedirect` to say 308,
   * whereas `permanent: true` here is answered by the edge BEFORE any React
   * server component renders — no session read, no database round trip, no
   * chance of the redirect itself depending on the org resolution that used to
   * decide which inbox you got.
   *
   * `:path*` carries the whole legacy subtree (`/agents/anything`) to
   * `/decisions`. Query strings — including a bookmarked `?legacy=1` — are
   * forwarded by Next automatically, and `/decisions` simply does not read
   * that parameter, which is the difference between deleting a branch and
   * hiding it.
   *
   * 2026-09-10 owner ruling — THE SURFACE MOVED AGAIN, `/inbox` ITSELF IS NOT
   * A REDIRECT: the decision queue is renamed from `/inbox` to `/decisions`
   * (this file's rename slice), so both `/agents` catches now point at
   * `/decisions` and a THIRD entry catches the `/inbox/evidence` bookmark.
   * `/inbox` (bare) is deliberately absent from this table — a sibling slice
   * gives that exact path to driver↔dispatch messages, and a redirect there
   * would make the new surface unreachable at its own URL.
   */
  async redirects() {
    return [
      { source: "/agents", destination: "/decisions", permanent: true },
      { source: "/agents/:path*", destination: "/decisions", permanent: true },
      { source: "/inbox/evidence", destination: "/decisions/evidence", permanent: true },
    ];
  },
};

// Sentry build plugin: source-map upload for readable prod stacks. Upload only
// runs when SENTRY_AUTH_TOKEN (+ SENTRY_ORG/SENTRY_PROJECT) exist in the build
// env; without them it's a warn-and-skip, never a build failure.
// NOTE: no `disableLogger` — deprecated in @sentry/nextjs 10 and a documented
// no-op under Turbopack builds; keeping it only invites a future hard error.
export default withSentryConfig(nextConfig, {
  silent: true,
  telemetry: false,
  widenClientFileUpload: true,
});
