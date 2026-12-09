import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      // Mirror tsconfig "@/*" -> "./src/*" so tests import the same way the app does.
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // `import "server-only"` is a Next build-time marker with no standalone npm
      // package; Next resolves it to an empty shim. Mirror that here so a test can
      // import a server-only module (e.g. src/lib/pdf/*) without a resolve error.
      "server-only": fileURLToPath(
        new URL("./node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)
      ),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    // Includes the real-PostgreSQL gates when their test database URLs are set.
    exclude: ["node_modules/**"],
  },
});
