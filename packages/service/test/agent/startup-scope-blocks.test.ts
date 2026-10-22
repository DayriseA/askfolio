// Scope blocks are built at startup (S80 (k), task 18 review): every scope of the loaded snapshot
// is in its cache before the first request, and a snapshot whose blocks cannot be built is
// treated as invalid (health `snapshot: null`) instead of failing a visitor's request.
import { describe, expect, it, vi } from "vitest";
import { warmScopeBlocks } from "../../src/agent/scope-block.js";
import { devEnv, fakeClock, fixtureSnapshot, startedService } from "../helpers.js";

vi.mock("../../src/agent/scope-block.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/agent/scope-block.js")>();
  return { ...actual, warmScopeBlocks: vi.fn(actual.warmScopeBlocks) };
});

describe("scope blocks at startup", () => {
  it("are built for profile, all and every project before the first request", async () => {
    const { dir } = await fixtureSnapshot({ readOnly: true, withPrivate: true });
    const { service } = await startedService(
      devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir, ASKFOLIO_JUDGE_API_KEY: "test-judge-key-0123456789" }),
      { stateDeps: { clock: fakeClock() } },
    );
    expect([...(service.snapshot?.scopeBlockCache.keys() ?? [])].sort()).toEqual([
      "all",
      "profile",
      "project:demo-private",
      "project:demo-public",
      "project:demo-summary",
    ]);
  });

  it("leave the service without a snapshot when one cannot be built", async () => {
    vi.mocked(warmScopeBlocks).mockImplementationOnce(() => {
      throw new SyntaxError("Unexpected token in JSON");
    });
    const { dir } = await fixtureSnapshot({ readOnly: true });
    const { service, log } = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }), {
      stateDeps: { clock: fakeClock() },
    });
    expect(service.snapshot).toBeNull();
    expect(log.events("snapshot_invalid")).toMatchObject([
      { reason: "scope_block", errorClass: "SyntaxError", level: "error" },
    ]);
  });
});
