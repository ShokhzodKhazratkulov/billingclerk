import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  EmailPolishSuggestions,
  selectGmailPolishSuggestion,
} from "@/components/email/email-polish-suggestions";
import type { GmailPolishSuggestions } from "@/lib/gmail/types";

const suggestions = [
  {
    id: "polish-concise-1",
    label: "Concise",
    tone: "concise",
    subject: null,
    body: "Load 42 was delivered.",
  },
  {
    id: "polish-professional-2",
    label: "Professional",
    tone: "professional",
    subject: "Load 42 delivery update",
    body: "We are writing to confirm that load 42 was delivered.",
  },
  {
    id: "polish-warm-3",
    label: "Warm",
    tone: "warm",
    subject: "Good news about load 42",
    body: "Good news—load 42 was delivered.",
  },
] satisfies GmailPolishSuggestions;

describe("EmailPolishSuggestions", () => {
  it("renders three explicit choices while explaining that the original is retained", () => {
    const html = renderToStaticMarkup(
      createElement(EmailPolishSuggestions, {
        suggestions,
        onSelect: vi.fn(),
        onDismiss: vi.fn(),
      })
    );

    expect(html).toContain("Your original stays unchanged until you choose one.");
    expect(html).toContain("Use Concise polished draft");
    expect(html).toContain("Use Professional polished draft");
    expect(html).toContain("Use Warm polished draft");
    expect(html).toContain("Keep original");
  });

  it("changes content only when a suggestion is selected", () => {
    expect(
      selectGmailPolishSuggestion("Existing subject", suggestions[0])
    ).toEqual({
      subject: "Existing subject",
      body: "Load 42 was delivered.",
    });
    expect(
      selectGmailPolishSuggestion("Existing subject", suggestions[1])
    ).toEqual({
      subject: "Load 42 delivery update",
      body: "We are writing to confirm that load 42 was delivered.",
    });
  });
});
