"use client";

/**
 * WS-3: the shared "email this contact" quick action used by load-drawer's
 * broker contact card, overdue-call-list's AR rows, and driver-profile's
 * contact block. Each of those sites used to render a dumb `mailto:` link
 * that bounced the user out to their OS mail client.
 *
 * Now: if the org has at least one send-capable Gmail connection
 * (useGmailConnections — already org-scoped server-side, C-2), the trigger
 * opens the IN-APP compose dialog (EmailComposeDialog → POST /api/gmail/send,
 * which re-checks org ownership + send policy via requireGmailConnectionAccess
 * — this component does not need to, and must not, trust a client-picked
 * connectionId beyond what the hook returned). With zero send-capable
 * connections, it falls back to the previous mailto: link (RFC 6068 — literal
 * `@`, no encodeURIComponent) plus a "Connect your email" link to /emails so
 * the affordance is discoverable — never a dead end.
 *
 * EmailComposeDialog is dynamically imported (mirrors load-drawer's existing
 * dynamic(() => import(LoadCustomerUpdates)) and email-workspace.tsx/
 * email-account-menu.tsx's own dynamic EmailComposeDialog/EmailSettingsDialog
 * imports) to keep it out of the initial bundle of every call site — none of
 * load-drawer, overdue-call-list, or driver-profile-details need Gmail
 * compose in their first paint.
 */
import * as React from "react";
import dynamic from "next/dynamic";
import { EnvelopeSimple } from "@/components/kit/icons";
import { Select as AntdSelect } from "antd";
import { isCustomerUpdateSender } from "@/components/load-customer-updates-state";
import { useGmailConnections } from "@/lib/hooks/use-gmail";
import type { GmailConnectionSummary } from "@/lib/gmail/types";
import { cn } from "@/lib/utils";
import { KitButton } from "@/components/kit/button";

const EmailComposeDialog = dynamic(() =>
  import("@/components/email/email-compose-dialog").then(
    (module) => module.EmailComposeDialog
  )
);

/** mailto: must keep a LITERAL @ (RFC 6068) — do NOT encodeURIComponent the
 *  addr-spec or `@`→%40 / `+`→%2B breaks plus-tagged addresses + stricter
 *  mail clients. Only strip whitespace and angle brackets (header injection
 *  guard). Ported verbatim from overdue-call-list.tsx's mailtoHref. */
function mailtoHref(email: string): string {
  const clean = email.replace(/[\s<>]/g, "");
  return `mailto:${clean}`;
}

export interface EmailQuickActionProps {
  /** Recipient address. No render when falsy (parent should already gate this). */
  email: string;
  /** Prefilled compose subject; also used verbatim as the mailto ?subject=. */
  subject?: string;
  /** Extra class names for the trigger/link element. */
  className?: string;
  /** Native title/tooltip text on the trigger element (e.g. the raw email
   *  address, for an icon-only trigger). */
  title?: string;
  /** Trigger contents; defaults to an envelope icon + the email address. */
  children?: React.ReactNode;
}

/** Compose-or-mailto quick action. See file header for the full contract. */
export function EmailQuickAction({
  email,
  subject,
  className,
  title,
  children,
}: EmailQuickActionProps) {
  const connections = useGmailConnections();
  const [open, setOpen] = React.useState(false);
  const [connectionId, setConnectionId] = React.useState<string | null>(null);

  const senders = React.useMemo(
    () => (connections.data?.connections ?? []).filter(isCustomerUpdateSender),
    [connections.data]
  );
  const selected: GmailConnectionSummary | undefined =
    senders.find((sender) => sender.id === connectionId) ?? senders[0];

  const trigger = children ?? (
    <>
      <EnvelopeSimple className="w-3.5 h-3.5" weight="bold" /> {email}
    </>
  );

  // No connection configured (or still loading with nothing cached yet):
  // preserve the previous mailto: behavior, plus a discoverable connect
  // affordance — never a dead button.
  if (senders.length === 0) {
    const href = subject
      ? `${mailtoHref(email)}?subject=${encodeURIComponent(subject)}`
      : mailtoHref(email);
    return (
      <span className="inline-flex items-center gap-1.5 flex-wrap">
        <a
          href={href}
          title={title}
          className={cn(
            "inline-flex items-center gap-1.5 hover:text-foreground transition-colors w-fit",
            className
          )}
        >
          {trigger}
        </a>
        <a
          href="/emails"
          className="text-2xs font-medium text-primary hover:underline w-fit"
        >
          Connect your email
        </a>
      </span>
    );
  }

  return (
    <>
      <span className="inline-flex items-center gap-1 flex-wrap">
        <KitButton
          type="button"
          variant="link"
          title={title}
          onClick={() => setOpen(true)}
          className={cn(
            "h-auto w-fit gap-1.5 p-0 text-current hover:text-foreground",
            className
          )}
        >
          {trigger}
        </KitButton>
        {senders.length > 1 && (
          // Not a <label>: AntdSelect renders its own internal `role="combobox"`
          // input, not a native form control the jsx-a11y nesting heuristic can
          // see, so a wrapping <label> would be flagged as unassociated. The
          // accessible name comes from aria-label below (same contract as the
          // pre-antd native <select>, which also set aria-label explicitly).
          <span className="inline-flex items-center gap-1">
            <AntdSelect
              size="small"
              variant="borderless"
              value={selected?.id}
              onChange={(id) => setConnectionId(id)}
              aria-label={`Send ${email} from`}
              className="text-2xs"
              popupMatchSelectWidth={false}
              options={senders.map((sender) => ({
                value: sender.id,
                label: sender.emailAddress,
              }))}
            />
          </span>
        )}
      </span>
      {open && selected ? (
        <EmailComposeDialog
          connectionId={selected.id}
          accountEmail={selected.emailAddress}
          signatureEnabled={selected.signatureEnabled}
          sendConfirmationMode={selected.sendConfirmationMode}
          draft={{ mode: "New", to: email, subject: subject ?? "" }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
