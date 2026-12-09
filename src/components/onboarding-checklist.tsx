"use client";

import { toast } from "@/components/kit/toast";
import { CheckCircle, Circle, ArrowRight, X } from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { useMe } from "@/lib/hooks/use-me";
import {
  useOnboarding,
  useDismissOnboarding,
  type OnboardingStep,
} from "@/lib/hooks/use-onboarding";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

/** The five setup steps, in the order a new org naturally works through them. */
const STEPS: { key: OnboardingStep; label: string; cta: string; href: string }[] = [
  { key: "team", label: "Invite your team", cta: "Invite", href: "/settings?tab=team" },
  { key: "driver", label: "Add your first driver", cta: "Add driver", href: "/drivers" },
  { key: "broker", label: "Add a broker to your contact book", cta: "Add broker", href: "/customers" },
  { key: "load", label: "Create your first load", cta: "Go to dispatch", href: "/dispatch" },
  { key: "qbo", label: "Connect QuickBooks", cta: "Connect", href: "/settings?tab=api" },
];

/**
 * Getting-started checklist (Phase 7 #3) — the dashboard's activation nudge for
 * a fresh org. Five steps, each "does the org have >=1 of X yet"; a done step
 * shows a filled check, an open step shows its CTA. The whole card hides once
 * every step is done OR an admin dismisses it (dismissal is per-ORG, shared
 * across the team — stored in OrgConfig, gated to admin on the server).
 *
 * Renders nothing until we KNOW the state (no flash of an empty checklist on a
 * fully-set-up org), and nothing when complete/dismissed.
 */
export function OnboardingChecklist() {
  const { data, isLoading } = useOnboarding();
  const { data: me } = useMe();
  const dismiss = useDismissOnboarding();

  // Don't paint until loaded, and never on a complete or dismissed org.
  if (isLoading || !data) return null;
  if (data.complete || data.dismissed) return null;

  const canDismiss = me?.role === "owner" || me?.role === "admin";
  const doneCount = Object.values(data.steps).filter(Boolean).length;

  const handleDismiss = async () => {
    try {
      await dismiss.mutateAsync(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to dismiss the checklist.");
    }
  };

  return (
    <section
      aria-label="Getting started checklist"
      className="rounded-xl border bg-card p-5 sm:p-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-foreground">Get set up</h2>
          <p className="text-xs text-muted-foreground mt-1">
            {doneCount} of {STEPS.length} done — finish these to get the most out of {HAULSPAN_IDENTITY.webProductName}.
          </p>
        </div>
        {canDismiss && (
          <KitButton
            variant="ghost"
            size="icon-sm"
            onClick={handleDismiss}
            isLoading={dismiss.isPending}
            aria-label="Dismiss checklist"
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X weight="bold" />
          </KitButton>
        )}
      </div>

      <ul className="mt-4 flex flex-col gap-1">
        {STEPS.map(({ key, label, cta, href }) => {
          const done = data.steps[key];
          return (
            <li
              key={key}
              className="flex items-center gap-3 py-2 border-t first:border-t-0"
            >
              {done ? (
                <CheckCircle weight="fill" className="w-5 h-5 text-success shrink-0" />
              ) : (
                <Circle className="w-5 h-5 text-muted-foreground/40 shrink-0" />
              )}
              <span
                className={
                  done
                    ? "flex-1 min-w-0 text-sm text-muted-foreground line-through"
                    : "flex-1 min-w-0 text-sm text-foreground"
                }
              >
                {label}
              </span>
              {!done && (
                // BD-20 anchor-composition rule (kit/button.tsx file header):
                // no antd Slot, so the Link-wrapped `asChild` composition
                // becomes `href` pass-through — antd Button renders as `<a>`
                // when given `href`.
                <KitButton href={href} variant="outline" size="sm" className="shrink-0">
                  {cta}
                  <ArrowRight weight="bold" />
                </KitButton>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
