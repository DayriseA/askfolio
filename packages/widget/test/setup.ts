// No test performs a network request (AGENTS.md "Tests"): the global `fetch` fails unless a test
// stubs it, and a test that called it unstubbed fails in `afterEach` even when the widget caught
// the error (it would show `unavailable`). Turnstile is a fake global installed by the tests.
import { afterEach, beforeEach, vi } from "vitest";

let unstubbedCalls = 0;

beforeEach(() => {
  unstubbedCalls = 0;
  vi.stubGlobal("fetch", () => {
    unstubbedCalls += 1;
    throw new Error("network access is not allowed in @askfolio/widget tests");
  });
});

afterEach(() => {
  // The build test runs in the Node environment, without a document.
  if (typeof document !== "undefined") {
    document.body.replaceChildren();
    document.head.replaceChildren();
  }
  Reflect.deleteProperty(globalThis, "turnstile");
  if (unstubbedCalls > 0) {
    throw new Error(`the global fetch was called ${unstubbedCalls} time(s) without a stub`);
  }
});
