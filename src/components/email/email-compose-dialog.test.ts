import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/kit/confirm", () => ({
  useConfirm: () => vi.fn(),
}));

vi.mock("@/lib/hooks/use-gmail", () => ({
  useGmailAi: () => ({
    isPending: false,
    mutate: vi.fn(),
  }),
  useSendGmail: () => ({
    isPending: false,
    mutate: vi.fn(),
  }),
}));

vi.mock("@/components/kit/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

import { EmailComposeDialog } from "@/components/email/email-compose-dialog";

function signatureSwitch(signatureEnabled: boolean): string {
  const html = renderToStaticMarkup(
    createElement(EmailComposeDialog, {
      connectionId: "conn-a",
      accountEmail: "dispatch@test.example",
      signatureEnabled,
      draft: { mode: "New" },
      onClose: vi.fn(),
    })
  );
  return html.match(/<button[^>]*role="switch"[^>]*>/)?.[0] ?? "";
}

describe("EmailComposeDialog", () => {
  it("initializes the signature toggle from the selected Gmail account", () => {
    expect(signatureSwitch(false)).toContain('aria-checked="false"');
    expect(signatureSwitch(true)).toContain('aria-checked="true"');
  });
});
