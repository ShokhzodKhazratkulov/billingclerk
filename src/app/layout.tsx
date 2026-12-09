import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Geist, Geist_Mono, Manrope } from "next/font/google";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import "./globals.css";
import "./antd-dark.css";
import Providers from "./providers";
import {
  SIDEBAR_COOKIE_NAME,
  isSidebarCollapsedCookieValue,
} from "@/components/kit/app-shell/cookie";
import { HAULSPAN_IDENTITY, productPageTitle } from "@/brand/identity";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Brand/display moments only. Geist remains the global functional UI stack.
const manrope = Manrope({
  variable: "--font-haulspan-display",
  subsets: ["latin"],
});

// The root dashboard (src/app/page.tsx) is "use client" and shares this global
// root layout, so it cannot carry its own metadata export — this default IS the
// dashboard's browser-tab title, and it now matches the Haulspan Command suffix
// every other route's layout uses (billing/dispatch/settlements/…). Every route
// that renders its own page overrides this via its layout.tsx (or, for
// /emails, its server page.tsx); the only routes that fall through to this
// default are "/" (the dashboard) and the two unauthenticated entry points
// (/login, /accept-invite), which now set their own titles via thin layouts.
export const metadata: Metadata = {
  title: productPageTitle("Dashboard"),
  description: `${HAULSPAN_IDENTITY.descriptor}. ${HAULSPAN_IDENTITY.tagline}`,
  icons: {
    icon: "/brand/favicon.svg",
  },
};

/**
 * Viewport hygiene (Phase 6). `viewportFit: "cover"` lets the app paint into the
 * safe-area insets on notched phones (paired with env(safe-area-inset-*) in the
 * shell). `themeColor` is a light/dark media pair so the browser chrome (address
 * bar, status bar) tracks the OS theme — the values mirror the `--background`
 * token (light = tinted white oklch(0.985 0.004 250), dark ≈ near-black
 * oklch(0.125 0.004 250)); next-themes toggles
 * the .dark class at runtime but does NOT rewrite this static meta, so the media
 * queries are what keep chrome in sync with system. maximumScale/userScalable are
 * deliberately omitted so pinch-zoom stays enabled (WCAG 1.4.4 / 2.5.5).
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8fafd" },
    { media: "(prefers-color-scheme: dark)", color: "#060708" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // antd migration plan §5 P1 — SSR-stable sidebar-collapse state (D-57):
  // read the `bc:sidebar` cookie HERE, server-side, and pass the resolved
  // boolean down through <Providers> into a client ShellStateContext
  // (src/components/kit/app-shell/shell-state.tsx). AppShell v2
  // (src/components/kit/app-shell) consumes that context, so the rail
  // renders at the correct width on the very first server-rendered paint —
  // no client-only `useState(() => document.cookie...)` lazy initializer,
  // which would render the wrong width until after hydration on every hard
  // navigation for a returning collapsed-rail user. This makes the ROOT
  // layout request-dynamic (a cookie read opts out of static rendering for
  // every route under it) — an accepted, deliberate cost of the no-flash
  // requirement, not an oversight.
  const cookieStore = await cookies();
  const initialSidebarCollapsed = isSidebarCollapsedCookieValue(
    cookieStore.get(SIDEBAR_COOKIE_NAME)?.value
  );

  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${manrope.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      {/* antd migration plan §3 (panel BLOCKER 1 fix): this MUST be the
          first child of <head> in the rendered document. The
          nextjs-registry's <AntdRegistry> injects its own `@layer antd {}`
          style tags with rc-priority -1000 — if that injection happens
          before this declaration, it silently DECLARES the layer order
          first and antd's styles sink below Tailwind's `base` layer (e.g.
          the `*{border-color:…}` reset). Declaring the full order up front,
          before Next's Metadata API or any client-side style injection can
          run, is what keeps antd between Tailwind's base and this app's
          own `components`/`utilities` layers regardless of injection
          order. globals.css repeats this exact line as its own first
          statement so the two never disagree. */}
      <head>
        <style>{"@layer theme, base, antd, components, utilities;"}</style>
      </head>
      <body className="min-h-full bg-background text-foreground flex flex-col">
        <AntdRegistry>
          <Providers initialSidebarCollapsed={initialSidebarCollapsed}>{children}</Providers>
        </AntdRegistry>
      </body>
    </html>
  );
}
