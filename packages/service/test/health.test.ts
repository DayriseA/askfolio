// GET /v1/health (docs/03-api-contract.md §9; acceptance criteria 2 and 3).
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { HealthResponseSchema } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { readServiceVersion } from "../src/health.js";
import { devEnv, fixtureSnapshot, send, startedService, tempDir, testApp } from "./helpers.js";

describe("GET /v1/health", () => {
  it.each([
    ["absent", async () => join(await tempDir(), "missing")],
    [
      "empty",
      async () => {
        const dir = join(await tempDir(), "snapshot");
        await mkdir(dir);
        return dir;
      },
    ],
  ])("reports snapshot null with an %s snapshot directory", async (_, makeDir) => {
    const dir = await makeDir();
    const { service } = await startedService(
      devEnv({
        ASKFOLIO_SNAPSHOT_DIR: dir,
        ASKFOLIO_TURNSTILE_SITE_KEY: "2x00000000000000000000AB",
      }),
    );
    const response = await send(service.port);
    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe("*");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    const body: unknown = JSON.parse(response.body);
    expect(HealthResponseSchema.parse(body)).toEqual({
      version: readServiceVersion(),
      snapshot: null,
      budget: "ok",
      budgetLevel: "ok",
      state: "ok",
      turnstileSiteKey: "2x00000000000000000000AB",
    });
  });

  it("reports the loaded snapshot version and formatVersion", async () => {
    const { dir, version } = await fixtureSnapshot({ builtAt: "2026-10-21T08:09:10Z" });
    expect(version).toBe("20261021T080910Z");
    const { service } = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }));
    const body = HealthResponseSchema.parse(JSON.parse((await send(service.port)).body));
    expect(body.snapshot).toEqual({ version, formatVersion: 1 });
  });

  it("reports the service package version", () => {
    expect(readServiceVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("is served from memory: removing the snapshot directory changes nothing", async () => {
    const { dir, version } = await fixtureSnapshot();
    const { service } = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }));
    await rm(dir, { recursive: true, force: true });
    const body = HealthResponseSchema.parse(JSON.parse((await send(service.port)).body));
    expect(body.snapshot?.version).toBe(version);
  });

  it("reports the budget and state providers", async () => {
    let budget: "ok" | "exhausted" = "ok";
    let state: "ok" | "degraded" = "ok";
    const { app } = testApp({
      budget: { current: () => budget },
      state: { current: () => state },
    });
    const read = async () =>
      HealthResponseSchema.parse(await (await app.request("/v1/health")).json());
    expect(await read()).toMatchObject({ budget: "ok", state: "ok" });
    budget = "exhausted";
    state = "degraded";
    expect(await read()).toMatchObject({ budget: "exhausted", state: "degraded" });
  });

  it("needs no Origin and refuses no origin", async () => {
    const { app } = testApp();
    for (const headers of [{}, { Origin: "https://evil.example" }]) {
      expect((await app.request("/v1/health", { headers })).status).toBe(200);
    }
  });
});
