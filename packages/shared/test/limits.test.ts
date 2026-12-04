// The ceilings of one question (D29, task 43): their defaults are safety nets set above what the
// most demanding legitimate question measured needed, and the deadlines that must stay above or
// below the turn timeout stay coherent with it.
import { describe, expect, test } from "vitest";
import {
  EVAL_TURN_TIMEOUT_MS,
  LIMIT_DEFAULTS,
  LIMIT_SPECS,
  READ_FILE_DEFAULT_LIMIT,
  READ_FILE_LINE_MAX_CHARS,
  READ_FILE_MAX_CONTENT_BYTES,
  SEARCH_MAX_COUNT_PER_FILE,
  SSE_STREAM_GRACE_MS,
  TURN_RESERVATION_USD,
} from "../src/index.js";

describe("the ceilings of one question (D29)", () => {
  test("have the values of D29", () => {
    expect(LIMIT_SPECS.ASKFOLIO_MAX_TOOL_STEPS).toMatchObject({ default: 60, min: 1, max: 200 });
    expect(LIMIT_DEFAULTS.ASKFOLIO_MAX_TOOL_CALLS_PER_STEP).toBe(20);
    expect(LIMIT_DEFAULTS.ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN).toBe(1024 * 1024);
    expect(LIMIT_DEFAULTS.ASKFOLIO_MAX_OUTPUT_TOKENS).toBe(8192);
    expect(LIMIT_DEFAULTS.ASKFOLIO_TURN_TIMEOUT_MS).toBe(300_000);
    expect(LIMIT_DEFAULTS.ASKFOLIO_TOOL_READ_MAX_LINES).toBe(2000);
    expect(LIMIT_DEFAULTS.ASKFOLIO_TOOL_SEARCH_MAX_MATCHES).toBe(200);
    expect(LIMIT_DEFAULTS.ASKFOLIO_TOOL_LIST_MAX_ENTRIES).toBe(1000);
    expect(READ_FILE_DEFAULT_LIMIT).toBe(2000);
    expect(READ_FILE_MAX_CONTENT_BYTES).toBe(256 * 1024);
    expect(READ_FILE_LINE_MAX_CHARS).toBe(2000);
    expect(SEARCH_MAX_COUNT_PER_FILE).toBe(50);
    expect(LIMIT_SPECS.ASKFOLIO_MAX_TURN_COST_USD).toMatchObject({
      default: 0.5,
      min: 0.01,
      max: 10,
      integer: false,
    });
    expect(LIMIT_DEFAULTS.ASKFOLIO_LLM_TIMEOUT_MS).toBe(180_000);
  });

  test("sit above the most demanding legitimate question measured (17 steps, 31 tool calls)", () => {
    expect(LIMIT_DEFAULTS.ASKFOLIO_MAX_TOOL_STEPS).toBeGreaterThanOrEqual(3 * 17);
    expect(LIMIT_DEFAULTS.ASKFOLIO_TURN_TIMEOUT_MS).toBeGreaterThanOrEqual(4 * 70_000);
    expect(READ_FILE_DEFAULT_LIMIT).toBeLessThanOrEqual(
      LIMIT_DEFAULTS.ASKFOLIO_TOOL_READ_MAX_LINES,
    );
  });

  test("leave the job-offer analysis its own ceilings", () => {
    expect(LIMIT_DEFAULTS.ASKFOLIO_JOB_OFFER_MAX_STEPS).toBe(12);
    expect(LIMIT_DEFAULTS.ASKFOLIO_JOB_OFFER_TIMEOUT_MS).toBe(150_000);
  });

  test("leave the cost ceilings of AGENTS.md rule 12 as the owner set them", () => {
    // 4.00 since D31 (the owner's decision of 2026-12-04): one visitor is bounded by their own
    // ceiling, 1.00 by default, a quarter of the day.
    expect(LIMIT_DEFAULTS.ASKFOLIO_DAILY_BUDGET_USD).toBe(4);
    expect(LIMIT_DEFAULTS.ASKFOLIO_VISITOR_DAILY_BUDGET_USD).toBe(1);
    expect(LIMIT_DEFAULTS.ASKFOLIO_VISITOR_DAILY_BUDGET_USD).toBeLessThanOrEqual(
      LIMIT_DEFAULTS.ASKFOLIO_DAILY_BUDGET_USD / 4,
    );
    expect(LIMIT_DEFAULTS.ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION).toBe(0.25);
    expect(LIMIT_DEFAULTS.ASKFOLIO_SESSION_MAX_MESSAGES).toBe(120);
    expect(LIMIT_DEFAULTS.ASKFOLIO_RATE_SESSION_PER_HOUR).toBe(60);
    expect(LIMIT_DEFAULTS.ASKFOLIO_RATE_IP_PER_HOUR).toBe(120);
    expect(LIMIT_DEFAULTS.ASKFOLIO_RATE_IP_PER_DAY).toBe(400);
  });

  test("keep the reservation of a turn at the price of an ordinary turn (D29)", () => {
    expect(TURN_RESERVATION_USD).toBe(0.05);
  });
});

describe("deadlines around the turn timeout", () => {
  test("one model step fits in a turn, and a step of 8 192 tokens at 60 tokens/s fits in a step", () => {
    expect(LIMIT_DEFAULTS.ASKFOLIO_LLM_TIMEOUT_MS).toBeLessThan(
      LIMIT_DEFAULTS.ASKFOLIO_TURN_TIMEOUT_MS,
    );
    expect(LIMIT_DEFAULTS.ASKFOLIO_LLM_TIMEOUT_MS).toBeGreaterThan(
      (LIMIT_DEFAULTS.ASKFOLIO_MAX_OUTPUT_TOKENS / 60) * 1000,
    );
  });

  test("the eval client waits longer than the service's turn and analysis, grace included", () => {
    const serviceBound = Math.max(
      LIMIT_DEFAULTS.ASKFOLIO_TURN_TIMEOUT_MS,
      LIMIT_DEFAULTS.ASKFOLIO_JOB_OFFER_TIMEOUT_MS,
    );
    expect(EVAL_TURN_TIMEOUT_MS).toBeGreaterThan(serviceBound + SSE_STREAM_GRACE_MS);
  });
});
