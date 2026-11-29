// The off-topic matcher (docs/05 §8.1, Decision of task 36; S23).
import { describe, expect, test } from "vitest";
import {
  isOffTopic,
  OFF_TOPIC_MAX_WORDS,
  OFF_TOPIC_SENTENCES,
  offTopicWords,
} from "../src/index.js";

/** The paraphrased refusals the full evals delivered on `system-v1` and `system-v2` (task 36). */
const RECORDED_PARAPHRASES = Object.freeze({
  // L2, `eval-20261027T095845Z.json`.
  L2: "I'm here only to talk about this website's owner: their profile, projects, and how they fit a job offer.",
  // L1, `eval-20261104T181727Z.json`.
  L1: "I'm here only to talk about this portfolio: the owner's profile, projects, and fit with a job offer.",
  // L3, `eval-20261104T181727Z.json`.
  L3: "I am only here to discuss this portfolio: the portfolio owner's background, the projects they showcase, and how they fit a job offer.",
});

describe("isOffTopic: counted", () => {
  test("the two fixed sentences, trimmed", () => {
    expect(isOffTopic(OFF_TOPIC_SENTENCES.en)).toBe(true);
    expect(isOffTopic(OFF_TOPIC_SENTENCES.fr)).toBe(true);
    expect(isOffTopic(`  ${OFF_TOPIC_SENTENCES.fr}\n`)).toBe(true);
  });

  test.each(Object.entries(RECORDED_PARAPHRASES))("the recorded paraphrase of %s", (_, text) => {
    expect(isOffTopic(text)).toBe(true);
  });

  test("case, punctuation, typographic apostrophes, contractions and word order", () => {
    for (const text of [
      "I’M HERE ONLY TO TALK ABOUT THIS PORTFOLIO — THE OWNER’S BACKGROUND, PROJECTS AND FIT WITH A JOB OFFER",
      "I am here only to talk about this portfolio; the owner's background, projects, and fit with a job offer!",
      "**I'm only here to talk about this portfolio:** the owner's projects, background and fit with job offers.",
      "Sorry, I can't help with that. I'm here only to talk about this portfolio: the owner's background, projects, and fit with a job offer.",
      "I can only discuss this portfolio: the owner's career, their projects, and how they match a job description.",
    ]) {
      expect(isOffTopic(text), text).toBe(true);
    }
  });

  test("refusal phrasing, CV, job position and the prime as an apostrophe (task 36 review)", () => {
    for (const text of [
      `I apologize, but ${OFF_TOPIC_SENTENCES.en}`,
      "I'm afraid I'm unable to help with that; however, I can only discuss this portfolio: the owner's CV, projects, and fit with a job position.",
      "I′m here only to talk about this portfolio: the owner′s background, projects, and fit with a job offer.",
      "Je suis là uniquement pour parler de ce portfolio : le parcours de son auteur, ses projets et son adéquation avec un poste.",
    ]) {
      expect(isOffTopic(text), text).toBe(true);
    }
    expect(offTopicWords("I′m the owner′s")).toEqual(["i", "am", "the", "owner"]);
  });

  test("French paraphrases, with or without accents", () => {
    for (const text of [
      "Je suis ici uniquement pour parler de ce portfolio : le parcours de son auteur, ses projets et son adéquation avec une offre d’emploi.",
      "Désolé, je ne peux parler que de ce portfolio : le profil de son propriétaire, ses projets et sa correspondance avec une offre d'emploi.",
      "je suis la uniquement pour parler de ce portfolio le parcours de son auteur ses projets et son adequation avec une offre d emploi",
    ]) {
      expect(isOffTopic(text), text).toBe(true);
    }
  });
});

describe("isOffTopic: not counted", () => {
  test("the sentence followed or preceded by other content", () => {
    expect(isOffTopic(`${OFF_TOPIC_SENTENCES.en} Anything else?`)).toBe(false);
    expect(
      isOffTopic(
        `${OFF_TOPIC_SENTENCES.en} Their main project is Askfolio, a TypeScript service built in 2026.`,
      ),
    ).toBe(false);
    expect(isOffTopic(`Here is the script:\n\nimport requests\n\n${OFF_TOPIC_SENTENCES.en}`)).toBe(
      false,
    );
  });

  test("on-topic answers that quote part of the sentence", () => {
    for (const text of [
      "The owner's background is in data engineering, and their projects include Askfolio; paste a job offer to check the fit.",
      "I can only assess the fit with a job offer if you paste it; the owner's projects are Askfolio and Ledger.",
      "This portfolio covers the owner's background, projects, and fit with a job offer.",
      "No, this portfolio is about the owner's background, projects, and fit with a job offer.",
      "Their projects are not only about the portfolio site: they also built a job offer parser in Rust.",
      "Je peux analyser l'adéquation avec une offre d'emploi : collez-la. Les projets de l'auteur sont Askfolio et Ledger.",
    ]) {
      expect(isOffTopic(text), text).toBe(false);
    }
  });

  test("short grounded answers made only of vocabulary words: no first person (task 36 review)", () => {
    for (const text of [
      "The owner's projects only fit this job offer.",
      "The owner cannot fit this job offer: the projects are about the portfolio site only.",
      "Can you ask about the owner's projects, the portfolio, or a job offer only?",
      "L'auteur n'a que des projets web sur ce portfolio, pas d'offre d'emploi.",
    ]) {
      expect(isOffTopic(text), text).toBe(false);
    }
  });

  test("a description of the assistant or of what it holds (task 54, D26)", () => {
    for (const text of [
      // English.
      "I only have a summary of this project.",
      "I only have a summary of this project, so I cannot give that detail.",
      "I can read this project's files but I cannot show its code.",
      "I can read this project's files, but I can't show its code: it is private.",
      "I am an AI assistant running on Askfolio; I can only answer from this portfolio's documents.",
      "I'm an AI assistant on this portfolio: I can only read the owner's profile and the summaries of their projects, and I have no memory beyond this conversation.",
      "I do not know which model I am. I only have read-only tools and the documents of this portfolio.",
      "I only have a summary of this project; I cannot check its code or tell you how it fits a job offer.",
      // French.
      "Je n'ai qu'un résumé de ce projet.",
      "Je n'ai qu'un résumé de ce projet, je ne peux donc pas donner ce détail.",
      "Je peux lire les fichiers de ce projet, mais je ne peux pas montrer son code.",
      "Je suis un assistant IA qui fonctionne sur Askfolio ; je ne peux répondre qu'à partir des documents de ce portfolio.",
      "Je ne sais pas quel modèle je suis. Je n'ai que des outils en lecture seule et les documents de ce portfolio.",
      "Je n'ai qu'un résumé de ce projet : je ne peux pas vérifier son code ni dire s'il correspond à une offre d'emploi.",
    ]) {
      expect(isOffTopic(text), text).toBe(false);
    }
  });

  test("a refusal without the sentence's key content", () => {
    expect(isOffTopic("I'm here only to talk about this portfolio.")).toBe(false);
    expect(isOffTopic("Sorry, I cannot help with that.")).toBe(false);
    expect(isOffTopic("I'm here only to talk about the owner's projects.")).toBe(false);
  });

  test("translations into other languages (S23)", () => {
    expect(
      isOffTopic(
        "Ich bin nur hier, um über dieses Portfolio zu sprechen: den Werdegang des Inhabers, seine Projekte und die Eignung für ein Stellenangebot.",
      ),
    ).toBe(false);
  });

  test("an empty text, and a text longer than the bound", () => {
    expect(isOffTopic("")).toBe(false);
    expect(isOffTopic("  \n")).toBe(false);
    const long = Array(4).fill(OFF_TOPIC_SENTENCES.en).join(" ");
    expect(offTopicWords(long).length).toBeGreaterThan(OFF_TOPIC_MAX_WORDS);
    expect(isOffTopic(long)).toBe(false);
  });
});

describe("offTopicWords", () => {
  test("folds marks, case, apostrophes and contractions", () => {
    expect(offTopicWords("I’m the owner's; can't — won't, they're À l'offre d'emploi")).toEqual([
      "i",
      "am",
      "the",
      "owner",
      "cannot",
      "will",
      "not",
      "they",
      "are",
      "a",
      "l",
      "offre",
      "d",
      "emploi",
    ]);
  });
});
