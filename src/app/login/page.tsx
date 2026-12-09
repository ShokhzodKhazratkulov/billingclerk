"use client";

import React, { useEffect, useState, Suspense } from "react";
import { authClient } from "@/lib/auth-client";
import { safeNext } from "@/lib/safe-next";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/components/kit/toast";
import { KitButton } from "@/components/kit/button";
import { Alert, Card } from "antd";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { HaulspanMark } from "@/components/brand/haulspan-mark";

/**
 * better-auth reports a failed OAuth callback by redirect, not by response:
 *   /api/auth/error?error=X → /?error=X → /login?next=%2F%3Ferror%3DX
 * so the code lands either directly in ?error= or nested inside ?next=. Read
 * both, and strip it from the post-login destination so a later success does
 * not bounce the user to "/?error=…". Before this, every rejection rendered as
 * a plain login page — indistinguishable from a refresh (D-2026-0903-1).
 */
function readAuthError(params: URLSearchParams): { code: string | null; dest: string } {
  const direct = params.get("error");
  // safeNext FIRST, on the raw value: it is the open-redirect guard for this
  // sink. Only a value it already accepts gets parsed further.
  const next = safeNext(params.get("next"));
  const nested = new URL(next, "http://placeholder.invalid");
  const code = direct || nested.searchParams.get("error");
  if (!nested.searchParams.has("error")) return { code, dest: next };
  nested.searchParams.delete("error");
  return { code, dest: `${nested.pathname}${nested.search}${nested.hash}` };
}

/** Copy per better-auth error code. Keep it actionable — the reader is usually
 *  an invited driver on a phone, not an engineer. */
function authErrorCopy(code: string): string {
  switch (code) {
    case "unable_to_create_user":
      return "We couldn't set up your account. Your invitation may be missing, expired, or sent to a different email. Ask your admin for a fresh invite link and sign in with the invited Google account.";
    case "access_denied":
      return "Google sign-in was cancelled. Try again.";
    case "signup_disabled":
      return "New sign-ups are invite-only. Ask your admin for an invite link.";
    default:
      return `Sign-in failed (${code}). Try again, or send this code to your admin.`;
  }
}

function LoginPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { code: authError, dest } = readAuthError(searchParams);
  const [isLoading, setIsLoading] = useState(false);
  const [isVerifying, setIsVerifying] = useState(true);

  useEffect(() => {
    // Check if user is already logged in
    const checkSession = async () => {
      try {
        const { data: session } = await authClient.getSession();
        if (session) {
          router.replace(dest);
        }
      } catch (err) {
        console.error("Session check failed", err);
      } finally {
        setIsVerifying(false);
      }
    };
    checkSession();
  }, [router, dest]);

  const handleGoogleLogin = async () => {
    setIsLoading(true);
    try {
      await authClient.signIn.social({
        provider: "google",
        callbackURL: dest,
      });
    } catch (err) {
      console.error("Login failed", err);
      toast.error("Login failed. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  if (isVerifying) {
    return (
      <div className="w-full flex-1 bg-background flex items-center justify-center">
        <div
          role="status"
          aria-label="Checking your session"
          className="w-8 h-8 border-3 border-primary/20 border-t-primary rounded-full animate-spin motion-reduce:animate-none"
        />
      </div>
    );
  }

  return (
    <div className="w-full flex-1 bg-background flex flex-col items-center justify-center p-6 selection:bg-info-bg">
      <div className="w-full max-w-[420px]">
        <Card
          variant="borderless"
          styles={{ body: { padding: 0 } }}
          className="bg-card p-10 rounded-3xl border border-border shadow-modal flex flex-col items-center text-center"
        >
          <HaulspanMark height={24} priority className="mb-8 max-w-full" />

          <h1 className="[font-family:var(--font-haulspan-display)] text-[28px] font-bold text-foreground tracking-tight leading-tight">
            {HAULSPAN_IDENTITY.masterBrand}
          </h1>
          <p className="mt-2 text-[12px] font-bold text-muted-foreground uppercase tracking-[0.18em]">
            {HAULSPAN_IDENTITY.descriptor}
          </p>
          <p className="mt-4 mb-10 text-sm text-muted-foreground">
            {HAULSPAN_IDENTITY.tagline}
          </p>

          {authError ? (
            <Alert
              type="error"
              showIcon
              role="alert"
              className="mb-6 w-full text-left"
              message={authErrorCopy(authError)}
            />
          ) : null}

          <div className="w-full space-y-4">
            <KitButton
              htmlType="button"
              variant="outline"
              onClick={handleGoogleLogin}
              disabled={isLoading}
              className="w-full h-14 gap-4 rounded-xl hover:-translate-y-0.5 group"
            >
              {isLoading ? (
                <div className="w-5 h-5 border-2 border-border-strong border-t-foreground rounded-full animate-spin motion-reduce:animate-none" />
              ) : (
                <>
                  <svg className="w-5 h-5" viewBox="0 0 24 24">
                    <path
                      fill="#4285F4"
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.84 14.1c-.22-.66-.35-1.36-.35-2.1s.13-1.44.35-2.1V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l3.66-2.84z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                    />
                  </svg>
                  <span className="text-[14px] font-bold text-foreground tracking-tight">Login with Google</span>
                </>
              )}
            </KitButton>
          </div>

          <div className="mt-12 flex flex-col items-center gap-6">
            <div className="h-px w-12 bg-border" />
            <p className="text-2xs font-bold text-muted-foreground uppercase tracking-widest text-center px-4 leading-relaxed">
              {HAULSPAN_IDENTITY.endorsement}
            </p>
          </div>
        </Card>

      </div>
    </div>
  );
}

export default function LoginPage() {
  // useSearchParams() requires a Suspense boundary under the App Router.
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}
