import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveRuntimeTheme } from "../core/theme";
import { tmaTokens } from "../core/tokens";
import {
  getTmaPortalThemeSnapshot,
  publishTmaPortalTheme,
  subscribeTmaPortalTheme,
} from "./portal-theme";
import {
  applyTmaPortalTheme,
  clearTmaPortalTheme,
} from "./portal-theme-writer";

function installDocumentRoot() {
  const variables = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const documentRoot = {
    dataset,
    style: {
      removeProperty(name: string) {
        variables.delete(name);
        return "";
      },
      setProperty(name: string, value: string) {
        variables.set(name, value);
      },
    },
  };
  vi.stubGlobal("document", { documentElement: documentRoot });
  return { dataset, variables };
}

afterEach(() => {
  publishTmaPortalTheme(null);
  vi.unstubAllGlobals();
});

describe("TMA portal theme", () => {
  it("maps every Sonner rich-color role to the authored dark theme", () => {
    const { dataset, variables } = installDocumentRoot();
    const theme = resolveRuntimeTheme({}, tmaTokens.color.dark);

    applyTmaPortalTheme("dark", theme);

    expect(dataset.tmaPortalTheme).toBe("dark");
    expect(Object.fromEntries(variables)).toMatchObject({
      "--tma-portal-bg": "rgb(3 9 16)",
      "--tma-portal-text": "rgb(244 248 252)",
      "--tma-portal-info-bg": "rgb(15 31 49)",
      "--tma-portal-info-text": "rgb(244 248 252)",
      "--tma-portal-success-bg": "rgb(12 58 41)",
      "--tma-portal-success-text": "rgb(155 238 194)",
      "--tma-portal-warning-bg": "rgb(73 51 10)",
      "--tma-portal-warning-text": "rgb(255 225 157)",
      "--tma-portal-error-bg": "rgb(81 25 34)",
      "--tma-portal-error-text": "rgb(255 185 192)",
    });
  });

  it("removes every installed variable and dataset flag on teardown", () => {
    const { dataset, variables } = installDocumentRoot();
    const theme = resolveRuntimeTheme({}, tmaTokens.color.light);
    applyTmaPortalTheme("light", theme);
    expect(variables.size).toBeGreaterThan(0);

    clearTmaPortalTheme();

    expect(variables.size).toBe(0);
    expect(dataset.tmaPortalTheme).toBeUndefined();
  });

  it("publishes scheme changes through one observer-free external store", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTmaPortalTheme(listener);
    const { variables } = installDocumentRoot();
    const theme = resolveRuntimeTheme({}, tmaTokens.color.dark);

    applyTmaPortalTheme("dark", theme);
    expect(getTmaPortalThemeSnapshot()).toBe("dark");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(variables.size).toBeGreaterThan(0);

    // Re-applying the same semantic scheme updates CSS but not React consumers.
    applyTmaPortalTheme("dark", theme);
    expect(listener).toHaveBeenCalledTimes(1);

    clearTmaPortalTheme();
    expect(getTmaPortalThemeSnapshot()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    applyTmaPortalTheme("light", resolveRuntimeTheme({}, tmaTokens.color.light));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
