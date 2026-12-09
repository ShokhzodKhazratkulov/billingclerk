import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

// page.tsx here is "use client" (can't export metadata directly), so this
// pass-through layout carries the route's browser-tab title.
export const metadata: Metadata = {
  title: productPageTitle("Drug & alcohol program"),
};

export default function DrugAlcoholLayout({ children }: { children: React.ReactNode }) {
  return children;
}
