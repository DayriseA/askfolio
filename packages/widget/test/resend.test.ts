// The one automatic resend (docs/03-api-contract.md §11, docs/08-widget.md §5 items 5 and 6) as
// one pure function the widget and the headless client share.

import { describe, expect, test } from "vitest";
import { resendPlan } from "../src/resend.js";
import type { Failure } from "../src/stream.js";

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
