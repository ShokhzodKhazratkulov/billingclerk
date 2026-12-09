"use client";

import { useEffect, useState } from "react";

export type LocalLoadSource = { blob: Blob; filename: string; url: string };

/** Preview the user's local input; no extra upload or document fetch is needed. */
export function SourcePreview({ source }: { source: LocalLoadSource }) {
  const { url } = source;
  const [preview, setPreview] = useState<{ source: LocalLoadSource; text: string }>();
  const text = preview?.source === source ? preview.text : undefined;
  useEffect(() => {
    let active = true;
    if (source.blob.type.startsWith("text/plain")) {
      void source.blob.text().then((value) => { if (active) setPreview({ source, text: value }); });
    }
    return () => { active = false; };
  }, [source]);

  return (
    <aside aria-label="Rate confirmation source" className="min-w-0 rounded-xl border bg-muted/20 p-3 xl:sticky xl:top-0 xl:self-start">
      <details open>
        <summary className="cursor-pointer text-sm font-semibold">Source preview</summary>
        <p className="my-2 break-words text-xs text-muted-foreground">{source.filename}</p>
        {source.blob.type === "application/pdf" && url ? (
          <iframe title="Rate confirmation PDF" src={url} className="h-[55vh] min-h-64 w-full rounded-md border bg-white" />
        ) : source.blob.type.startsWith("image/") && url ? (
          // A local blob cannot use the server image optimizer.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="Imported rate confirmation" className="max-h-[65vh] w-full rounded-md object-contain" />
        ) : text !== undefined ? (
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words text-sm">{text}</pre>
        ) : <p className="text-sm text-muted-foreground">Use the original document to check imported details.</p>}
        {url && <a href={url} download={source.filename} className="mt-3 inline-flex min-h-8 items-center text-sm text-primary underline underline-offset-4">Download original</a>}
      </details>
    </aside>
  );
}
