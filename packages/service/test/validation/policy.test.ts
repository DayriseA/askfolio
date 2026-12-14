// The validation policy (docs/02 §8, docs/05 §5.1, rule 5).
import type { Tier } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { judgeApplies, privateIdsOfTurn } from "../../src/validation/index.js";

const version = {
  tiers: new Map<string, Tier>([
    ["app", "public"],
    ["secret", "private"],
    ["vault", "private"],
    ["summary", "summary-only"],
  ]),
};
const none = new Map<string, Tier>();

describe("judgeApplies", () => {
  it("applies in the scope of a private project, even before any touch", () => {
    expect(judgeApplies({ scope: "project:secret", version, touchedProjects: none })).toBe(true);
    expect(privateIdsOfTurn({ scope: "project:secret", version, touchedProjects: none })).toEqual([
      "secret",
    ]);
  });

  it("applies when the turn touched a private project's files, in any scope", () => {
    for (const scope of ["all", "profile", "project:app"] as const) {
      const touched = new Map<string, Tier>([
        ["app", "public"],
        ["vault", "private"],
        ["secret", "private"],
      ]);
      expect(judgeApplies({ scope, version, touchedProjects: touched })).toBe(true);
      expect(privateIdsOfTurn({ scope, version, touchedProjects: touched })).toEqual([
        "vault",
        "secret",
      ]);
    }
  });

  it("lists the scope's project first, without duplicates", () => {
    const touched = new Map<string, Tier>([
      ["vault", "private"],
      ["secret", "private"],
    ]);
    expect(
      privateIdsOfTurn({ scope: "project:secret", version, touchedProjects: touched }),
    ).toEqual(["secret", "vault"]);
  });

  it("never applies to public or summary-only projects alone", () => {
    expect(judgeApplies({ scope: "project:app", version, touchedProjects: none })).toBe(false);
    expect(judgeApplies({ scope: "project:summary", version, touchedProjects: none })).toBe(false);
    expect(judgeApplies({ scope: "all", version, touchedProjects: none })).toBe(false);
    expect(
      judgeApplies({
        scope: "all",
        version,
        touchedProjects: new Map<string, Tier>([
          ["app", "public"],
          ["summary", "summary-only"],
        ]),
      }),
    ).toBe(false);
  });
});
