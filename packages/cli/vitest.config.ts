import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve @askfolio/* packages to their TypeScript sources, as tsconfig.base.json does.
  ssr: { resolve: { conditions: ["askfolio-source", ...defaultServerConditions] } },
});
