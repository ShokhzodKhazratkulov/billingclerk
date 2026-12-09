import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

export const metadata: Metadata = { title: productPageTitle("Invoice") };

export default function InvoiceLayout({ children }: { children: React.ReactNode }) {
  return children;
}
