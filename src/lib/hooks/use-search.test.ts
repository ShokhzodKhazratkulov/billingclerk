import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResults } from "./use-search";
const state = vi.hoisted(() => ({ settled: "old", fetching: false, error: false, enabled: false,
  data: { loads: [{ id: "old-id", loadNumber: "OLD", customerName: "Broker", origin: null, destination: null, status: "New" }], customers: [], drivers: [] } as SearchResults,
}));
vi.mock("react", () => ({ useState: () => [state.settled, vi.fn()], useEffect: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { enabled: boolean }) => {
  state.enabled = options.enabled;
  return { data: state.data, isFetching: state.fetching, isError: state.error };
} }));
vi.mock("./request-json", () => ({ requestJson: vi.fn() }));
import { useSearch } from "./use-search";
beforeEach(() => Object.assign(state, { settled: "old", fetching: false, error: false }));
describe("search query visibility", () => {
  it("hides old selectable rows throughout the debounce window", () => {
    const result = useSearch("new", true);
    expect(result.pending).toBe(true);
    expect(result.results.loads).toEqual([]);
  });
  it("hides rows on clear even before debounce settles", () => {
    expect(useSearch("", true).results.loads).toEqual([]);
  });
  it("hides rows and disables fetching while closed", () => {
    expect(useSearch("old", false).results.loads).toEqual([]);
    expect(state.enabled).toBe(false);
  });
  it("retains current server-ranked rows", () => {
    expect(useSearch(" old ", true).results).toBe(state.data);
  });
  it("hides failed results and reports failure separately", () => {
    state.error = true;
    const result = useSearch("old", true);
    expect(result.results.loads).toEqual([]);
    expect(result.error).toBe(true);
    expect(result.pending).toBe(false);
  });
  it("does not show the previous term's failure while typing", () => {
    state.error = true;
    expect(useSearch("new", true).error).toBe(false);
  });
  it("reports in-flight requests as pending", () => {
    state.fetching = true;
    expect(useSearch("old", true).pending).toBe(true);
  });
});
