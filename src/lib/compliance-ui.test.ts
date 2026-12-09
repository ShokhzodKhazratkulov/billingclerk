import { describe, expect, it } from "vitest";
import {
  canExportDotPackage,
  complianceExportUrl,
  driverDocumentsHref,
  expiringDocumentsCsv,
  inspectionPhotoLabel,
  inspectionsCsv,
  inspectionStatusLabel,
  inspectionStatusVariant,
} from "./compliance-ui";
import { complianceExpiringKey, complianceExpiringUrl } from "./hooks/use-compliance";
import { inspectionIndexKey, inspectionIndexUrl } from "./hooks/use-inspections";
import type { ExpiringDocumentRow } from "./compliance-shared";
import type { InspectionIndexRow } from "./inspection-index-shared";

const expiringRow: ExpiringDocumentRow = {
  subjectType: "Driver",
  subjectId: "drv / 1",
  subjectName: '=HYPERLINK("https://evil")',
  category: "CDL",
  docClass: "Document",
  docId: "doc_1",
  versionId: "v_1",
  expirationDate: "2026-07-20",
  daysLeft: 6,
  hasFile: true,
  leadDays: 60,
  due: false,
};

const inspectionRow: InspectionIndexRow = {
  id: "insp_1",
  status: "PickupSigned",
  load: {
    id: "load_1",
    loadNumber: "L,42",
    origin: "Austin, TX",
    destination: "Denver\nCO",
  },
  driver: { id: "drv_1", name: "Alex Driver" },
  damageCount: 2,
  photoCounts: { Pickup: 3, Delivery: 1, total: 4 },
  createdAt: "2026-07-14T12:00:00.000Z",
  pickupSignedAt: "2026-07-14T12:30:00.000Z",
  deliverySignedAt: null,
};

describe("compliance UI contracts", () => {
  it("builds an encoded, URL-selected driver documents deep link", () => {
    expect(driverDocumentsHref(expiringRow.subjectId)).toBe(
      "/drivers?driver=drv%20%2F%201#driver-documents"
    );
  });

  it("encodes DOT package URLs and mirrors the server role gate", () => {
    expect(complianceExportUrl("drv / 1")).toBe(
      "/api/compliance/export?driverId=drv%20%2F%201"
    );
    expect(canExportDotPackage("owner")).toBe(true);
    expect(canExportDotPackage("admin")).toBe(true);
    expect(canExportDotPackage("accountant")).toBe(true);
    expect(canExportDotPackage("dispatcher")).toBe(false);
    expect(canExportDotPackage(undefined)).toBe(false);
  });

  it("builds stable expiring-doc query keys and URLs", () => {
    expect(complianceExpiringKey(60, true)).toEqual([
      "compliance",
      "expiring",
      60,
      true,
      "window",
    ]);
    expect(complianceExpiringUrl(60, true)).toBe(
      "/api/compliance/expiring?days=60&includeInactive=1"
    );
  });

  it("FND-2: scope='due' appears in the key and the URL, scope='window' (the default) appears in neither URL (byte-identical for every pre-existing caller)", () => {
    expect(complianceExpiringKey(60, true, "due")).toEqual([
      "compliance",
      "expiring",
      60,
      true,
      "due",
    ]);
    expect(complianceExpiringUrl(60, true, "due")).toBe(
      "/api/compliance/expiring?days=60&includeInactive=1&scope=due"
    );
    expect(complianceExpiringUrl(60, true, "window")).toBe(
      "/api/compliance/expiring?days=60&includeInactive=1"
    );
  });

  it("builds filtered inspection keys and cursor URLs with Voided opt-in", () => {
    const filters = { status: "Voided" as const, includeVoided: true, take: 25 };
    expect(inspectionIndexKey(filters)).toEqual([
      "load-inspection",
      "index",
      "Voided",
      null,
      null,
      true,
      25,
    ]);
    expect(inspectionIndexUrl(filters, "cursor / 1")).toBe(
      "/api/inspections?take=25&status=Voided&includeVoided=1&cursor=cursor+%2F+1"
    );
  });

  it("maps inspection labels, badge variants, and photo counts", () => {
    expect(inspectionStatusLabel("PickupSigned")).toBe("Pickup signed");
    expect(inspectionStatusVariant("Draft")).toBe("neutral");
    expect(inspectionStatusVariant("Completed")).toBe("success");
    expect(inspectionStatusVariant("Voided")).toBe("error");
    expect(inspectionPhotoLabel(inspectionRow)).toBe("4 (3 pickup / 1 delivery)");
  });

  it("escapes every expiring-document CSV field, including formula injection", () => {
    const csv = expiringDocumentsCsv([expiringRow]);
    expect(csv).toContain("'=");
    expect(csv).toContain("Driver,CDL,Document,2026-07-20,6,60,No,Yes");
    expect(csv.split("\n")[0]).toBe(
      "Subject,Subject type,Category,Class,Expiration date,Days left,Alert lead days,Due,File attached"
    );
  });

  it("C4/L4-F3: the Alert lead days / Due columns reflect the row's OWN wire values, not a flat constant", () => {
    const dueRow: ExpiringDocumentRow = { ...expiringRow, leadDays: 10, due: true, daysLeft: 6 };
    const csv = expiringDocumentsCsv([dueRow]);
    expect(csv).toContain("6,10,Yes,Yes");
  });

  it("RFC-4180 escapes commas and newlines in the inspections CSV", () => {
    const csv = inspectionsCsv([inspectionRow]);
    expect(csv).toContain('"L,42"');
    expect(csv).toContain('"Austin, TX"');
    expect(csv).toContain('"Denver\nCO"');
    expect(csv).toContain("Pickup signed,2,3,1,7/14/2026");
  });
});
