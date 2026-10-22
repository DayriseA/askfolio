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
    rolldownOptions: {
      // The modules of @askfolio/shared have no side effects: the root entry re-exports every
      // module, and only the zod-free ones the widget imports are bundled (size budget,
      // docs/08-widget.md section 12, S84 (a)).
      treeshake: { moduleSideEffects: (id: string) => !id.includes("/packages/shared/src/") },
      output: { minify: true },
    },
  },
  test: {
    environment: "happy-dom",
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    unstubGlobals: true,
    environmentOptions: {
      // No test loads a script, a stylesheet or a frame: Turnstile is a fake global.
      happyDOM: {
        settings: {
          disableJavaScriptFileLoading: true,
          disableCSSFileLoading: true,
          disableIframePageLoading: true,
        },
      },
    },
  },
});
