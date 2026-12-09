import type { EmailContent } from "@/lib/email-content";

/** Render the same document the transport sends, isolated from the app. */
export function EmailContentPreview({ content }: { content: EmailContent }) {
  return (
    <div className="space-y-3">
      <iframe
        title={`Email preview: ${content.subject}`}
        srcDoc={content.html}
        sandbox=""
        referrerPolicy="no-referrer"
        className="h-96 w-full rounded-md border bg-background"
      />
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Text version</summary>
        <div className="mt-2 whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 text-xs leading-relaxed">
          {content.body}
        </div>
      </details>
    </div>
  );
}
