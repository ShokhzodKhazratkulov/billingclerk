"use client";

/**
 * Driver TMA (S3) — Capture screen: mounts the EXISTING <InspectCaptureFlow>
 * against the token minted by POST /api/tma/inspections, driving the SAME
 * /api/inspect/* routes the public capture page used. ZERO SERVER IMPORTS
 * (C-8): only inspection-shared / react-query / ui primitives / tma libs.
 *
 * Done-detection: InspectCaptureFlow has NO onSigned callback prop — the
 * existing web page (src/app/inspect/[token]/page.tsx) owns the
 * GET /api/inspect/state query itself and switches screens when a refetch
 * flips vm.state to "done" (SignStep's onSigned is wired to onRefetch, which
 * just re-queries state; the STATE TRANSITION is what the caller watches,
 * not a separate signal). This component reproduces that exact pattern
 * rather than adding a prop to InspectCaptureFlow — no additive change to
 * that component was needed. enableClosingConfirmation is left ON (from the
 * load-detail entry point) while state is "active" and turned off once the
 * screen resolves to "done" or a dead link (compliance: only-while-dirty).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle } from "@phosphor-icons/react";
import { tmaJson } from "@/lib/tma/request";
import {
  INSPECTION_CONDITION_LABELS,
  type InspectStateActiveVM,
  type InspectStateVM,
} from "@/lib/inspection-shared";
import { InspectCaptureFlow } from "@/components/inspect/inspect-capture-flow";
import { Button } from "@/components/tma/tma-button";
import {
  useBackNavigation,
  useClosingConfirmation,
  useTmaPlatform,
} from "@/lib/tma/platform/provider";
import {
  HOME_SCREEN_PROMPT_KEY,
  shouldOfferHomeScreen,
} from "@/lib/tma/core/home-screen-prompt";
import { TmaSkeleton } from "./tma-shell";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";

/**
 * "Add to home screen" offer (8.0+). Rendered on the inspection success screen
 * because that is the first moment the driver has proven the app is useful to
 * them. The decision itself is a pure function in core/ so the policy is
 * testable; this component only supplies host state and persists the outcome.
 */
function HomeScreenOffer() {
  const platform = useTmaPlatform();
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [status, stored] = await Promise.all([
        platform.homeScreen.check(),
        platform.draftStorage.get(HOME_SCREEN_PROMPT_KEY),
      ]);
      if (cancelled) return;
      const offer = shouldOfferHomeScreen({
        isSupported: platform.homeScreen.isSupported,
        status,
        stored,
        completedFlow: true,
      });
      if (offer) {
        setVisible(true);
        void platform.draftStorage.set(HOME_SCREEN_PROMPT_KEY, "pending");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [platform]);

  if (!visible) return null;

  return (
    <div className="mx-4 space-y-2 tma-panel tma-surface">
      <p className="text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
        Add Driver to your home screen?
      </p>
      <p className="text-xs text-[var(--tma-hint,#707579)]">
        Open your loads in one tap, without finding the chat first.
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          className="h-11 flex-1"
          onClick={() => {
            platform.haptics.impact("light");
            platform.homeScreen.add();
            void platform.draftStorage.set(HOME_SCREEN_PROMPT_KEY, "added");
            setVisible(false);
          }}
        >
          Add
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 flex-1"
          onClick={() => {
            void platform.draftStorage.set(HOME_SCREEN_PROMPT_KEY, "dismissed");
            setVisible(false);
          }}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}

function DoneSummary({ vm }: { vm: InspectStateActiveVM }) {
  const partyLabel = vm.phase === "Pickup" ? "Consignor" : "Consignee";
  const rows: Array<{ label: string; value: string; tabular?: boolean }> = [];
  if (vm.load.loadNumber) rows.push({ label: "Load", value: vm.load.loadNumber });
  if (vm.load.vehicleInfo) rows.push({ label: "Vehicle", value: vm.load.vehicleInfo });
  if (vm.load.vin) rows.push({ label: "VIN", value: vm.load.vin, tabular: true });
  if (vm.fields.odometer != null) {
    rows.push({
      label: "Odometer",
      value: vm.fields.odometer.toLocaleString(),
      tabular: true,
    });
  }
  if (vm.fields.conditions.length > 0)
    rows.push({
      label: "Conditions",
      value: vm.fields.conditions
        .map((condition) => INSPECTION_CONDITION_LABELS[condition])
        .join(", "),
    });
  if (vm.fields.partyName) {
    rows.push({ label: partyLabel, value: vm.fields.partyName });
  }
  rows.push({ label: "Photos", value: String(vm.photos.length), tabular: true });
  rows.push({
    label: "Damage entries",
    value: String(vm.damages.length),
    tabular: true,
  });

  return (
    <div className="tma-surface tma-animate-in space-y-4 p-4 text-center">
      <CheckCircle className="mx-auto size-12 text-[var(--tma-success-fill,#107048)]" weight="fill" />
      <div>
        <h1 className="tma-type-title text-[var(--tma-text,#0a0a0a)]">Inspection complete ✓</h1>
        <p className="mt-1 text-sm text-[var(--tma-hint,#707579)]">
          {vm.phase} inspection signed. Nothing more to do here.
        </p>
      </div>
      <dl className="space-y-1.5 text-left">
        {rows.map(({ label, value, tabular }) => (
          <div key={label} className="flex items-start justify-between gap-3 text-sm">
            <dt className="shrink-0 text-[var(--tma-hint,#707579)]">{label}</dt>
            <dd
              className={`min-w-0 text-right font-medium break-words text-[var(--tma-text,#0a0a0a)] ${
                tabular ? "tma-tabular" : ""
              }`}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function CaptureScreen({
  token,
  onDone,
}: {
  token: string;
  onDone: () => void;
}) {
  const platform = useTmaPlatform();
  const query = useQuery<InspectStateVM>({
    queryKey: ["tma", "inspect-state", token],
    queryFn: () => tmaJson<InspectStateVM>(`/api/inspect/state?token=${encodeURIComponent(token)}`),
  });

  const vm = query.data;
  const isActive = vm?.state === "active";

  // Closing confirmation only-while-the-capture-is-active (dirty); the hook
  // clears it on unmount so back nav cannot leave it stuck on for the session.
  useClosingConfirmation(isActive);

  const handleBack = React.useCallback(() => {
    if (isActive) {
      void platform.ui
        .confirm("Leave this inspection? Your progress is saved.")
        .then((confirmed) => {
          if (confirmed) onDone();
        });
      return;
    }
    onDone();
  }, [isActive, onDone, platform]);

  useBackNavigation(handleBack);

  if (query.isPending) return <TmaSkeleton rows={4} />;

  if (query.isError) {
    return (
      <div className="mx-4 tma-surface p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title={query.error instanceof Error ? query.error.message : "Couldn't load this inspection"}
          action={{
            label: "Retry",
            onClick: () => void query.refetch(),
          }}
          className="tma-animate-in"
        />
      </div>
    );
  }

  if (!vm) return null;

  if (vm.state === "active") {
    return <InspectCaptureFlow token={token} vm={vm} onRefetch={() => void query.refetch()} />;
  }
  if (vm.state === "done") {
    return (
      <div className="tma-surface tma-animate-in space-y-4 pb-8">
        <DoneSummary vm={vm} />
        {/* Offered only here — after a real completed flow, never on first
            launch — and never again once dismissed. */}
        <HomeScreenOffer />
        <div className="px-4">
          <Button type="button" variant="outline" className="h-11 w-full" onClick={onDone}>
            Back to load
          </Button>
        </div>
      </div>
    );
  }

  const copy = {
    invalid: tmaVisualKitCatalog.inspectionLinkInvalid,
    expired: tmaVisualKitCatalog.inspectionLinkExpired,
    revoked: tmaVisualKitCatalog.inspectionLinkRevoked,
  }[vm.state];

  return (
    <div className="p-4">
      <TmaVisualKit
        {...copy}
        action={{
          label: "Back to load",
          onClick: onDone,
        }}
        className="tma-animate-in"
      />
    </div>
  );
}
