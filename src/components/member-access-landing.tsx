"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { HaulspanMark } from "@/components/brand/haulspan-mark";
import { OrganizationSwitcher } from "@/components/organization-switcher";
import { Button } from "@/components/kit/button";

export function MemberAccessLanding({ email, isDriver, accessError }: {
  email?: string;
  isDriver: boolean;
  accessError?: { retry: () => void; retrying: boolean };
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    setPending(true);
    setError(null);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error("Sign out failed. Please try again.");
      queryClient.clear();
      window.location.replace("/login");
    } catch {
      setError("Could not sign out. Please try again.");
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-6 py-12">
      <div className="w-full max-w-lg space-y-6 rounded-xl bg-card p-6 shadow-sm sm:p-10">
        <HaulspanMark height={32} accessibleLabel={HAULSPAN_IDENTITY.masterBrand} />
        <div className="space-y-3">
          <h1 className="font-display text-2xl font-semibold text-foreground">
            {accessError ? "Could not check your access" : isDriver ? "Use the Haulspan mobile app" : "Office access is unavailable"}
          </h1>
          {email && <p className="break-words text-sm text-muted-foreground">Signed in as {email}</p>}
          <p role={accessError ? "alert" : undefined} className="text-sm leading-relaxed text-foreground">
            {accessError
              ? "We could not check your access. Please try again."
              : isDriver
              ? "Open the Haulspan mobile app and sign in with this account to see your assigned work, inspections, pay, and messages."
              : "This account has no active office access in the selected company. Switch company or contact your administrator for help."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {isDriver && !accessError && <a href="billingclerk:///" className="inline-flex min-h-10 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Open Haulspan</a>}
          {accessError && <Button onClick={accessError.retry} disabled={accessError.retrying}>
            {accessError.retrying ? "Trying again…" : "Try again"}
          </Button>}
          <OrganizationSwitcher />
          <Button variant="outline" onClick={signOut} disabled={pending}>
            {pending ? "Signing out…" : "Sign out"}
          </Button>
        </div>
        {isDriver && !accessError && <p className="text-sm text-muted-foreground">If the app is not installed, open the TestFlight invitation provided by your administrator, install Haulspan, then continue with Google using this same account.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    </main>
  );
}
