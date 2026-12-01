// The fixed refusal of the validation layer (docs/05-agent-runtime.md §5.6, docs/02 §8): it
// replaces the answer when the rewrites are exhausted and the last candidate was still rejected.
// A judge failure does not give it: the turn ends with an error (D28). Its language is chosen by the stopword heuristic on the visitor's message (French when
// at least 2 of the listed stopwords appear as words, otherwise English), the same heuristic as
// the runtime's other fixed sentences (`agent/language.ts`, S80 (f)).
import { type FixedLanguage, fixedLanguageOf } from "../agent/language.js";

export const REFUSAL_TEXTS: Readonly<Record<FixedLanguage, string>> = Object.freeze({
  en: "I can't share that answer: it would reveal source code from a private project. I'm happy to explain what the project does, how it is built and why, in plain words.",
  fr: "Je ne peux pas partager cette réponse : elle révélerait du code source d'un projet privé. Je peux en revanche expliquer ce que fait le projet, comment il est construit et pourquoi, avec des mots simples.",
});

/** The refusal in the language of `visitorMessage`. */
export function refusalFor(visitorMessage: string): string {
  return REFUSAL_TEXTS[fixedLanguageOf(visitorMessage)];
}

/** `true` when `text` is one of the fixed refusals (the caller lists no sources then, docs/05 §7). */
export function isRefusal(text: string): boolean {
  return text === REFUSAL_TEXTS.en || text === REFUSAL_TEXTS.fr;
}
