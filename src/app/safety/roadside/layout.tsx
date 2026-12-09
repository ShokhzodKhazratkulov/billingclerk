import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx here is "use client" (can't export metadata directly), so this
// minimal layout carries the route's browser-tab title. Pure pass-through —
// each Wave B tree owns its own src/app/safety/<folder>/ pair; there is
// deliberately NO shared src/app/safety/layout.tsx (ARCH-SPEC-tree2 §0.10).
export const metadata: Metadata = {
  title: productPageTitle("Roadside inspections"),
};

export default function RoadsideLayout({ children }: { children: React.ReactNode }) {
  return children;
}
