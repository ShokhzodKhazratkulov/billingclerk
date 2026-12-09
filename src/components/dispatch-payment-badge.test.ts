import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DispatchPaymentBadge } from "./dispatch-payment-badge";

const renderBadge = (
  paymentMethod: string | null | undefined,
  showBill = false
) => renderToStaticMarkup(createElement(DispatchPaymentBadge, { paymentMethod, showBill }));

describe("DispatchPaymentBadge", () => {
  it("renders COD from the authoritative payment method", () => {
    expect(renderBadge("COD")).toContain("COD");
  });

  it("renders BILL when a Dispatch surface requests the label", () => {
    expect(renderBadge("BILL")).toBe("");
    expect(renderBadge("BILL", true)).toContain("Bill");
  });

  it("does not infer Bill or COD from an absent or unknown payment method", () => {
    expect(renderBadge(undefined)).toBe("");
    expect(renderBadge(undefined, true)).toBe("");
    expect(renderBadge("OTHER", true)).toBe("");
  });
});
