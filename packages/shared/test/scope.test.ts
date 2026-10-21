import { describe, expect, test } from "vitest";
import {
  formatScope,
  PROJECT_ID_PATTERN,
  ProjectIdSchema,
  parseScope,
  ScopeSchema,
  TierSchema,
} from "../src/index.js";

const id64 = `a${"b".repeat(63)}`;

describe("scope grammar", () => {
  test.each([
    ["profile", { kind: "profile" }],
    ["all", { kind: "all" }],
    ["project:a", { kind: "project", id: "a" }],
    [`project:${id64}`, { kind: "project", id: id64 }],
    ["project:billing-engine", { kind: "project", id: "billing-engine" }],
  ])("accepts %s", (scope, parsed) => {
    expect(parseScope(scope)).toEqual(parsed);
    expect(ScopeSchema.safeParse(scope).success).toBe(true);
    expect(formatScope(parsed as Parameters<typeof formatScope>[0])).toBe(scope);
  });

  test.each([
    "project:",
    "project:-a",
    "project:A",
    "project:a_b",
    `project:${id64}c`,
    "Project:a",
    "",
    "profile ",
    "all:x",
    "project:a\n",
  ])("rejects %j", (scope) => {
    expect(parseScope(scope)).toBeNull();
    expect(ScopeSchema.safeParse(scope).success).toBe(false);
  });

  test("rejects non-strings", () => {
    expect(ScopeSchema.safeParse(42).success).toBe(false);
  });

  test("project id pattern", () => {
    expect(PROJECT_ID_PATTERN.source).toBe("^[a-z0-9][a-z0-9-]{0,63}$");
    expect(ProjectIdSchema.safeParse("0a-b").success).toBe(true);
    expect(ProjectIdSchema.safeParse("a.b").success).toBe(false);
  });
});

test("tiers", () => {
  expect(TierSchema.options).toEqual(["public", "private", "summary-only"]);
  expect(TierSchema.safeParse("Public").success).toBe(false);
});
