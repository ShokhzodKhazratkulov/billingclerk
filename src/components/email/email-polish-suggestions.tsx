"use client";

import { KitButton } from "@/components/kit/button";
import type {
  GmailPolishSuggestion,
  GmailPolishSuggestions,
} from "@/lib/gmail/types";

export function selectGmailPolishSuggestion(
  currentSubject: string,
  suggestion: GmailPolishSuggestion
): { subject: string; body: string } {
  return {
    subject: suggestion.subject ?? currentSubject,
    body: suggestion.body,
  };
}

export function EmailPolishSuggestions({
  suggestions,
  onSelect,
  onDismiss,
}: {
  suggestions: GmailPolishSuggestions;
  onSelect: (suggestion: GmailPolishSuggestion) => void;
  onDismiss: () => void;
}) {
  return (
    <section
      aria-labelledby="gmail-polish-suggestions-title"
      className="space-y-2 rounded-lg border bg-primary/3 p-3"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3
            id="gmail-polish-suggestions-title"
            className="text-sm font-semibold"
          >
            Choose a polished draft
          </h3>
          <p className="text-xs text-muted-foreground">
            Your original stays unchanged until you choose one.
          </p>
        </div>
        <KitButton size="xs" variant="ghost" onClick={onDismiss}>
          Keep original
        </KitButton>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.id}
            type="button"
            aria-label={`Use ${suggestion.label} polished draft`}
            className="min-w-0 rounded-lg border border-border-strong bg-card p-2 text-left transition-colors hover:border-primary hover:bg-surface-header focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onSelect(suggestion)}
          >
            <span className="block text-xs font-semibold">
              {suggestion.label}
            </span>
            <span className="block text-3xs capitalize text-muted-foreground">
              {suggestion.tone}
            </span>
            {suggestion.subject ? (
              <span className="mt-1 line-clamp-1 block text-xs font-medium">
                {suggestion.subject}
              </span>
            ) : null}
            <span className="mt-1 line-clamp-3 block whitespace-pre-wrap text-xs text-muted-foreground">
              {suggestion.body}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
