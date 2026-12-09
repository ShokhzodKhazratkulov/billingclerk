import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The native package has no CSS pipeline. Pin an empty local PostCSS config
  // so Vite never walks up to the Next.js workspace config and tries to load
  // root-only Tailwind plugins during an isolated mobile install.
  css: {
    postcss: { plugins: [] },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@billingclerk/core': fileURLToPath(
        new URL('../../src/lib/tma/core', import.meta.url)
      ),
      '@billingclerk/shared': fileURLToPath(
        new URL('../../src/lib', import.meta.url)
      ),
    },
  },
  test: {
    environment: 'node',
    // `test/` holds suites that may NOT live under `src/`: the iOS Release
    // network-source contract inventories every file in `src/` and refuses
    // any mention of `NativeModules`/`TurboModuleRegistry`, which a native
    // package's import-graph proof must mock by name. Keeping such a test
    // outside the shipped source tree satisfies the gate honestly instead of
    // spelling the identifiers in a way that evades its AST check.
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // `@maplibre/maplibre-react-native` ships a couple of internal codegen
    // spec files as raw, uncompiled `.ts` (consumed at build time by Metro,
    // which resolves `.ts` natively). Vitest's default node-environment SSR
    // pipeline externalizes node_modules and defers to plain Node resolution,
    // which can't see a bare `.ts` import — inline just this package so
    // Vite's own resolver/transform (which strips types) handles it.
    server: {
      deps: {
        inline: [/@maplibre\/maplibre-react-native/],
      },
    },
  },
});
