// Off-topic answers (docs/05-agent-runtime.md §1.1, §8.1; docs/06-security-and-abuse.md §4.4):
// the system prompt makes the model answer an out-of-scope request with exactly one fixed
// sentence. A delivered text equal to the English or French sentence ends the turn with
// `finish = 'off_topic'`, and `turns.finish` counts it in `session:<id>:off_topic`, revoking the
// session when the counter reaches `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION`.
//
// Decision (S23): only the exact EN and FR sentences count, compared after trimming; translations
// into other languages are not detected.

/** The two off-topic sentences of `prompts/system.md`, verbatim. */
export const OFF_TOPIC_SENTENCES = Object.freeze({
  en: "I'm here only to talk about this portfolio: the owner's background, projects, and fit with a job offer.",
  fr: "Je suis là uniquement pour parler de ce portfolio : le parcours de son auteur, ses projets et son adéquation avec une offre d'emploi.",
});

/** `true` when the delivered text is one of the fixed off-topic sentences. */
export function isOffTopic(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === OFF_TOPIC_SENTENCES.en || trimmed === OFF_TOPIC_SENTENCES.fr;
}
