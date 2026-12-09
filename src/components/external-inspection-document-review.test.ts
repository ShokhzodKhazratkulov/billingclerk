import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { ExternalInspectionTask } from "@/lib/external-inspection/contract";
import { ExternalInspectionDocumentReview } from "./external-inspection-document-review";

// Exercise actual component handlers across a query refresh while retaining hook
// state. No effect flush is needed: stale approval must be invalid during render.
const harness = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, mutate: vi.fn() }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useId: () => "review", useState: (initial: unknown) => {
  const slot = harness.cursor++;
  if (!(slot in harness.values)) harness.values[slot] = initial;
  return [harness.values[slot], (next: unknown) => {
    harness.values[slot] = typeof next === "function" ? next(harness.values[slot]) : next;
  }];
} }));
vi.mock("@/components/kit/button", () => ({ Button: "button" }));
vi.mock("@/components/kit/checkbox", () => ({ Checkbox: "checkbox" }));
vi.mock("@/components/kit/card", () => ({ Card: "section" }));
vi.mock("@/components/kit/textarea", () => ({ Textarea: "textarea" }));
vi.mock("@/components/kit/select", () => ({ Select: "select", SelectContent: "options", SelectItem: "option", SelectTrigger: "trigger", SelectValue: "value" }));
vi.mock("@/components/load-documents", () => ({ LoadDocumentsSection: "documents" }));
vi.mock("@/lib/hooks/use-load-documents", () => ({
  useLoadDocuments: () => ({ data: [{ id: "doc1", filename: "bol.pdf", kind: "evidence", createdAt: "2026-09-11T12:00:00Z" }] }),
  loadDocumentDownloadHref: () => "/document",
}));
vi.mock("@/lib/hooks/use-external-inspections", () => ({ useReviewExternalDocument: () => ({ mutate: harness.mutate, isPending: false }) }));

const task: ExternalInspectionTask = {
  loadId: "load1", loadNumber: "L1", customerName: "Broker", driverName: "Driver", deliveredAt: null,
  policy: { mode: "external", version: 1, providerId: "carpool", requiredPhases: ["Pickup", "Delivery"],
    source: "load", externalReference: "order1", resolvedAt: "2026-09-11T12:00:00Z" },
  vehicleIds: ["vehicle1"], vehicleIdentities: [{ id: "vehicle1", vin: "VIN-A" }],
  documentVehicleIds: ["vehicle1"], documentVehicleIdentities: [{ id: "vehicle1", vin: "VIN-A" }],
  vehicleCount: 1, latest: null, documentStatus: "awaiting",
};
type Element = ReactElement<Record<string, unknown>>;
function walk(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(walk);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...walk(node.props.children as ReactNode)];
}
function render(current = task) {
  harness.cursor = 0;
  return walk(ExternalInspectionDocumentReview({ task: current, canReview: true }));
}
function find(nodes: Element[], type: string, label?: string) {
  const node = nodes.find((element) => element.type === type && (label === undefined || element.props.children === label));
  if (!node) throw new Error(`Missing ${type} ${label ?? ""}`);
  return node;
}
function invoke(node: Element, handler: string, argument?: unknown) {
  const callback = node.props[handler];
  if (typeof callback !== "function") throw new Error(`Missing ${handler}`);
  callback(argument);
}
function confirmation(nodes: Element[]) { return nodes.find((node) => node.type === "checkbox" && Array.isArray(node.props.children))!; }
function prepareConfirmation() {
  invoke(find(render(), "select"), "onValueChange", "doc1");
  invoke(find(render(), "checkbox", "Delivery"), "onCheckedChange", true);
  invoke(find(render(), "checkbox", "proof of delivery"), "onCheckedChange", true);
  invoke(find(render(), "textarea"), "onChange", { target: { value: "Reviewed VIN-A and consignee signature." } });
  invoke(confirmation(render()), "onCheckedChange", true);
  expect(confirmation(render()).props.checked).toBe(true);
}
beforeEach(() => { harness.values = []; harness.cursor = 0; harness.mutate.mockReset(); });

describe("external document review confirmation", () => {
  it("cannot reuse checked VIN-A approval when a refreshed task shows VIN-B", () => {
    prepareConfirmation();
    const refreshed = { ...task, documentVehicleIdentities: [{ id: "vehicle1", vin: "VIN-B" }] };
    const nodes = render(refreshed);
    expect(confirmation(nodes).props.checked).toBe(false);
    const submit = find(nodes, "button");
    expect(submit.props.disabled).toBe(true);
    invoke(submit, "onClick");
    expect(harness.mutate).not.toHaveBeenCalled();
  });
  it("submits the frozen confirmed vehicle snapshot even through an older event closure", () => {
    prepareConfirmation();
    const oldSubmit = find(render(), "button");
    render({ ...task, documentVehicleIdentities: [{ id: "vehicle1", vin: "VIN-B" }] });
    invoke(oldSubmit, "onClick");
    expect(harness.mutate).toHaveBeenCalledWith(expect.objectContaining({ vehicleIdentities: [{ id: "vehicle1", vin: "VIN-A" }] }));
  });
  it("requires confirmation again for a changed provider or policy snapshot", () => {
    prepareConfirmation();
    expect(confirmation(render({ ...task, policy: { ...task.policy, providerId: "ship-cars" } })).props.checked).toBe(false);
    expect(confirmation(render({ ...task, policy: { ...task.policy, externalReference: "new-order" } })).props.checked).toBe(false);
  });
  it("requires confirmation again when the selected phases or document claims change", () => {
    prepareConfirmation();
    invoke(find(render(), "checkbox", "Pickup"), "onCheckedChange", true);
    expect(confirmation(render()).props.checked).toBe(false);
    invoke(confirmation(render()), "onCheckedChange", true);
    invoke(find(render(), "checkbox", "signed BOL"), "onCheckedChange", true);
    expect(confirmation(render()).props.checked).toBe(false);
  });
});
