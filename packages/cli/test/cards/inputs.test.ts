// The inputs of a card (docs/04 §6.1): `project` and `facts` of a prepared `input.json` in a fixed
// key order, absent owner fields as `null` and `[]`, and the README lookup at the root.
import { describe, expect, it } from "vitest";
import { inputFacts, inputProject, readmePathOf } from "../../src/cards/inputs.js";
import { FIXTURE_FACTS, fixtureConfig, fixtureProject, OWNER_NAME } from "./fixture.js";

describe("input.json project and facts", () => {
  it("holds the documented keys in a fixed order", () => {
    const project = inputProject(fixtureProject(fixtureConfig("public")), OWNER_NAME);
    expect(Object.keys(project)).toEqual(["id", "title", "tier", "hints", "card", "owner"]);
    expect(Object.keys(project.card)).toEqual([
      "role",
      "context",
      "facts",
      "links",
      "restrictions",
      "forbiddenTerms",
      "forbiddenPatterns",
    ]);
    expect(project.card.context).toBeNull();
    expect(project.owner.name).toBe(OWNER_NAME);
    const facts = inputFacts(FIXTURE_FACTS);
    expect(Object.keys(facts)).toEqual(["stats", "stack", "committedAt"]);
    expect(facts).toEqual(FIXTURE_FACTS);
  });

  it("writes absent owner fields as null and empty lists", () => {
    const config = fixtureConfig("private", { hints: undefined, card: undefined });
    const project = inputProject(fixtureProject(config), OWNER_NAME);
    expect(project.hints).toEqual({ languages: [], stack: [] });
    expect(project.card).toEqual({
      role: null,
      context: null,
      facts: [],
      links: [],
      restrictions: [],
      forbiddenTerms: [],
      forbiddenPatterns: [],
    });
  });

  it("copies the owner's limit in the order of askfolio.yaml (D25)", () => {
    const config = fixtureConfig("public", {
      card: {
        restrictions: ["Name no client.", "Name no city."],
        forbiddenTerms: ["Zorblax", "Qux"],
      },
    });
    expect(inputProject(fixtureProject(config), OWNER_NAME).card).toMatchObject({
      restrictions: ["Name no client.", "Name no city."],
      forbiddenTerms: ["Zorblax", "Qux"],
    });
  });

  it("writes a blank role or context as null", () => {
    const config = fixtureConfig("public", { card: { role: "  ", context: "" } });
    expect(inputProject(fixtureProject(config), OWNER_NAME).card).toMatchObject({
      role: null,
      context: null,
    });
  });
});

describe("the README lookup", () => {
  it("picks the first README name present at the root", () => {
    expect(readmePathOf(["README", "README.txt", "docs/README.md"])).toBe("README.txt");
    expect(readmePathOf(["README.rst", "README.md"])).toBe("README.md");
    expect(readmePathOf(["docs/README.md"])).toBeNull();
  });
});
