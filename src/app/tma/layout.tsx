import type { Metadata } from "next";
import Script from "next/script";
import "./tokens.css";
import { productPageTitle } from "@/brand/identity";

/**
 * Driver TMA (S3) — nested layout for the /tma Mini App shell. Deliberately
 * minimal: no AppShell (this app has its own header/nav via tma-shell.tsx),
 * no separate providers (the root layout already wraps every route in
 * Providers — React Query and theme — while TMA feedback stays local; see
 * src/app/providers.tsx). Root layout owns <html>/<body> — this is a nested
 * layout and must not re-render either.
 *
 * Script placement: Telegram's docs recommend loading telegram-web-app.js as
 * early as possible, but THIS Next version's beforeInteractive strategy is
 * restricted to the ROOT layout only (node_modules/next/dist/docs/01-app/
 * 03-api-reference/02-components/script.md — "beforeInteractive scripts must
 * be placed inside the root layout"). Using it here would silently no-op the
 * strategy. The default afterInteractive strategy in a route layout still
 * loads before this route's own components mount, and every access in
 * src/lib/tma/platform/telegram-host.ts is null-guarded and effect-scoped
 * (never at module eval time), so afterInteractive is safe here. The platform
 * provider additionally polls for boot, so a late script load still resolves.
 */
export const metadata: Metadata = {
  title: productPageTitle("Driver"),
};

export default function TmaLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Script src="https://telegram.org/js/telegram-web-app.js?62" strategy="afterInteractive" />
      {children}
    </>
  );
}
