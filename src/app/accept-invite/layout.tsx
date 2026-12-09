import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx here is "use client" (can't export metadata directly — Next.js
// requires a server component for that), so this minimal layout carries the
// route's browser-tab title. Pure pass-through, no wrapping markup.
export const metadata: Metadata = {
  title: productPageTitle("Accept invite"),
};

export default function AcceptInviteLayout({ children }: { children: React.ReactNode }) {
  return children;
}
