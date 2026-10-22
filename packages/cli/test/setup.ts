// No test performs a network request (AGENTS.md "Tests"): `fetch` fails. Remote git sources are
// served from local repositories through `file://` URLs.
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network access is not allowed in @askfolio/cli tests");
  });
});
