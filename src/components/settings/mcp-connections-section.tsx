"use client";

import { useRef } from "react";
import { CircleNotch, Plugs, Trash } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import {
  type McpGrantSummary,
  useMcpGrants,
  useRevokeMcpGrant,
} from "@/lib/hooks/use-mcp-grants";
import { mcpCapabilityLabel, mcpRedirectOrigin } from "@/lib/mcp/connection-display";
import { MCP_FULL_INBOX_V1_CAPABILITY } from "@/lib/mcp/capabilities";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

function dateLabel(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "Never used";
}

/**
 * Detection needs the fact prevention needs. Consent shows where a code is
 * about to go; this shows where a live connector's codes actually went, so an
 * approval the owner now doubts can be re-examined after the fact. Same parser
 * as the consent card, so the two surfaces cannot disagree. Plain text, never a
 * link — the destination is attacker-controlled.
 */
function RedirectDestination({ redirectUris }: { redirectUris: string[] }) {
  if (redirectUris.length === 0) {
    return (
      <span className="font-semibold text-destructive">
        Unknown — no recorded destination
      </span>
    );
  }
  // Dedupe on the ORIGIN, not the URI: two codes bound to the same origin under
  // different callback paths are one destination to the human judging this row.
  // Unparseable entries are kept and surfaced, never dropped — a destination we
  // cannot read is the one most worth showing.
  const seen = new Set<string>();
  const displays = redirectUris
    .map((uri) => mcpRedirectOrigin(uri))
    .filter((redirect) => {
      const key = redirect.kind === "origin" ? redirect.origin : `unknown:${redirect.reason}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return (
    <span className="flex flex-col gap-0.5">
      {displays.map((redirect, index) =>
        redirect.kind === "origin" ? (
          <span key={index} className="break-all font-mono text-foreground">
            <bdi dir="ltr">{redirect.origin}</bdi>
          </span>
        ) : (
          <span key={index} className="font-semibold text-destructive">
            {redirect.reason === "missing"
              ? "Unknown — no recorded destination"
              : "Unknown — recorded destination is not a usable web address"}
          </span>
        )
      )}
    </span>
  );
}

export function McpConnectionsSection() {
  const grants = useMcpGrants();
  const revoke = useRevokeMcpGrant();
  const confirm = useConfirm();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const revokeButtons = useRef(
    new Map<string, HTMLButtonElement | HTMLAnchorElement>()
  );

  async function handleRevoke(grant: McpGrantSummary) {
    if (revoke.isPending) return;
    const accepted = await confirm({
      title: "Revoke connector?",
      body: (
        <>
          Unverified client <bdi dir="auto">{grant.clientName || "Unnamed client"}</bdi>{" "}
          (client ID <bdi dir="auto">{grant.clientId}</bdi>) will immediately lose
          access to <bdi dir="auto">{grant.orgName}</bdi> and must complete
          organization consent again to reconnect.
        </>
      ),
      confirmLabel: "Revoke access",
    });
    if (!accepted) return;

    const rows = grants.data?.grants ?? [];
    const index = rows.findIndex((row) => row.id === grant.id);
    const focusTargetId = rows[index + 1]?.id ?? rows[index - 1]?.id;
    try {
      await revoke.mutateAsync(grant.id);
      toast.success("Connector access revoked.");
      requestAnimationFrame(() => {
        const focusTarget = focusTargetId
          ? revokeButtons.current.get(focusTargetId)
          : undefined;
        (focusTarget ?? headingRef.current)?.focus();
      });
    } catch (error) {
      toast.error(
        error instanceof Error
          ? `${error.message} The connections list was refreshed; check before retrying.`
          : "Revocation could not be confirmed. Check the refreshed connections list before retrying."
      );
      requestAnimationFrame(() => {
        (revokeButtons.current.get(grant.id) ?? headingRef.current)?.focus();
      });
    }
  }

  return (
    <div className="space-y-4">
      <p className="sr-only" role="status" aria-live="polite">
        {grants.isPending
          ? "Loading authorized connectors."
          : grants.isError
            ? ""
            : `${grants.data.grants.length} authorized connector${grants.data.grants.length === 1 ? "" : "s"} loaded.`}
      </p>
      <div>
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-bold text-foreground"
        >
          AI chat connectors
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          OAuth clients delegated to one {HAULSPAN_IDENTITY.masterBrand} TMS
          organization. Every call is re-checked against the live membership and role shown here.
        </p>
      </div>

      {grants.isPending ? (
        <div aria-busy="true">
          <div
            aria-hidden="true"
            className="h-24 animate-pulse rounded-xl bg-muted motion-reduce:animate-none"
          />
        </div>
      ) : grants.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {grants.error.message}
        </p>
      ) : grants.data.grants.length === 0 ? (
        <div className="rounded-xl border bg-muted/40 p-5 text-sm text-muted-foreground">
          No AI chat connectors are currently authorized.
        </div>
      ) : (
        <ul className="space-y-3">
          {grants.data.grants.map((grant) => (
            <li key={grant.id} className="rounded-xl border bg-muted/40 p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-2">
                  <div className="flex items-center gap-2">
                    <Plugs
                      aria-hidden="true"
                      focusable="false"
                      className="size-4 shrink-0"
                      weight="bold"
                    />
                    <div className="min-w-0">
                      <p className="text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">
                        Unverified client
                      </p>
                      <p className="break-all text-sm font-bold text-foreground">
                        <bdi dir="auto">{grant.clientName || "Unnamed client"}</bdi>
                      </p>
                    </div>
                    {/*
                      F6 / C-18 parity: the consent screen's own "requesting
                      write access" fact, shown again here so an owner
                      deciding whether to trust a LIVE connector sees the same
                      thing the person who approved it saw.
                    */}
                    <Badge
                      variant={
                        grant.capabilities.includes(MCP_FULL_INBOX_V1_CAPABILITY)
                          ? "error"
                          : grant.capabilities.includes("write")
                          ? "warning"
                          : grant.capabilities.includes("propose")
                            ? "info"
                            : "neutral"
                      }
                      className="shrink-0"
                    >
                      {mcpCapabilityLabel(grant.capabilities)}
                    </Badge>
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Codes sent to</dt>
                    <dd>
                      <RedirectDestination redirectUris={grant.redirectUris} />
                    </dd>
                    <dt className="text-muted-foreground">Client ID</dt>
                    <dd className="break-all font-mono text-muted-foreground">
                      <bdi dir="auto">{grant.clientId}</bdi>
                    </dd>
                    <dt className="text-muted-foreground">Organization</dt>
                    <dd className="break-words text-foreground">{grant.orgName}</dd>
                    <dt className="text-muted-foreground">Organization ID</dt>
                    <dd className="break-all font-mono text-muted-foreground">
                      <bdi dir="auto">{grant.orgId}</bdi>
                    </dd>
                    <dt className="text-muted-foreground">Live role</dt>
                    <dd className={grant.role ? "capitalize text-foreground" : "font-semibold text-destructive"}>
                      {grant.role ?? "No active membership"}
                    </dd>
                    <dt className="text-muted-foreground">Membership ID</dt>
                    <dd className="break-all font-mono text-muted-foreground">
                      {grant.membershipId ? (
                        <bdi dir="auto">{grant.membershipId}</bdi>
                      ) : (
                        "Unavailable"
                      )}
                    </dd>
                    <dt className="text-muted-foreground">Granted</dt>
                    <dd className="text-foreground">{dateLabel(grant.createdAt)}</dd>
                    <dt className="text-muted-foreground">Last used</dt>
                    <dd className="text-foreground">{dateLabel(grant.lastUsedAt)}</dd>
                  </dl>
                </div>
                <Button
                  ref={(node) => {
                    if (node) revokeButtons.current.set(grant.id, node);
                    else revokeButtons.current.delete(grant.id);
                  }}
                  type="button"
                  size="sm"
                  variant="destructive"
                  aria-disabled={revoke.isPending || undefined}
                  aria-busy={
                    (revoke.isPending && revoke.variables === grant.id) || undefined
                  }
                  className="aria-disabled:pointer-events-none aria-disabled:bg-muted aria-disabled:text-muted-foreground"
                  onClick={() => void handleRevoke(grant)}
                >
                  {revoke.isPending && revoke.variables === grant.id ? (
                    <CircleNotch
                      aria-hidden="true"
                      focusable="false"
                      className="animate-spin motion-reduce:animate-none"
                    />
                  ) : (
                    <Trash aria-hidden="true" focusable="false" weight="bold" />
                  )}
                  {revoke.isPending && revoke.variables === grant.id
                    ? "Revoking…"
                    : "Revoke"}
                  <span className="sr-only">
                    {" "}unverified client {grant.clientName || "unnamed client"},
                    client ID {grant.clientId}, for {grant.orgName}
                  </span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
