"use client";

import { useRef, useState } from "react";
import {
  CircleNotch,
  Eye,
  Lightning,
  PencilSimpleLine,
  ShieldCheck,
  Warning,
} from "@/components/kit/icons";
import { Card, Alert } from "antd";
import { KitButton } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/kit/radio-group";
import {
  MCP_WRITE_CAPABILITY,
  type McpAccessLevel,
} from "@/lib/mcp/capabilities";
import { mcpRedirectOrigin } from "@/lib/mcp/connection-display";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

interface ConsentFormProps {
  clientId: string;
  clientName: string;
  redirectUri: string;
  consentCode: string;
  scopes: string[];
  organizations: Array<{ id: string; name: string; role: string }>;
}

const ACCESS_LEVEL_CHOICES = [
  {
    value: "view",
    label: "View only",
    summary: "Read TMS data allowed by your Haulspan role",
    detail:
      "Can read role-allowed loads, Billing, cash, the decision queue, and exact Gmail or document evidence in the organization you select. Cannot save proposals or run actions.",
    icon: Eye,
  },
  {
    value: "propose",
    label: "View + proposals",
    summary: "Prepare role-allowed TMS work without executing it",
    detail:
      "Can do everything in View only and save attributable action proposals inside the selected organization. Cannot approve or execute those proposals.",
    icon: PencilSimpleLine,
  },
  {
    value: "operate",
    label: "Limited actions",
    summary: "Run only explicitly supported low-risk TMS actions",
    detail:
      "Can read and propose within your live role. Right now, it can acknowledge a system-health alert. It cannot change money, send email, delete records, reconcile payments, dismiss, or snooze work.",
    icon: Lightning,
  },
  {
    value: "full",
    label: "Full TMS actions",
    summary: "Run every currently registered TMS action your role allows",
    detail:
      "Can change invoice and payment records, accept document amounts, manage payer matching, send drafted Gmail, and manage decision-queue work in the selected organization. Only the currently registered actions named for this tier are included; your live role remains the boundary.",
    icon: ShieldCheck,
  },
] as const satisfies ReadonlyArray<{
  value: McpAccessLevel;
  label: string;
  summary: string;
  detail: string;
  icon: typeof Eye;
}>;

export function isMcpConsentSelectionComplete(
  orgId: string,
  accessLevel: McpAccessLevel | "",
  fullAccessAcknowledged: boolean
): boolean {
  return Boolean(
    orgId &&
      accessLevel &&
      (accessLevel !== "full" || fullAccessAcknowledged)
  );
}

export function ConsentForm(props: ConsentFormProps) {
  const redirect = mcpRedirectOrigin(props.redirectUri);
  const actionAccessRequested = props.scopes.includes(MCP_WRITE_CAPABILITY);
  const [orgId, setOrgId] = useState(
    props.organizations.length === 1 ? props.organizations[0]?.id ?? "" : ""
  );
  const [accessLevel, setAccessLevel] = useState<McpAccessLevel | "">(
    actionAccessRequested ? "" : "view"
  );
  const [fullAccessAcknowledged, setFullAccessAcknowledged] = useState(false);
  const [decision, setDecision] = useState<"allow" | "deny" | null>(null);
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  async function finishConsent(accept: boolean) {
    if (
      submittingRef.current ||
      (accept &&
        !isMcpConsentSelectionComplete(
          orgId,
          accessLevel,
          fullAccessAcknowledged
        ))
    ) {
      return;
    }
    submittingRef.current = true;
    setDecision(accept ? "allow" : "deny");
    setError(null);
    try {
      const decisionResponse = await fetch("/api/mcp/grants/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accept,
          consentCode: props.consentCode,
          clientId: props.clientId,
          ...(accept
            ? {
                orgId,
                accessLevel,
                ...(accessLevel === "full"
                  ? { fullAccessAcknowledged }
                  : {}),
              }
            : {}),
        }),
      });
      const decisionBody = (await decisionResponse.json().catch(() => null)) as
        | { error?: string; redirectURI?: string }
        | null;
      if (!decisionResponse.ok) {
        throw new Error(
          decisionBody?.error ?? "Organization consent could not be saved."
        );
      }

      if (!decisionBody?.redirectURI) {
        throw new Error(
          accept
            ? "OAuth consent could not be completed."
            : "OAuth denial could not be completed."
        );
      }
      window.location.assign(decisionBody.redirectURI);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Consent could not be completed.");
      submittingRef.current = false;
      setDecision(null);
    }
  }

  return (
    <Card
      variant="borderless"
      styles={{ body: { padding: 0 } }}
      className="w-full max-w-2xl rounded-2xl border bg-card p-6 shadow-lg sm:p-8"
    >
      <h1 className="text-2xl font-bold text-foreground">
        Connect to {HAULSPAN_IDENTITY.masterBrand}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Choose one organization and an access ceiling. Every request remains
        bound to your live Haulspan membership and role in that organization.
        The connector receives only tools allowed by both boundaries.
      </p>
      <p className="mt-2 text-sm text-muted-foreground">
        Check where the authorization code will be sent. Any client may call
        itself anything; only the destination below identifies who receives access.
      </p>

      <dl className="mt-6 space-y-4 rounded-xl border bg-muted/40 p-4 text-sm">
        {/*
          Top line, above the name, because it is the deciding fact: the name is
          attacker-chosen free text and three separately registered clients all
          named "Claude" already exist in production. Origin only, rendered as
          plain text — never a link to an attacker-controlled callback.
        */}
        <div>
          <dt className="font-semibold text-muted-foreground">
            Authorization code will be sent to
          </dt>
          {redirect.kind === "origin" ? (
            <dd className="mt-1 break-all font-mono text-base font-bold text-foreground">
              <bdi dir="ltr">{redirect.origin}</bdi>
            </dd>
          ) : (
            <dd className="mt-1 text-base font-bold text-destructive">
              Unknown destination —{" "}
              {redirect.reason === "missing"
                ? "this request carried no return address."
                : "this request's return address is not a usable web address."}{" "}
              Deny it.
            </dd>
          )}
        </div>
        {/*
          Plan §14 rule 13: the OAuth write request is shown alongside the
          redirect origin — not buried in the scope bullet list — while the
          actual grant is chosen in the access-level selector below. Driven
          entirely by props.scopes; a request that omits write never renders
          this warning or enables mutation levels.
        */}
        {actionAccessRequested && (
          <div>
            <dt className="font-semibold text-destructive">
              This connector requested action access
            </dt>
            <dd className="mt-1 text-foreground">
              This request allows you to choose a level below. Haulspan grants
              only the level you select—even when the connector asks for the
              broader OAuth write scope.
            </dd>
          </div>
        )}
        <div>
          <dt className="font-semibold text-muted-foreground">Unverified client name</dt>
          <dd className="mt-1 break-all text-foreground">
            <bdi dir="auto">{props.clientName}</bdi>
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-muted-foreground">Client ID</dt>
          <dd className="mt-1 break-all font-mono text-xs text-foreground">
            {props.clientId}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-muted-foreground">
            Connector request ceiling
          </dt>
          <dd className="mt-1 space-y-2 text-foreground">
            <p>
              {actionAccessRequested
                ? `The connector asked to read operational and billing data and to request mutations. Your access-level choice below can narrow that request.`
                : `Read-only access to operational and billing data in the organization you select. This connector cannot change ${HAULSPAN_IDENTITY.masterBrand} data.`}
            </p>
            <ul className="list-disc space-y-1 pl-5">
              {props.scopes.map((scope) => (
                <li key={scope}>
                  <code className="break-all text-xs">{scope}</code>
                  {scope === "offline_access"
                    ? " — stay connected with a rotating refresh credential until you revoke access."
                    : scope === MCP_WRITE_CAPABILITY
                      ? ` — a protocol-level ceiling for mutations; your selected Haulspan access level remains the effective authority.`
                      : " — access requested by this client."}
                </li>
              ))}
            </ul>
          </dd>
        </div>
      </dl>

      <fieldset className="mt-6 space-y-3">
        <legend
          id="mcp-access-level-legend"
          className="text-sm font-semibold text-foreground"
        >
          Choose access level
        </legend>
        <p id="mcp-access-level-help" className="text-xs text-muted-foreground">
          Start narrow. You can revoke this connection and choose a different
          level later.
        </p>
        <RadioGroup
          name="accessLevel"
          value={accessLevel}
          onValueChange={(value) => {
            setAccessLevel(value as McpAccessLevel);
            setFullAccessAcknowledged(false);
          }}
          aria-labelledby="mcp-access-level-legend"
          aria-describedby="mcp-access-level-help"
          required
          className="mt-3 grid gap-3"
        >
          {ACCESS_LEVEL_CHOICES.map((choice) => {
            const Icon = choice.icon;
            const disabled = choice.value !== "view" && !actionAccessRequested;
            return (
              <RadioGroupItem
                key={choice.value}
                value={choice.value}
                disabled={disabled}
                className={`flex min-h-24 w-full items-start rounded-xl border p-4 ${
                  disabled
                    ? "cursor-not-allowed bg-muted/50"
                    : "cursor-pointer transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                }`}
              >
                <span className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-foreground">
                    <Icon
                      aria-hidden="true"
                      focusable="false"
                      className="size-4"
                      weight="bold"
                    />
                  </span>
                  <span className="min-w-0 text-left">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-bold text-foreground">
                        {choice.label}
                      </span>
                      {disabled && (
                        <span className="text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">
                          Not requested
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs font-semibold text-foreground">
                      {choice.summary}
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                      {choice.detail}
                    </span>
                  </span>
                </span>
              </RadioGroupItem>
            );
          })}
        </RadioGroup>

        {accessLevel === "full" && (
          <div className="rounded-xl border border-warning/50 bg-warning-bg p-4">
            <div className="flex items-start gap-3">
              <Warning
                aria-hidden="true"
                focusable="false"
                className="mt-0.5 size-5 shrink-0 text-warning"
                weight="bold"
              />
              <div className="min-w-0">
                <p id="mcp-full-access-warning" className="text-sm font-bold text-foreground">
                  Full TMS actions can cause real financial and external effects
                </p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Full TMS actions can mark invoices paid, record short or overpayments,
                  accept document amounts, send drafted customer email, and hide
                  or restore decision-queue work. Every action is still re-checked live,
                  attributed, idempotent, and audited.
                </p>
                <Checkbox
                  checked={fullAccessAcknowledged}
                  onCheckedChange={(checked) =>
                    setFullAccessAcknowledged(checked === true)
                  }
                  aria-describedby="mcp-full-access-warning"
                  className="mt-3 items-start text-xs font-semibold text-foreground"
                >
                  I understand that this connector can change TMS money records and send email within the selected organization and my live role.
                </Checkbox>
              </div>
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="mt-6 space-y-3">
        <legend id="mcp-organization-legend" className="text-sm font-semibold text-foreground">
          Organization
        </legend>
        <p className="text-xs text-muted-foreground">
          Haulspan re-checks this membership and role on every connector request.
          A suspension, removal, or role change takes effect immediately.
        </p>
        <RadioGroup
          name="organization"
          value={orgId}
          onValueChange={setOrgId}
          aria-labelledby="mcp-organization-legend"
          className="mt-3 grid gap-3"
        >
          {props.organizations.map((organization) => (
            <RadioGroupItem
              key={organization.id}
              value={organization.id}
              className="flex w-full cursor-pointer items-start rounded-xl border p-4 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
            >
              <span className="min-w-0">
                <span className="block break-words text-sm font-semibold text-foreground">
                  {organization.name}
                </span>
                <span className="block text-xs capitalize text-muted-foreground">
                  Live Haulspan role: {organization.role}
                </span>
              </span>
            </RadioGroupItem>
          ))}
        </RadioGroup>
      </fieldset>

      {error && (
        <Alert
          role="alert"
          type="error"
          showIcon
          title={error}
          className="mt-4 text-sm font-medium"
        />
      )}

      <p role="status" aria-live="polite" className="sr-only">
        {decision === "allow"
          ? "Authorizing connector."
          : decision === "deny"
            ? "Denying connector access."
            : ""}
      </p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end">
        <KitButton
          htmlType="button"
          variant="outline"
          aria-disabled={decision !== null}
          aria-busy={decision === "deny" || undefined}
          className="aria-disabled:pointer-events-none aria-disabled:bg-muted aria-disabled:text-muted-foreground"
          onClick={() => void finishConsent(false)}
        >
          {decision === "deny" && (
            <CircleNotch
              aria-hidden="true"
              focusable="false"
              className="animate-spin motion-reduce:animate-none"
            />
          )}
          {decision === "deny" ? "Denying…" : "Deny"}
        </KitButton>
        <KitButton
          htmlType="button"
          disabled={
            !isMcpConsentSelectionComplete(
              orgId,
              accessLevel,
              fullAccessAcknowledged
            ) && decision === null
          }
          aria-disabled={decision !== null || undefined}
          aria-busy={decision === "allow" || undefined}
          className="aria-disabled:pointer-events-none aria-disabled:bg-muted aria-disabled:text-muted-foreground"
          onClick={() => void finishConsent(true)}
        >
          {decision === "allow" && (
            <CircleNotch
              aria-hidden="true"
              focusable="false"
              className="animate-spin motion-reduce:animate-none"
            />
          )}
          {decision === "allow"
            ? "Allowing access…"
            : accessLevel === "view"
              ? "Allow view access"
              : accessLevel === "propose"
                ? "Allow proposals"
                : accessLevel === "operate"
                  ? "Allow limited actions"
                  : accessLevel === "full"
                    ? "Allow full TMS actions"
                  : "Choose an access level"}
        </KitButton>
      </div>
    </Card>
  );
}
