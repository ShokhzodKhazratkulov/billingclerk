import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditActivitySourceLink } from "./audit-activity-source";

function runtimeSourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return runtimeSourceFiles(absolute);
    if (!/\.(?:ts|tsx)$/.test(entry.name)) return [];
    if (/\.(?:test|spec|fixture)\.(?:ts|tsx)$/.test(entry.name)) return [];
    return [absolute];
  });
}

describe("auditActivitySourceLink", () => {
  it("deep-links addressable source records and URL-encodes their ids", () => {
    expect(auditActivitySourceLink({ entityType: "Load", entityId: "load/a b" })).toEqual({
      href: "/dispatch?load=load%2Fa%20b",
      label: "Open load",
    });
    expect(auditActivitySourceLink({ entityType: "Trip", entityId: "trip/a b" })).toEqual({
      href: "/trips?trip=trip%2Fa%20b",
      label: "Open Trip",
    });
    expect(auditActivitySourceLink({ entityType: "Driver", entityId: "driver1" })?.href)
      .toBe("/drivers?driver=driver1");
    expect(auditActivitySourceLink({ entityType: "Customer", entityId: "customer1" })?.href)
      .toBe("/customers?contact=customer1");
    expect(auditActivitySourceLink({ entityType: "Settlement", entityId: "statement1" })?.href)
      .toBe("/settlements?hq=statement1");
    expect(auditActivitySourceLink({ entityType: "LoadInspection", entityId: "inspection1" })?.href)
      .toBe("/inspections/inspection1");
    // SAF-4a: a claim's audit rows (claim.create / claim.approved / …) deep-link to its detail page.
    expect(auditActivitySourceLink({ entityType: "Claim", entityId: "claim/a b" })).toEqual({
      href: "/claims/claim%2Fa%20b",
      label: "Open claim",
    });
    // SAF-5: a roadside audit row deep-links to the register's drawer.
    expect(auditActivitySourceLink({ entityType: "RoadsideInspection", entityId: "insp/1" })).toEqual({
      href: "/safety/roadside?inspection=insp%2F1",
      label: "Open inspection",
    });
    // SAF-6: an accident audit row opens the exact register drawer.
    expect(auditActivitySourceLink({ entityType: "Accident", entityId: "acc/1" })).toEqual({
      href: "/safety/accidents?accident=acc%2F1",
      label: "Open accident",
    });
  });

  it("links child/config entities only to their truthful owning surface", () => {
    expect(auditActivitySourceLink({ entityType: "Financials", entityId: "fin1" }))
      .toEqual({ href: "/billing", label: "Open Billing" });
    expect(auditActivitySourceLink({ entityType: "InvoicePayment", entityId: "pay1" }))
      .toEqual({ href: "/billing", label: "Open Billing" });
    expect(auditActivitySourceLink({ entityType: "RemittanceBatch", entityId: "batch1" }))
      .toEqual({ href: "/billing", label: "Open Billing" });
    expect(auditActivitySourceLink({ entityType: "LoadAccessorial", entityId: "accessorial1" }))
      .toEqual({ href: "/billing", label: "Open Billing" });
    expect(auditActivitySourceLink({ entityType: "DriverDocument", entityId: "doc1" }))
      .toEqual({ href: "/drivers", label: "Open Drivers" });
    // FND-1: entityType alone cannot distinguish a driver's DQ file from an
    // org's company document, so BOTH route to /compliance.
    expect(auditActivitySourceLink({ entityType: "ComplianceDoc", entityId: "doc1" }))
      .toEqual({ href: "/compliance", label: "Open Compliance" });
    expect(auditActivitySourceLink({ entityType: "ComplianceDocVersion", entityId: "v1" }))
      .toEqual({ href: "/compliance", label: "Open Compliance" });
    expect(auditActivitySourceLink({ entityType: "GmailThread", entityId: "thread1" }))
      .toEqual({ href: "/emails", label: "Open Emails" });
    expect(auditActivitySourceLink({ entityType: "Organization", entityId: "org1" }))
      .toEqual({ href: "/settings", label: "Open Settings" });
    expect(auditActivitySourceLink({ entityType: "LoadWorkflow", entityId: "workflow1" }))
      .toEqual({ href: "/dispatch", label: "Open Dispatch" });
    expect(auditActivitySourceLink({ entityType: "DriverExpense", entityId: "expense1" }))
      .toEqual({ href: "/settlements", label: "Open Settlements" });
    expect(auditActivitySourceLink({ entityType: "MobileDevice", entityId: "device1" }))
      .toEqual({ href: "/drivers", label: "Open Drivers" });
    expect(auditActivitySourceLink({ entityType: "PtiSubmissionFence", entityId: "fence/1" }))
      .toEqual({ href: "/drivers", label: "Open Drivers" });
    expect(auditActivitySourceLink({ entityType: "TripCompensation", entityId: "comp1" }))
      .toEqual({ href: "/trips", label: "Open Trips" });
    expect(auditActivitySourceLink({ entityType: "TripOpportunityWatch", entityId: "watch1" }))
      .toEqual({ href: "/trips", label: "Open Trips" });
    expect(auditActivitySourceLink({ entityType: "TripOpportunityAlert", entityId: "alert1" }))
      .toEqual({ href: "/trips", label: "Open Trips" });
    expect(auditActivitySourceLink({ entityType: "TripPlanningCandidate", entityId: "candidate1" }))
      .toEqual({ href: "/trips", label: "Open Trips" });
    expect(auditActivitySourceLink({ entityType: "DriverCompensationPolicy", entityId: "policy1" }))
      .toEqual({ href: "/settings", label: "Open Settings" });
    expect(auditActivitySourceLink({ entityType: "Factor", entityId: "factor1" }))
      .toEqual({ href: "/settings", label: "Open Settings" });
    expect(auditActivitySourceLink({ entityType: "GmailCustomerUpdateDelivery", entityId: "delivery1" }))
      .toEqual({ href: "/emails", label: "Open Emails" });
  });

  it("does not deep-link deleted records to a different surviving record", () => {
    expect(auditActivitySourceLink({
      action: "customer.delete",
      entityType: "Customer",
      entityId: "deleted-customer",
    })).toEqual({ href: "/customers", label: "Open Contacts" });
    expect(auditActivitySourceLink({
      action: "driver.delete",
      entityType: "Driver",
      entityId: "deleted-driver",
    })).toEqual({ href: "/drivers", label: "Open Drivers" });
  });

  it("maps every literal AuditLog entity type used by runtime source", () => {
    const entityTypes = new Set<string>();
    const entityPattern = /entityType:\s*["']([^"']+)["']/g;
    for (const file of runtimeSourceFiles(path.join(process.cwd(), "src"))) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(entityPattern)) {
        if (match[1]) entityTypes.add(match[1]);
      }
    }

    const unmapped = [...entityTypes]
      .filter((entityType) => !auditActivitySourceLink({
        action: "source.guard",
        entityType,
        entityId: "source-id",
      }))
      .sort();
    expect(unmapped).toEqual([]);
  });

  it("does not fabricate a link for unknown or incomplete entities", () => {
    expect(auditActivitySourceLink({ entityType: "Load", entityId: null })).toBeNull();
    expect(auditActivitySourceLink({ entityType: "UnknownThing", entityId: "x" })).toBeNull();
    expect(auditActivitySourceLink({ entityType: null, entityId: null })).toBeNull();
  });
});
