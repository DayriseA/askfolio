// No test performs a network request (task 05 criterion 8, AGENTS.md "Tests"): `fetch` fails.
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network access is not allowed in @askfolio/state tests");
  });
});
