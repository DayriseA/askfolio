import { defaultClientConditions, defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve @askfolio/* packages to their TypeScript sources, as tsconfig.base.json does: in the
  // browser build and the happy-dom tests, and in the tests that run in the Node environment
  // (which otherwise resolve them to a `dist/` that may be stale).
  resolve: { conditions: ["askfolio-source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["askfolio-source", ...defaultServerConditions] } },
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
