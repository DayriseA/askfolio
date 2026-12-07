// @vitest-environment node
// The client modules (task 44): the transport the widget and the headless
// client share. Each imports only other client modules and the root entry of @askfolio/shared,
// says so in its header, and imports under Node with no DOM and no request. `client` (the entry
// of askfolio-client.js) and `storage` are client modules the widget does not use: no widget
// module imports them, nor the entry of askfolio-markdown.js.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const CLIENT_MODULES = [
  "stream",
  "health",
  "session",
  "turnstile",
  "upload",
  "resend",
  "service-url",
  "disclosure",
  "storage",
  "usage",
  "client",
] as const;

/** The headless client's own modules, which the widget never imports. */
const CLIENT_ONLY = ["client", "storage", "markdown-entry"] as const;

const src = join(dirname(fileURLToPath(import.meta.url)), "../src");

describe("client modules", () => {
  test("import only other client modules and @askfolio/shared, and say so in their header", () => {
    for (const name of CLIENT_MODULES) {
      const text = readFileSync(join(src, `${name}.ts`), "utf8");
      expect(text, name).toContain("A client module (task 44, the headless client)");
      for (const match of text.matchAll(/\b(?:from|import)\s+"([^"]+)"/g)) {
        const specifier = match[1] ?? "";
        const local = /^\.\/([a-z-]+)\.js$/.exec(specifier)?.[1];
        expect(
          specifier === "@askfolio/shared" ||
            (local !== undefined && (CLIENT_MODULES as readonly string[]).includes(local)),
          `${name}: ${specifier}`,
        ).toBe(true);
      }
    }
  });

  test("the widget imports none of the headless client's own modules", () => {
    for (const file of readdirSync(src)) {
      const name = file.replace(/\.ts$/, "");
      if ((CLIENT_ONLY as readonly string[]).includes(name)) continue;
      const text = readFileSync(join(src, file), "utf8");
      for (const match of text.matchAll(/\b(?:from|import)\s+"\.\/([a-z-]+)\.js"/g)) {
        expect(CLIENT_ONLY as readonly string[], `${file}: ./${match[1]}.js`).not.toContain(
          match[1],
        );
      }
    }
  });

  test("import under Node without a DOM and make no request", async () => {
    expect(typeof document).toBe("undefined");
    expect(typeof window).toBe("undefined");
    // test/setup.ts fails the test if the global fetch is called.
    for (const name of CLIENT_MODULES) {
      await expect(import(`../src/${name}.ts`), name).resolves.toBeDefined();
    }
  });
});
