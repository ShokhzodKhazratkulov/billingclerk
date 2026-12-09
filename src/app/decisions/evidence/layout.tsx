import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx here is "use client" (can't export metadata directly — Next.js requires a
// server component for that), so this minimal layout carries the route's browser-tab
// title. Pure pass-through, no wrapping markup — same pattern as /jobs/layout.tsx.
//
// MERGE NOTE (release ← main): the title goes through `productPageTitle`, not a
// hardcoded legacy product name. The release branch this deploys from is rebranded
// (Haulspan) and `src/brand/public-name-guard.test.ts` fails any literal legacy
// product name outside an explicit technical context.
export const metadata: Metadata = {
  title: productPageTitle("Evidence"),
};

export default function EvidenceLayout({ children }: { children: React.ReactNode }) {
  return children;
}
