import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Card } from "antd";
import { ConsentForm } from "@/components/mcp/consent-form";
import { auth } from "@/lib/auth";
import {
  getMcpConsentContext,
  McpConsentError,
  type McpConsentContext,
} from "@/lib/mcp/consent";
import { captureError } from "@/lib/observe";
import { productPageTitle } from "@/brand/identity";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: productPageTitle("Authorize connector"),
};

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

export default async function McpConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const consentCode = one(params.consent_code);
  const clientId = one(params.client_id);
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) {
    const next = `/mcp/consent?${new URLSearchParams({
      consent_code: consentCode,
      client_id: clientId,
    }).toString()}`;
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }

  let context: McpConsentContext | null = null;
  let errorMessage: string | null = null;
  try {
    context = await getMcpConsentContext(session.user.id, consentCode, clientId);
  } catch (error) {
    errorMessage =
      error instanceof McpConsentError
        ? error.message
        : "This consent request could not be loaded.";
    if (!(error instanceof McpConsentError)) {
      captureError(error, { scope: "mcp.consent.page" });
    }
  }

  if (context) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-4 sm:p-8">
        <ConsentForm {...context} consentCode={consentCode} />
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <Card
        variant="borderless"
        styles={{ body: { padding: 0 } }}
        className="max-w-lg rounded-2xl border bg-card p-8 text-center"
      >
        <h1 className="[font-family:var(--font-haulspan-display)] text-2xl font-bold tracking-tight text-foreground">
          Consent unavailable
        </h1>
        <p className="mt-3 text-sm text-muted-foreground">{errorMessage}</p>
      </Card>
    </main>
  );
}
