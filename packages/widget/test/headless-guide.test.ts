// The specifics docs/14-headless-client.md gives its reader, against the client's code:
// the official texts, the storage key, the CSP entries for Turnstile, the stream's stall and the
// restore margin, and the built files it names. The guide's example and its API reference are
// checked byte for byte by client-example.test.ts and client-build.test.ts.
import {
  CLIENT_SESSION_RESTORE_MARGIN_MS,
  CLIENT_STREAM_STALL_MS,
  TURNSTILE_DUMMY_TOKEN,
} from "@askfolio/shared";
import { between, readDoc } from "@askfolio/shared/testing";
import { describe, expect, test } from "vitest";
import { AI_DISCLOSURE, OFFER_NOTICE } from "../src/client.js";
import { storageKey } from "../src/storage.js";
import { TURNSTILE_SCRIPT_URL } from "../src/turnstile.js";

const DOC = readDoc("14-headless-client.md");

describe("docs/14-headless-client.md against the client", () => {
  test("it quotes the official AI disclosure in both languages", () => {
    const own = between(DOC, "### 4.1", "### 4.2");
    expect(own).toContain(`"${AI_DISCLOSURE.en}"`);
    expect(own).toContain(`"${AI_DISCLOSURE.fr}"`);
  });

  test("it gives the job-offer notice", () => {
    expect(between(DOC, "### 4.1", "### 4.2")).toContain(`"${OFFER_NOTICE.en}"`);
  });

  test("it names the client's storage key, for the privacy page", () => {
    expect(between(DOC, "### 4.5", "## 5.")).toContain(`\`${storageKey("<service-url>")}\``);
    expect(between(DOC, "## 7.", "### When")).toContain(
      `\`${storageKey("http://localhost:8787")}\``,
    );
  });

  test("its CSP entries name the host of the Turnstile script", () => {
    const origin = new URL(TURNSTILE_SCRIPT_URL).origin;
    const csp = between(DOC, "## 6. Content Security Policy", "## 7.");
    expect(csp).toContain(`script-src 'self' ${origin};`);
    expect(csp).toContain(`frame-src ${origin};`);
  });

  test("its timings are the client's", () => {
    expect(CLIENT_SESSION_RESTORE_MARGIN_MS).toBe(60_000);
    const behaviour = between(DOC, "## 5.", "## 6.");
    expect(behaviour).toContain("ends within a minute is not restored");
    expect(behaviour).toContain(`silent for ${CLIENT_STREAM_STALL_MS / 1000} seconds`);
    expect(DOC).toContain(TURNSTILE_DUMMY_TOKEN);
  });

  test("it names the files the build writes, and the reference example", () => {
    for (const name of [
      "askfolio-client.js",
      "askfolio-markdown.js",
      "askfolio-client.d.ts",
      "askfolio-markdown.d.ts",
    ]) {
      expect(DOC, name).toContain(`\`${name}\``);
    }
    expect(DOC).toContain("<checkout>/packages/widget/dist/");
    expect(DOC).toContain("examples/portfolio-demo/headless/");
  });
});
