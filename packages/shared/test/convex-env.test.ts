import { describe, expect, test } from "vitest";
import { parseConvexEnv, parseServiceConfig } from "../src/index.js";

const secret = "c".repeat(32);

describe("parseConvexEnv (docs/10 §4)", () => {
  test("fails without ASKFOLIO_STATE_SECRET, naming it", () => {
    const result = parseConvexEnv({});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => error.variable)).toEqual(["ASKFOLIO_STATE_SECRET"]);
    }
    expect(parseConvexEnv({ ASKFOLIO_STATE_SECRET: "" }).ok).toBe(false);
  });

  test("a 32-character secret gives the default retention of 30 days", () => {
    const result = parseConvexEnv({ ASKFOLIO_STATE_SECRET: secret });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.logRetentionDays).toBe(30);
      expect(result.env.stateSecret.reveal()).toBe(secret);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    const custom = parseConvexEnv({
      ASKFOLIO_STATE_SECRET: secret,
      ASKFOLIO_LOG_RETENTION_DAYS: "7",
    });
    expect(custom.ok && custom.env.logRetentionDays).toBe(7);
  });

  test.each(["0", "366", "1.5", "x"])("ASKFOLIO_LOG_RETENTION_DAYS=%s fails", (value) => {
    const result = parseConvexEnv({
      ASKFOLIO_STATE_SECRET: secret,
      ASKFOLIO_LOG_RETENTION_DAYS: value,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => error.variable)).toEqual(["ASKFOLIO_LOG_RETENTION_DAYS"]);
    }
  });

  test("the error never contains the secret value", () => {
    const short = "short-convex-secret-value";
    const result = parseConvexEnv({ ASKFOLIO_STATE_SECRET: short });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(short);
  });

  test("the state secret rule is the service's", () => {
    for (const length of [31, 32]) {
      const value = "s".repeat(length);
      const convex = parseConvexEnv({ ASKFOLIO_STATE_SECRET: value }).ok;
      const service = parseServiceConfig({
        ASKFOLIO_ENV: "development",
        ASKFOLIO_LLM_API_KEY: "x",
        ASKFOLIO_STATE_URL: "https://example-123.convex.cloud",
        ASKFOLIO_STATE_SECRET: value,
      }).ok;
      expect(convex, `length ${length}`).toBe(service);
    }
  });
});
