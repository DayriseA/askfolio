// No test performs a network request (AGENTS.md "Tests"): `fetch` fails. HTTP tests talk to the
// service through `app.request()` or a local server reached with `node:http` and `node:net`.
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network access is not allowed in @askfolio/service tests");
  });
});
