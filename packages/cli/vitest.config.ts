import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve @askfolio/* packages to their TypeScript sources, as tsconfig.base.json does.
  ssr: { resolve: { conditions: ["askfolio-source", ...defaultServerConditions] } },
  test: {
    // `fetch` throws in every test: no test may reach the network.
    setupFiles: ["./test/setup.ts"],
    // Embeds docs/12, docs/13 and docs/14 in the package as `pnpm build` does, so `askfolio guide`
    // runs from `src/`.
    globalSetup: ["./test/global-setup.ts"],
    unstubGlobals: true,
    // The convex-test deployment of the log export tests stubs its environment variable.
    unstubEnvs: true,
    // The tests spawn git; slower on Windows.
    testTimeout: 30_000,
  },
});
