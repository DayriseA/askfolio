// The fixed refusal (docs/05 §5.6).
import { describe, expect, it } from "vitest";
import { isRefusal, REFUSAL_TEXTS, refusalFor } from "../../src/validation/index.js";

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
