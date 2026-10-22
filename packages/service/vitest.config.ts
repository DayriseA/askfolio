import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve @askfolio/* packages to their TypeScript sources, as tsconfig.base.json does.
  ssr: { resolve: { conditions: ["askfolio-source", ...defaultServerConditions] } },
  test: {
    // `fetch` throws in every test: no test may reach the network.
    setupFiles: ["./test/setup.ts"],
    unstubGlobals: true,
    // The convex-test deployment of `@askfolio/state/testing` stubs its environment variable.
    unstubEnvs: true,
  },
});
