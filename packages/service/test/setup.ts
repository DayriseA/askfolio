// No test performs a network request (AGENTS.md "Tests"): the global `fetch` fails, and a test
// that called it fails in `afterEach` even when the code under test caught the error (a Turnstile
// or state store client turning it into a 503). Siteverify and the Convex caller are stubbed by
// injection. HTTP tests talk to the service through `app.request()` or a local server reached
// with `node:http` and `node:net`.
import { afterEach, beforeEach, vi } from "vitest";

let unstubbedCalls = 0;

beforeEach(() => {
  unstubbedCalls = 0;
  vi.stubGlobal("fetch", () => {
    unstubbedCalls += 1;
    throw new Error("network access is not allowed in @askfolio/service tests");
  });
});

afterEach(() => {
  if (unstubbedCalls > 0) {
    throw new Error(`the global fetch was called ${unstubbedCalls} time(s) without a stub`);
  }
});
