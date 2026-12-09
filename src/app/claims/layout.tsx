import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx here is "use client" (can't export metadata directly), so this
// minimal layout carries the route's browser-tab title. Pure pass-through.
export const metadata: Metadata = {
  title: productPageTitle("Claims"),
};

export default function ClaimsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
