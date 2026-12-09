"use client";

/**
 * Last-resort error boundary — catches errors thrown by the ROOT layout
 * itself, where Next unmounts everything including our CSS pipeline. That is
 * why this file uses inline styles, not Tailwind: when it renders, globals.css
 * may never have loaded. It must also render its own <html>/<body>.
 *
 * Errors here are the worst kind (whole app down for that user), so report to
 * Sentry explicitly — the usual instrumentation may not have run.
 */
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#fafafa",
          color: "#171717",
          fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
        }}
      >
        <div style={{ textAlign: "center", padding: "2rem", maxWidth: "28rem" }}>
          <h1 style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "0.5rem" }}>
            Something went wrong
          </h1>
          <p style={{ fontSize: "0.875rem", color: "#525252", marginBottom: "1.5rem" }}>
            The error has been reported. Try again — if it keeps happening,
            reload the page or come back in a minute.
            {error.digest ? ` (Ref: ${error.digest})` : null}
          </p>
          <button
            onClick={reset}
            style={{
              padding: "0.5rem 1.25rem",
              borderRadius: "0.5rem",
              border: "1px solid #d4d4d4",
              background: "#171717",
              color: "#fff",
              fontSize: "0.875rem",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
