import { Card, Result } from "antd";
import { KitButton } from "@/components/kit/button";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { HaulspanMark } from "@/components/brand/haulspan-mark";

/**
 * App-wide 404 (App Router convention — rendered for any unmatched route).
 * Server component: no client hooks, matches the centered-card visual
 * language of /login (bg-background shell, bg-card panel, muted copy).
 *
 * Deliberately NOT `<Result status="404">`: measured against installed antd
 * 6.5.3 (node_modules/antd/es/result/index.js's `Icon` helper) — for the
 * three "exception" statuses (404/500/403) the `icon` prop is IGNORED
 * outright and antd always renders its own generic illustration instead.
 * That would replace the house's branded "404" badge with a stock office
 * SVG, a real identity regression (house design law: one committed visual
 * language, not a generic kit's default look). `status` is left unset
 * (defaults to "info", which — unlike the exception statuses — DOES respect
 * a custom `icon`) so Result's title/subTitle/extra layout is adopted while
 * the badge stays the house one.
 *
 * The "Back to dashboard" action is `KitButton href="/"` rather than a
 * next/link-wrapped button: BD-20's anchor-composition rule (kit/button.tsx
 * file header) is that antd Button already renders as `<a>` when given
 * `href`, and antd Button has no Slot primitive for wrapping next/link — the
 * adapter's sanctioned answer for exactly this case.
 */
export default function NotFound() {
  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-[420px]">
        <Card
          variant="borderless"
          styles={{ body: { padding: 0 } }}
          className="bg-card p-10 rounded-[40px] border border-border shadow-[0_32px_64px_-16px_rgba(0,0,0,0.08)] flex flex-col items-center text-center"
        >
          <Result
            icon={
              <HaulspanMark height={22} className="mx-auto max-w-full" />
            }
            title={
              // antd Result renders `title` as a plain <div> (measured:
              // node_modules/antd/es/result/index.js), not a heading — the
              // pre-migration markup here was a literal <h1>. Restore it for
              // screen-reader heading navigation; style reset to inherit
              // antd's `.ant-result-title` typography instead of the UA
              // stylesheet's 2em/bold/margin.
              <h1 style={{ margin: 0, font: "inherit", color: "inherit" }}>
                {HAULSPAN_IDENTITY.masterBrand}
              </h1>
            }
            subTitle="404 — This page doesn't exist, or you don't have access to it."
            extra={
              <KitButton
                href="/"
                className="w-full h-12 rounded-[22px] hover:-translate-y-0.5 transition-all active:scale-[0.98] text-sm font-bold tracking-tight"
              >
                Back to dashboard
              </KitButton>
            }
          />
        </Card>
      </div>
    </div>
  );
}
