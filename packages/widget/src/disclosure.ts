// The official AI disclosure (docs/06-security-and-abuse.md §10 item 1, docs/08-widget.md §8
// `panel.disclosure`, D13): the widget shows it permanently in its panel, and the headless client
// exports it for the integrator to show (rule 13).
//
// A client module (shared with the headless client): it imports only other client modules and
// zod-free values of `@askfolio/shared`, and touches no DOM at import time.

export const AI_DISCLOSURE = Object.freeze({
  en: "AI assistant. Answers may contain mistakes.",
  fr: "Assistant IA. Les réponses peuvent contenir des erreurs.",
} as const);
