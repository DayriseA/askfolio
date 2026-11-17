// The one automatic resend (docs/03-api-contract.md §11, docs/08-widget.md §5 items 5 and 6) as
// one pure function the widget and the headless client share (task 44); the base URL reader and
// the official AI disclosure, moved out of the widget's attributes and copy table unchanged.
import { describe, expect, test } from "vitest";
import { AI_DISCLOSURE } from "../src/disclosure.js";
import { COPY } from "../src/i18n.js";
import { resendPlan } from "../src/resend.js";
import { readServiceUrl } from "../src/service-url.js";
import type { Failure } from "../src/stream.js";
import { readDoc } from "./transcripts.js";

function http(status: number, code: string): Failure {
  return { kind: "http", status, code, retryAfter: null } as Failure;
}

const FIRST = { hasConversation: true, alreadyResent: false };

describe("resendPlan", () => {
  test("401: a new session, with or without a conversation", () => {
    expect(resendPlan(http(401, "unauthorized"), FIRST)).toBe("new_session");
    expect(resendPlan(http(401, "unauthorized"), { ...FIRST, hasConversation: false })).toBe(
      "new_session",
    );
  });

  test("404 not_found: drop the conversation, only when the request carried one", () => {
    expect(resendPlan(http(404, "not_found"), FIRST)).toBe("drop_conversation");
    expect(resendPlan(http(404, "not_found"), { ...FIRST, hasConversation: false })).toBeNull();
  });

  test("a resend is never resent", () => {
    const again = { ...FIRST, alreadyResent: true };
    expect(resendPlan(http(401, "unauthorized"), again)).toBeNull();
    expect(resendPlan(http(404, "not_found"), again)).toBeNull();
  });

  test("every other failure is not resent", () => {
    expect(resendPlan({ kind: "network" }, FIRST)).toBeNull();
    for (const [status, code] of [
      [409, "conversation_limit"],
      [429, "rate_limited"],
      [503, "budget_exhausted"],
      [503, "service_unavailable"],
      [500, "internal_error"],
      [403, "turnstile_failed"],
      [400, "invalid_request"],
    ] as const) {
      expect(resendPlan(http(status, code), FIRST), code).toBeNull();
    }
  });
});

describe("readServiceUrl", () => {
  test("an http(s) URL without credentials, query or fragment, without trailing slashes", () => {
    expect(readServiceUrl(" https://askfolio.test/ ")).toBe("https://askfolio.test");
    expect(readServiceUrl("http://localhost:8787/base//")).toBe("http://localhost:8787/base");
    for (const value of [
      null,
      "",
      "askfolio.test",
      "ftp://askfolio.test",
      "https://user:pass@askfolio.test",
      "https://askfolio.test/?q=1",
      "https://askfolio.test/#top",
    ]) {
      expect(readServiceUrl(value), String(value)).toBeNull();
    }
  });
});

describe("AI_DISCLOSURE", () => {
  test("is panel.disclosure in both languages, as docs/08 §8 and docs/06 §10 give it", () => {
    expect(AI_DISCLOSURE.en).toBe(COPY.en["panel.disclosure"]);
    expect(AI_DISCLOSURE.fr).toBe(COPY.fr["panel.disclosure"]);
    expect(readDoc("08-widget.md")).toContain(
      `| \`panel.disclosure\` | ${AI_DISCLOSURE.en} | ${AI_DISCLOSURE.fr} |`,
    );
    const item = readDoc("06-security-and-abuse.md");
    expect(item).toContain(`en: "${AI_DISCLOSURE.en}"`);
    expect(item).toContain(`fr: "${AI_DISCLOSURE.fr}"`);
    expect(Object.isFrozen(AI_DISCLOSURE)).toBe(true);
  });
});
