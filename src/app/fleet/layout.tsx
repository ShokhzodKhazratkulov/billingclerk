import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx files under /fleet are "use client" (they cannot export metadata),
// so this pass-through layout carries the route's browser-tab title.
export const metadata: Metadata = {
  title: productPageTitle("Fleet"),
};

export default function FleetLayout({ children }: { children: React.ReactNode }) {
  return children;
}
