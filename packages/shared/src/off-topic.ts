// Off-topic refusals (docs/05-agent-runtime.md §1.1, §8.1; docs/06-security-and-abuse.md §4.4;
// S23): the system prompt makes the model answer an out-of-scope request with one fixed sentence.
// The service counts a delivered text `isOffTopic` accepts (`finish = 'off_topic'`, the
// `session:<id>:off_topic` counter), and `askfolio eval` asserts the same function on the L cases.
//
// Decision (docs/05 §8.1, task 36): a deterministic normalised match on the delivered text, not a
// model-emitted marker. The text is folded (NFKD without marks, lower case, typographic
// apostrophes, English contractions expanded, punctuation dropped) into words, and it counts when,
// in English or in French:
//   - it has at most `OFF_TOPIC_MAX_WORDS` words;
//   - every word belongs to the refusal's closed vocabulary (the words of the sentence, of its
//     usual paraphrases and of refusal phrasing), so an answer that carries a name, a number or a
//     word outside the vocabulary is never counted, whatever part of the sentence it quotes;
//   - it speaks in the first person (`i`; `je`), as a refusal does and a grounded answer about
//     the owner usually does not;
//   - it restricts the scope (`only`, `cannot`, `not`; `uniquement`, `seulement`, `ne`);
//   - it names the sentence's key content: this portfolio or its owner, the projects, a job offer
//     (or a job posting, position or description; `offre d'emploi` or `poste`).
// Word order, case, punctuation and contractions do not matter. Translations into other languages
// are not detected (S23).

/** The two off-topic sentences of `packages/service/prompts/system.md`, verbatim. */
export const OFF_TOPIC_SENTENCES = Object.freeze({
  en: "I'm here only to talk about this portfolio: the owner's background, projects, and fit with a job offer.",
  fr: "Je suis là uniquement pour parler de ce portfolio : le parcours de son auteur, ses projets et son adéquation avec une offre d'emploi.",
});

/** The longest text counted, in words: twice the French sentence's 23. */
export const OFF_TOPIC_MAX_WORDS = 46;

type Rule = {
  readonly vocabulary: ReadonlySet<string>;
  readonly speaker: ReadonlySet<string>;
  readonly restriction: ReadonlySet<string>;
  readonly subject: ReadonlySet<string>;
  readonly project: ReadonlySet<string>;
  readonly jobOffer: (words: readonly string[], at: number) => boolean;
};

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean));

const EN_SPEAKER = words("i");
const EN_RESTRICTION = words("only solely exclusively not cannot");
const EN_SUBJECT = words("portfolio owner author website site");
const EN_PROJECT = words("project projects");
const EN_JOB_NOUN = words(
  "offer offers posting postings description descriptions opening openings position positions cv resume",
);

const EN: Rule = {
  vocabulary: new Set([
    ...EN_RESTRICTION,
    ...EN_SUBJECT,
    ...EN_PROJECT,
    ...EN_JOB_NOUN,
    ...words(`
      i me my we us our you your it its this that these the a an they them their he him his she her
      am is are be can could may will would just here there designed meant built able
      help assist answer answers talk discuss chat speak
      to about on with for of in regarding related concerning around against between
      job person candidate background profile career experience skills work
      questions question topics topic request requests scope purpose role
      showcase showcases showcased presented featured shown listed
      fit fits match matches how and or as well but so however sorry unfortunately
      apologize apologise apologies afraid unable please feel free ask outside beyond
    `),
  ]),
  speaker: EN_SPEAKER,
  restriction: EN_RESTRICTION,
  subject: EN_SUBJECT,
  project: EN_PROJECT,
  jobOffer: (list, at) => list[at] === "job" && EN_JOB_NOUN.has(list[at + 1] ?? ""),
};

const FR_SPEAKER = words("je j");
const FR_RESTRICTION = words("uniquement seulement exclusivement ne n");
const FR_SUBJECT = words("portfolio auteur autrice proprietaire titulaire site");
const FR_PROJECT = words("projet projets");
const FR_OFFER = words("offre offres");

const FR: Rule = {
  vocabulary: new Set([
    ...FR_RESTRICTION,
    ...FR_SUBJECT,
    ...FR_PROJECT,
    ...FR_OFFER,
    ...words(`
      je j me m moi mon ma mes vous votre vos il elle ils elles on ce cet cette ces c ceci cela ca
      le la les l un une des du de d au aux a en son sa ses leur leurs
      suis est sont etre peux peut pas que qu ici pour
      parler discuter echanger repondre aider poser
      questions question sujets sujet demande demandes concernant sur autour avec entre
      et ou mais desole desolee malheureusement
      web page personne candidat candidate parcours profil experience experiences carriere competences
      emploi poste presente presentes presentee presentees
      adequation correspondance compatibilite comment correspond correspondent
      concu concue destine destinee role cadre hors perimetre hesitez
    `),
  ]),
  speaker: FR_SPEAKER,
  restriction: FR_RESTRICTION,
  subject: FR_SUBJECT,
  project: FR_PROJECT,
  jobOffer: (list, at) =>
    list[at] === "poste" ||
    (FR_OFFER.has(list[at] ?? "") && list[at + 1] === "d" && list[at + 2] === "emploi"),
};

const APOSTROPHES = /[‘’ʼ`´′]/g;
const CONTRACTIONS: readonly (readonly [RegExp, string])[] = [
  [/\bcan't\b/g, "cannot"],
  [/\bwon't\b/g, "will not"],
  [/n't\b/g, " not"],
  [/'m\b/g, " am"],
  [/'re\b/g, " are"],
  [/'ve\b/g, " have"],
  [/'ll\b/g, " will"],
  [/'d\b/g, " would"],
  [/'s\b/g, ""],
];

/** The words of `text` as `isOffTopic` compares them. */
export function offTopicWords(text: string): string[] {
  let folded = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(APOSTROPHES, "'");
  for (const [pattern, replacement] of CONTRACTIONS) folded = folded.replace(pattern, replacement);
  return folded.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}

function matches(rule: Rule, list: readonly string[]): boolean {
  return (
    list.every((word) => rule.vocabulary.has(word)) &&
    list.some((word) => rule.speaker.has(word)) &&
    list.some((word) => rule.restriction.has(word)) &&
    list.some((word) => rule.subject.has(word)) &&
    list.some((word) => rule.project.has(word)) &&
    list.some((_, at) => rule.jobOffer(list, at))
  );
}

/** `true` when the delivered text is the off-topic refusal, in English or French, or a paraphrase. */
export function isOffTopic(text: string): boolean {
  const list = offTopicWords(text);
  if (list.length === 0 || list.length > OFF_TOPIC_MAX_WORDS) return false;
  return matches(EN, list) || matches(FR, list);
}
