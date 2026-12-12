// No test performs a network request (AGENTS.md "Tests"): `fetch` fails.
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network access is not allowed in @askfolio/state tests");
  });
});
