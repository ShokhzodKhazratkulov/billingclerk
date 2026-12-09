"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/kit/toast";
import { User, Key, Buildings, Bell } from "@/components/kit/icons";
import { AppShell } from "@/components/kit/app-shell";
import { authClient } from "@/lib/auth-client";
import { useMe, canAccessSection, type SettingsSection } from "@/lib/hooks/use-me";
import { ProfileSection } from "@/components/settings/profile-section";
import { TeamSection } from "@/components/settings/team-section";
import { CompanySection } from "@/components/settings/company-section";
import { TripOperationsSection } from "@/components/settings/trip-operations-section";
import { PtiSettingsSection } from "@/components/settings/pti-settings-section";
import { CreditLimitPolicySection } from "@/components/settings/credit-limit-policy-section";
import { FactorManagementSection } from "@/components/settings/factor-management-section";
import { NotificationsSection } from "@/components/settings/notifications-section";
import { ComplianceAlertsSection } from "@/components/settings/compliance-alerts-section";
import { NotificationRulesSection } from "@/components/settings/notification-rules-section";
import { AutomationsSection } from "@/components/settings/automations-section";
import { ARAgentSection } from "@/components/settings/ar-agent-section";
import { APIVaultSection } from "@/components/settings/api-vault-section";
import { LockedSection } from "@/components/settings/locked-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { PageHeader } from "@/components/kit/page-header";
import { useUrlState, enumCodec } from "@/lib/hooks/use-url-state";
import { useIsBelow } from "@/lib/hooks/use-media-query";

type Tab = "profile" | "company" | "notifications" | "team" | "api";

// Which section grant gates a tab (profile is self-scoped — always open).
const TAB_SECTION: Record<Tab, SettingsSection | null> = {
  profile: null,
  company: "company",
  notifications: "notifications",
  team: "team",
  api: "api",
};

export default function SettingsPage() {
  const router = useRouter();
  // Default to Profile, not API keys (P8: opening Settings should not land on
  // developer keys). Operational tabs (drivers/settlements/customers) moved to
  // their own top-level routes.
  const [activeTab, setActiveTab] = useState<Tab>("profile");
  const [isVerifying, setIsVerifying] = useState(true);
  const { data: me } = useMe();
  const isMobile = useIsBelow("md");

  // Deep-linkable tab: /settings?tab=team opens Team & Access, ?tab=api opens
  // API & Integrations. Profile is the default so it stays OUT of the URL (only
  // non-default state appears — clean URLs). enumCodec rejects any other value.
  // PUSH mode: switching settings tabs is a view-scale change, so Back steps
  // between them (defaultValue "profile" reverts a Back that removes the param).
  useUrlState("tab", activeTab === "profile" ? null : activeTab, setActiveTab, enumCodec<Tab>(["profile", "company", "notifications", "team", "api"]), {
    mode: "push",
    defaultValue: "profile",
  });

  useEffect(() => {
    const checkAuth = async () => {
      const { data } = await authClient.getSession();
      if (!data) {
        router.replace("/login");
        return;
      }
      setIsVerifying(false);
    };
    checkAuth();
  }, [router]);

  // QBO OAuth callback bounces back to /settings?tab=api&qbo=connected|error
  // (the consent redirect can't carry a toast). The callback already sets
  // ?tab=api so the API tab is selected at mount via useUrlState. Here we just
  // toast the outcome once and strip ?qbo= so a refresh doesn't re-toast; the
  // tab param is preserved. The fire-once ref guards StrictMode's double effect
  // run in dev (router.replace is async, so the param is still present on the
  // second synchronous pass — the ref, not the strip, is what dedupes).
  const qboToastFired = useRef(false);
  useEffect(() => {
    if (qboToastFired.current) return;
    const params = new URLSearchParams(window.location.search);
    const qbo = params.get("qbo");
    if (qbo !== "connected" && qbo !== "error" && qbo !== "realm_taken") return;
    qboToastFired.current = true;
    if (qbo === "connected") {
      toast.success("QuickBooks connected.");
    } else if (qbo === "realm_taken") {
      toast.error("This QuickBooks company is already connected to another organization.");
    } else {
      toast.error("QuickBooks connection failed. Please try again.");
    }
    params.delete("qbo");
    const qs = params.toString();
    router.replace(`/settings${qs ? `?${qs}` : ""}`);
  }, [router]);

  if (isVerifying) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-3 border-primary/20 border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  // Gate a tab's CONTENT (not its visibility): the tab stays clickable but shows
  // a locked empty-state when the viewer's role lacks the grant — mirroring the
  // server 403 without the dead-end fetch. Truth = canAccessSection (use-me.ts),
  // which mirrors require-role.ts.
  const isLocked = (tab: Tab) => {
    const tabSection = TAB_SECTION[tab];
    return tabSection !== null && !canAccessSection(me?.role, tabSection);
  };

  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <PageHeader title="Settings" className="mb-4" />
        {/* Config tabs only — operational screens live in the primary nav.
            Ant owns both the tablist and tabpanels so every aria-controls target
            is real. The rail becomes horizontal below md to preserve usable
            content width on phones. */}
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as Tab)}
          orientation={isMobile ? "horizontal" : "vertical"}
          className="min-w-0 md:gap-6"
        >
              <TabsList variant="pill" className="items-stretch gap-1 w-full md:w-52 max-w-full min-w-0">
                <TabsTrigger
                  value="profile"
                  className="h-auto justify-start gap-2 px-3 py-2 rounded-md min-w-0 whitespace-normal sm:whitespace-nowrap data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                >
                  <User className="w-4 h-4" weight={activeTab === "profile" ? "bold" : "light"} />
                  User Profile
                </TabsTrigger>
                <TabsTrigger
                  value="company"
                  className="h-auto justify-start gap-2 px-3 py-2 rounded-md min-w-0 whitespace-normal sm:whitespace-nowrap data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                >
                  <Buildings className="w-4 h-4" weight={activeTab === "company" ? "bold" : "light"} />
                  Company
                </TabsTrigger>
                <TabsTrigger
                  value="notifications"
                  className="h-auto justify-start gap-2 px-3 py-2 rounded-md min-w-0 whitespace-normal sm:whitespace-nowrap data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                >
                  <Bell className="w-4 h-4" weight={activeTab === "notifications" ? "bold" : "light"} />
                  Notifications
                </TabsTrigger>
                <TabsTrigger
                  value="team"
                  className="h-auto justify-start gap-2 px-3 py-2 rounded-md min-w-0 whitespace-normal sm:whitespace-nowrap data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                >
                  <User className="w-4 h-4" weight={activeTab === "team" ? "bold" : "light"} />
                  Team &amp; Access
                </TabsTrigger>
                <TabsTrigger
                  value="api"
                  className="h-auto justify-start gap-2 px-3 py-2 rounded-md min-w-0 whitespace-normal sm:whitespace-nowrap data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
                >
                  <Key className="w-4 h-4" weight={activeTab === "api" ? "bold" : "light"} />
                  API &amp; Integrations
                </TabsTrigger>
              </TabsList>

              <TabsContent value="profile" className="min-w-0">
                <ProfileSection />
              </TabsContent>
              <TabsContent value="company" className="min-w-0">
                {isLocked("company") ? <LockedSection role={me?.role ?? ""} /> : (
                  <div className="space-y-6">
                    <CompanySection />
                    <CreditLimitPolicySection />
                    <FactorManagementSection />
                    <TripOperationsSection />
                    <PtiSettingsSection />
                  </div>
                )}
              </TabsContent>
              <TabsContent value="notifications" className="min-w-0">
                <div className="space-y-6">
                  {!isLocked("notifications") && <NotificationsSection />}
                  {!isLocked("notifications") && <ComplianceAlertsSection />}
                  {!isLocked("notifications") && <NotificationRulesSection />}
                  <AutomationsSection role={me?.role} />
                  {!isLocked("notifications") && <ARAgentSection />}
                </div>
              </TabsContent>
              <TabsContent value="team" className="min-w-0">
                {isLocked("team") ? <LockedSection role={me?.role ?? ""} /> : <TeamSection />}
              </TabsContent>
              <TabsContent value="api" className="min-w-0">
                {isLocked("api") ? <LockedSection role={me?.role ?? ""} /> : <APIVaultSection />}
              </TabsContent>
        </Tabs>
      </div>
    </AppShell>
  );
}
