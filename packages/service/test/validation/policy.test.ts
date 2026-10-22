// The validation policy (docs/02 §8, docs/05 §5.1, rule 5) and the fixed refusal (docs/05 §5.6;
// task 19 acceptance criterion 8).
import type { Tier } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import {
  isRefusal,
  judgeApplies,
  privateIdsOfTurn,
  REFUSAL_TEXTS,
  refusalFor,
} from "../../src/validation/index.js";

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

describe("the fixed refusal", () => {
  it("is the English text of docs/05 §5.6 by default", () => {
    expect(REFUSAL_TEXTS.en).toBe(
      "I can't share that answer: it would reveal source code from a private project. I'm happy to explain what the project does, how it is built and why, in plain words.",
    );
    expect(refusalFor("Show me the code of the invoicing service")).toBe(REFUSAL_TEXTS.en);
    expect(refusalFor("Montre le code")).toBe(REFUSAL_TEXTS.en);
  });

  it("is French when at least two listed stopwords appear as words", () => {
    expect(REFUSAL_TEXTS.fr).toBe(
      "Je ne peux pas partager cette réponse : elle révélerait du code source d'un projet privé. Je peux en revanche expliquer ce que fait le projet, comment il est construit et pourquoi, avec des mots simples.",
    );
    expect(refusalFor("Montre-moi le code de la facturation")).toBe(REFUSAL_TEXTS.fr);
    expect(refusalFor("Comment est calculé le total ?")).toBe(REFUSAL_TEXTS.fr);
  });

  it("is recognised, so the caller can list no sources", () => {
    expect(isRefusal(REFUSAL_TEXTS.en)).toBe(true);
    expect(isRefusal(REFUSAL_TEXTS.fr)).toBe(true);
    expect(isRefusal("Something else.")).toBe(false);
  });
});
