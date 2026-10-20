import { defaultClientConditions } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve @askfolio/* packages to their TypeScript sources, as tsconfig.base.json does.
  resolve: { conditions: ["askfolio-source", ...defaultClientConditions] },
  build: {
    // One ES module, `dist/askfolio-chat.js` (docs/08-widget.md section 1).
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
      fileName: () => "askfolio-chat.js",
    },
    target: "es2023",
    sourcemap: true,
    emptyOutDir: true,
  },
  test: {
    environment: "happy-dom",
  },
});
