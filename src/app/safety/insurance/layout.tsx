import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx here is "use client" (can't export metadata directly), so this
// pass-through layout carries the route's browser-tab title.
export const metadata: Metadata = {
  title: productPageTitle("Insurance"),
};

export default function InsuranceLayout({ children }: { children: React.ReactNode }) {
  return children;
}
