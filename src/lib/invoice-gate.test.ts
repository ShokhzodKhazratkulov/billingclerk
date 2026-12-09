import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  INVOICE_DOC_CODES,
  invoiceDocumentFacts,
  invoiceRequiredDocsWrite,
  missingInvoiceDocs,
  missingInvoiceDocsMessage,
  parseDefaultRequiredInvoiceDocs,
  presentInvoiceDocs,
} from "./invoice-gate";

describe("invoice document gate", () => {
  it("stays a zero-import client/server boundary (C-8)", () => {
    expect(readFileSync("src/lib/invoice-gate.ts", "utf8")).not.toMatch(/^import\s/m);
  });

  it("empty required docs means no gate (C-1)", () => {
    expect(missingInvoiceDocs([], [])).toEqual([]);
    expect(missingInvoiceDocs(undefined, undefined)).toEqual([]);
  });

  it("returns missing codes in stable vocabulary order and names them", () => {
    const missing = missingInvoiceDocs(["pod", "signed-bol"], ["pod"]);
    expect(missing).toEqual(["signed-bol"]);
    expect(missingInvoiceDocsMessage(missing)).toBe("Missing signed BOL");
  });

  it("projects distinct real evidence facts without treating completion alone as a signed BOL", () => {
    expect(presentInvoiceDocs({
      hasRateConfirmation: true,
      inspectionCompleted: true,
      hasConsigneeDeliverySignature: false,
      hasFullySignedBol: false,
    })).toEqual(["rate-con", "inspection-complete"]);
  });

  it("requires all pickup + delivery signatures for signed-bol while POD uses the consignee signature", () => {
    const partial = invoiceDocumentFacts({
      inspections: [{
        status: "Completed",
        pickupSignedAt: null,
        deliverySignedAt: new Date(),
        consignorSignatureKey: null,
        pickupDriverSignatureKey: null,
        consigneeSignatureKey: "org/file",
      }],
    });
    expect(presentInvoiceDocs(partial)).toEqual(["pod", "inspection-complete"]);

    const complete = invoiceDocumentFacts({
      inspections: [{
        status: "Completed",
        pickupSignedAt: new Date(),
        deliverySignedAt: new Date(),
        consignorSignatureKey: "org/consignor",
        pickupDriverSignatureKey: "org/driver",
        consigneeSignatureKey: "org/consignee",
      }],
    });
    expect(presentInvoiceDocs(complete)).toEqual(["signed-bol", "pod", "inspection-complete"]);
  });

  it("invalid OrgConfig JSON or an unknown code cannot poison customer creation", () => {
    expect(parseDefaultRequiredInvoiceDocs("not json")).toEqual([]);
    expect(parseDefaultRequiredInvoiceDocs('["signed-bol","future-code"]')).toEqual([]);
    expect(parseDefaultRequiredInvoiceDocs('["signed-bol","signed-bol"]')).toEqual(["signed-bol"]);
  });

  it("inherits the org default only for an untouched new-contact list", () => {
    expect(invoiceRequiredDocsWrite([], { isNew: true, touched: false })).toEqual({});
    expect(invoiceRequiredDocsWrite([], { isNew: true, touched: true })).toEqual({
      requiredInvoiceDocs: [],
    });
    expect(invoiceRequiredDocsWrite(["rate-con"], { isNew: false, touched: false })).toEqual({
      requiredInvoiceDocs: ["rate-con"],
    });
  });

  it("the Contact Book delegates its POST shaping to the inheritance helper (C-17)", () => {
    const source = readFileSync("src/components/contact-book.tsx", "utf8");
    expect(source).toContain("...invoiceRequiredDocsWrite(draft.requiredInvoiceDocs");
    expect(source).toContain("touched: requiredDocsTouched");
  });

  it("every required-doc code has a reachable real satisfaction path (C-26)", () => {
    // Independent enumeration: these are concrete route/action source files,
    // not a map generated from INVOICE_DOC_CODES. The marker assertions make a
    // deleted/renamed upload or signature action fail this guard.
    const paths: Record<string, readonly { file: string; marker: string }[]> = {
      "rate-con": [
        { file: "src/app/api/upload/route.ts", marker: "createDocumentRow" },
        { file: "src/app/api/loads/[id]/documents/route.ts", marker: 'kind === "ratecon"' },
      ],
      "signed-bol": [
        { file: "src/app/api/inspect/sign/route.ts", marker: "signDelivery" },
        { file: "src/lib/inspection.ts", marker: "pickupDriverSignatureKey" },
      ],
      pod: [
        { file: "src/app/api/inspect/sign/route.ts", marker: "consigneeSignature" },
        { file: "src/lib/inspection.ts", marker: "consigneeSignatureKey" },
      ],
      "inspection-complete": [
        { file: "src/app/api/inspect/sign/route.ts", marker: "signDelivery" },
        { file: "src/lib/inspection.ts", marker: 'status: "Completed"' },
      ],
    };

    expect(Object.keys(paths).sort()).toEqual([...INVOICE_DOC_CODES].sort());
    for (const checks of Object.values(paths)) {
      for (const check of checks) {
        expect(readFileSync(check.file, "utf8"), `${check.file} must expose ${check.marker}`).toContain(check.marker);
      }
    }
  });
});
