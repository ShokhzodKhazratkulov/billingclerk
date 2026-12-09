import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

export const metadata: Metadata = {
  title: productPageTitle("Accidents"),
};

export default function AccidentsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
