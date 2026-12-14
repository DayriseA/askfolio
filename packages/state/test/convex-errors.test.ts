// The classification of a failed Convex call (docs/05 §8.5): the errors the Convex client and the
// HTTP caller receive, as `classifyStateError` sorts them into an outage (`StateUnavailableError`,
// which switches to degraded mode) and a function failure (`StateFunctionError`, which never does).
import { describe, expect, it } from "vitest";
import { classifyStateError, TransportFailure } from "../src/convex-errors.js";
import { StateFunctionError, StateUnavailableError } from "../src/errors.js";

/** A `ConvexError` as the client receives it (name and `data`), without depending on `convex`. */
function convexError(data: unknown): Error {
  return Object.assign(new Error("ConvexError"), { name: "ConvexError", data });
}

describe("classifyStateError", () => {
  const http = { requested: true, functionFailed: true };

  it.each([
    ["a connection error", new TransportFailure("transport", "TypeError"), undefined, "transport"],
    ["an HTTP 5xx", new TransportFailure("transport", "HttpStatus"), undefined, "transport"],
    ["a timeout", new TransportFailure("timeout", "TimeoutError"), undefined, "timeout"],
    ["an HTTP 4xx refusal", new TransportFailure("refused", "HttpStatus"), undefined, "refused"],
    [
      "an unreadable answer",
      new SyntaxError("bad JSON"),
      { requested: true, functionFailed: false },
      "refused",
    ],
    [
      "a function the deployment lacks",
      new Error("Could not find public function for 'x'"),
      http,
      "refused",
    ],
    [
      "the guard's state_unauthorized",
      convexError({ code: "state_unauthorized" }),
      http,
      "unauthorized",
    ],
  ])("is an outage on %s", (_, error, outcome, reason) => {
    const classified = classifyStateError("admitTurn", error, outcome);
    expect(classified).toBeInstanceOf(StateUnavailableError);
    expect((classified as StateUnavailableError).reason).toBe(reason);
  });

  it.each([
    ["a validator error", new Error("ArgumentValidationError: Object is missing field"), http],
    ["a convex-test validator error", new Error("Validator error: Missing required field"), http],
    ["invalid_argument from a handler", convexError({ code: "invalid_argument" }), http],
    ["not_found from a handler", convexError({ code: "not_found" }), http],
    ["conflict from a handler", convexError({ code: "conflict" }), http],
    ["a ConvexError without a code", convexError("plain"), http],
    ["a handler exception", new Error("Uncaught TypeError: x is undefined"), http],
    [
      "an argument that cannot be encoded",
      new TypeError("cannot encode"),
      { requested: false, functionFailed: false },
    ],
  ])("is a function failure on %s", (_, error, outcome) => {
    const classified = classifyStateError("admitTurn", error, outcome);
    expect(classified).toBeInstanceOf(StateFunctionError);
  });
});
