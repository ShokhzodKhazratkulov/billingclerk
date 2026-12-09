import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InspectionIndexPage, InspectionIndexRow } from "@/lib/inspection-index-shared";

const requestJson = vi.hoisted(() => vi.fn());

vi.mock("./request-json", () => ({ requestJson }));

import { fetchAllInspectionRows } from "./use-inspections";

function row(id: string): InspectionIndexRow {
  return {
    id,
    status: "Draft",
    load: { id: `load_${id}`, loadNumber: id, origin: "A", destination: "B" },
    driver: null,
    damageCount: 0,
    photoCounts: { Pickup: 0, Delivery: 0, total: 0 },
    createdAt: "2026-07-14T00:00:00.000Z",
    pickupSignedAt: null,
    deliverySignedAt: null,
  };
}

beforeEach(() => requestJson.mockReset());

describe("fetchAllInspectionRows", () => {
  it("walks every cursor page and forces the maximum page size", async () => {
    requestJson
      .mockResolvedValueOnce({ rows: [row("one")], nextCursor: "cursor_1" })
      .mockResolvedValueOnce({ rows: [row("two")], nextCursor: null });

    await expect(fetchAllInspectionRows({ status: "Draft", take: 25 })).resolves.toEqual([
      row("one"),
      row("two"),
    ]);
    expect(requestJson.mock.calls.map(([url]) => url)).toEqual([
      "/api/inspections?take=100&status=Draft",
      "/api/inspections?take=100&status=Draft&cursor=cursor_1",
    ]);
  });

  it("refuses an export above 5,000 rows without overshooting a page", async () => {
    let page = 0;
    requestJson.mockImplementation(async (): Promise<InspectionIndexPage> => {
      page += 1;
      const isLast = page === 51;
      const count = isLast ? 1 : 100;
      return {
        rows: Array.from({ length: count }, (_, index) => row(`${page}_${index}`)),
        nextCursor: isLast ? null : `cursor_${page}`,
      };
    });

    await expect(fetchAllInspectionRows({})).rejects.toThrow(/limited to 5,000 rows/);
    // At the cap with a cursor still pending the loop stops — page 51 never fetches.
    expect(requestJson).toHaveBeenCalledTimes(50);
  });

  it("allows exactly 5,000 rows when no further page remains", async () => {
    let page = 0;
    requestJson.mockImplementation(async (): Promise<InspectionIndexPage> => {
      page += 1;
      return {
        rows: Array.from({ length: 100 }, (_, index) => row(`${page}_${index}`)),
        nextCursor: page === 50 ? null : `cursor_${page}`,
      };
    });

    await expect(fetchAllInspectionRows({})).resolves.toHaveLength(5000);
    expect(requestJson).toHaveBeenCalledTimes(50);
  });
});
