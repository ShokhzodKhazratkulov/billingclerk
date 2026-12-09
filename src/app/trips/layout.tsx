import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";

export const metadata: Metadata = {
  title: productPageTitle("Trips"),
};

export default function TripsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
