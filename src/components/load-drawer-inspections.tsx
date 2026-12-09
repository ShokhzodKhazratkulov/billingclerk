"use client";

/**
 * The load drawer's Inspections (eBOL), Claims (SAF-4a) and Accidents (SAF-6)
 * sections, lifted out of load-drawer.tsx so the drawer stays under the LOC ceiling (spec
 * §4.6: the ≤3-line claims mount took it to 599; the ratchet wants a
 * shrinking change, not an allowlist entry). All three sections are lazy —
 * their fetches fire only once expanded — and keep their own anchor ids for
 * the section-nav chips.
 */
import { LoadInspectionsSection } from "@/components/load-inspections";
import { LoadDrawerClaims } from "@/components/load-drawer-claims";
import { LoadDrawerAccidents } from "@/components/load-drawer-accidents";
import type { Load } from "@/lib/hooks/use-loads";

export function LoadDrawerInspections({
  load,
  canManage,
  canVoid,
}: {
  load: Load;
  canManage: boolean;
  canVoid: boolean;
}) {
  return (
    <>
      <div id="load-drawer-inspections" className="scroll-mt-14">
        <LoadInspectionsSection
          loadId={load.id}
          loadNumber={load.loadNumber ?? null}
          vehicles={(load.order?.vehicles ?? []).filter((vehicle) => vehicle.assignedLoadId === load.id)}
          canManage={canManage}
          canVoid={canVoid}
        />
      </div>
      <div id="load-drawer-claims" className="scroll-mt-14">
        <LoadDrawerClaims loadId={load.id} />
      </div>
      <div id="load-drawer-accidents" className="scroll-mt-14">
        <LoadDrawerAccidents loadId={load.id} />
      </div>
    </>
  );
}
