"use client";

import React, { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { KitButton } from "@/components/kit/button";
import { Card } from "antd";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { HaulspanMark } from "@/components/brand/haulspan-mark";

/**
 * Invite-acceptance landing. The emailed link is /accept-invite?token=...
 * We stash the token in a short-lived cookie, then start Google sign-in. On
 * first account-create, the auth before-hook reads that cookie and requires the
 * token to match a pending invite — so acceptance is tied to the link, not just
 * a matching email.
 */
/** Pre-OAuth token states from GET /api/invitations/validate. */
type ValidState =
  | "loading"
  | "accepting"
  | "valid"
  | "used"
  | "expired"
  | "invalid"
  | "missing";

function AcceptInviteInner() {
  const params = useSearchParams();
  const token = params.get("token");
  const completing = params.get("complete") === "1";
  // "missing" is derivable from the URL at first render — lazy-init instead of
  // a synchronous setState inside the effect (React Compiler forbids that).
  const [status, setStatus] = useState<ValidState>(() =>
    completing ? "accepting" : token ? "loading" : "missing"
  );
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!completing) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/invitations/accept", {
          method: "POST",
          cache: "no-store",
        });
        if (cancelled) return;
        if (!response.ok) {
          setStatus("invalid");
          return;
        }
        window.location.replace("/");
      } catch {
        if (!cancelled) setStatus("invalid");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [completing]);

  useEffect(() => {
    if (completing) return;
    if (!token) return;
    // Validate the token BEFORE offering Continue-with-Google. Without this the
    // user would round-trip through Google OAuth only to hit an opaque auth
    // error when the before-hook rejected a used/expired/rotated token. Here we
    // surface a clean message up front and only set the cookie + show the button
    // for a genuinely acceptable invite.
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/invitations/validate?token=${encodeURIComponent(token)}`);
        const data = await res.json();
        if (cancelled) return;
        const state = (data?.state as ValidState) ?? "invalid";
        setEmail(data?.email ?? null);
        setStatus(state);
        if (state === "valid") {
          // 15-minute cookie, lax so it survives the OAuth redirect round-trip.
          // Secure on HTTPS (prod). HttpOnly isn't possible for a JS-set cookie;
          // the token also lives in the URL we already hold, so the marginal XSS
          // exposure is bounded and the cookie is short-lived + single-use.
          const secure = window.location.protocol === "https:" ? "; Secure" : "";
          document.cookie = `invite_token=${encodeURIComponent(token)}; Path=/; Max-Age=900; SameSite=Lax${secure}`;
        }
      } catch {
        if (!cancelled) setStatus("invalid");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [completing, token]);

  const accept = async () => {
    await authClient.signIn.social({
      provider: "google",
      callbackURL: "/accept-invite?complete=1",
    });
  };

  // Distinct copy per state — no more "You've been invited" on a dead link.
  const COPY: Record<Exclude<ValidState, "valid" | "loading" | "accepting">, { title: string; body: string }> = {
    missing: { title: "Invalid invitation link", body: "This link is missing its token. Ask your admin to re-send the invite." },
    invalid: { title: "This link isn't valid", body: "It may have been revoked or replaced by a newer invite. Ask your admin for a fresh link." },
    used: { title: "Invitation already used", body: "This invite has already been accepted. If that wasn't you, contact your admin." },
    expired: { title: "This invitation has expired", body: "Invites are valid for 14 days. Ask your admin to send a new one." },
  };

  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
      <Card
        variant="borderless"
        styles={{ body: { padding: 0 } }}
        className="bg-card rounded-[24px] border border-border shadow-sm p-10 max-w-md w-full text-center"
      >
        <div className="mb-6 flex flex-col items-center gap-3">
          <HaulspanMark height={16} className="max-w-full" />
          <div>
            <p className="[font-family:var(--font-haulspan-display)] text-lg font-bold text-foreground">
              {HAULSPAN_IDENTITY.masterBrand}
            </p>
            <p className="text-2xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              {HAULSPAN_IDENTITY.endorsement}
            </p>
          </div>
        </div>
        {status === "loading" || status === "accepting" ? (
          <p className="text-sm text-muted-foreground">
            {status === "accepting" ? "Finishing your access…" : "Checking your invitation…"}
          </p>
        ) : status === "valid" ? (
          <>
            <h1 className="[font-family:var(--font-haulspan-display)] text-2xl font-bold tracking-tight text-foreground">
              You&apos;ve been invited
            </h1>
            <p className="text-sm text-muted-foreground mt-2 mb-6">
              {email ? `Sign in as ${email} to join.` : "Sign in with the Google account that received this invite to join."}
            </p>
            <KitButton
              htmlType="button"
              onClick={accept}
              className="w-full h-12 rounded-xl bg-foreground text-sm font-bold text-background hover:bg-foreground hover:opacity-90"
            >
              Continue with Google
            </KitButton>
          </>
        ) : (
          <>
            <h1 className="[font-family:var(--font-haulspan-display)] text-2xl font-bold tracking-tight text-foreground">
              {COPY[status].title}
            </h1>
            <p className="text-sm text-muted-foreground mt-2">{COPY[status].body}</p>
          </>
        )}
      </Card>
    </div>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense fallback={null}>
      <AcceptInviteInner />
    </Suspense>
  );
}
