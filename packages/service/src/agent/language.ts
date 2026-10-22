// Language of the fixed sentences the runtime delivers itself (docs/05-agent-runtime.md §4, §5.6):
// French when at least 2 of the stopwords below appear as words in the visitor's message,
// otherwise English. The model chooses the language of its own answers (docs/02 §8); this
// heuristic only picks between the two built-in versions of a fixed sentence.
//
// Decision (S80 (f)): words are maximal runs of letters (`\p{L}`), compared lowercased; the count
// is of distinct stopwords, so "pas pas" counts once.

export type FixedLanguage = "en" | "fr";

/** The stopwords of docs/05 §5.6. */
export const FRENCH_STOPWORDS: ReadonlySet<string> = new Set([
  "le",
  "la",
  "les",
  "des",
  "une",
  "est",
  "pour",
  "que",
  "qui",
  "dans",
  "avec",
  "sur",
  "pas",
  "vous",
  "il",
  "elle",
  "ce",
  "quel",
  "quelle",
  "comment",
  "pourquoi",
]);

/** Distinct stopwords needed for French. */
export const FRENCH_STOPWORD_THRESHOLD = 2;

const WORD = /\p{L}+/gu;

export function fixedLanguageOf(message: string): FixedLanguage {
  const seen = new Set<string>();
  for (const match of message.matchAll(WORD)) {
    const word = match[0].toLowerCase();
    if (FRENCH_STOPWORDS.has(word)) {
      seen.add(word);
      if (seen.size >= FRENCH_STOPWORD_THRESHOLD) return "fr";
    }
  }
  return "en";
}
