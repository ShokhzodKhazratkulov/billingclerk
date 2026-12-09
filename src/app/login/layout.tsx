import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";
import { PublicInformationLinks } from "@/components/public-information";

// page.tsx here is "use client" (can't export metadata directly — Next.js
// requires a server component for that), so this minimal layout carries the
// route's browser-tab title and public links, including before JS hydrates.
export const metadata: Metadata = {
  title: productPageTitle("Sign in"),
};

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col">
      <div className="flex flex-1">{children}</div>
      <footer className="px-6 py-6 text-muted-foreground">
        <PublicInformationLinks />
      </footer>
    </div>
  );
}
