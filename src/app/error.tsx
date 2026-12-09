"use client";

/**
 * Route-level error boundary for everything under the root layout. The layout
 * (and its CSS) is still mounted when this renders, so design tokens apply.
 * captureError routes the exception to Sentry with a scope tag and prints the
 * structured local line, same as every server-side error path.
 */
import { useEffect } from "react";
import { Result } from "antd";
import { captureError } from "@/lib/observe";
import { KitButton } from "@/components/kit/button";

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    captureError(error, { scope: "app.route-error", extra: { digest: error.digest } });
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-8">
      <Result
        status="error"
        title={
          // antd Result renders `title` as a plain <div> (measured:
          // node_modules/antd/es/result/index.js), not a heading — the
          // pre-migration markup here was a literal <h1>. Screen-reader users
          // navigate failure states by heading; restore that with an <h1>
          // whose own styles are reset to inherit antd's `.ant-result-title`
          // typography instead of the UA stylesheet's 2em/bold/margin.
          <h1 style={{ margin: 0, font: "inherit", color: "inherit" }}>
            Something went wrong
          </h1>
        }
        subTitle={
          <>
            The error has been reported. Try again — your data is safe.
            {error.digest ? ` (Ref: ${error.digest})` : null}
          </>
        }
        extra={
          <KitButton
            htmlType="button"
            onClick={reset}
            className="h-auto rounded-lg bg-foreground px-5 py-2 text-sm text-background hover:bg-foreground hover:opacity-90"
          >
            Try again
          </KitButton>
        }
      />
    </div>
  );
}
