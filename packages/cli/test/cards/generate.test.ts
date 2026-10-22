// Card generation with the AI SDK mock model (task 10 criteria 4 to 6): a valid card renders to
// the golden CARD.md; each kind of invalid output fails its validation step with a specific error,
// triggers exactly one repair call, and a second failure is `card_invalid` (exit 6).
import { readFile } from "node:fs/promises";
import type { AskfolioConfig, Tier } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { generateCard } from "../../src/cards/index.js";
import { renderCard } from "../../src/cards/render.js";
import type { CardJson } from "../../src/cards/schema.js";
import { CliError } from "../../src/errors.js";
import {
  FIXTURE_FACTS,
  FIXTURE_FILES,
  fixtureConfig,
  fixtureProject,
  type MockAnswer,
  mockModel,
  validCard,
  validSummaryOnlyCard,
  writeFiles,
} from "./fixture.js";

const golden = (name: string) => readFile(new URL(`./golden/${name}`, import.meta.url), "utf8");

async function generate(
  answers: readonly MockAnswer[],
  options: { tier?: Tier; config?: AskfolioConfig } = {},
) {
  const config = options.config ?? fixtureConfig(options.tier ?? "public");
  const model = mockModel(answers);
  const filesDir = await writeFiles(FIXTURE_FILES);
  const run = generateCard({
    config,
    project: fixtureProject(config),
    facts: FIXTURE_FACTS,
    paths: Object.keys(FIXTURE_FILES),
    filesDir,
    model,
    providerOptions: {},
  });
  return { run, model };
}

const json = (card: unknown) => JSON.stringify(card);

describe("generateCard with a valid answer", () => {
  it("renders the golden CARD.md, byte-identical on re-render", async () => {
    const { run, model } = await generate([json(validCard())]);
    const result = await run;
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result.attempts).toBe(1);
    expect(result.cardPromptVersion).toBe("card-public@1");
    expect(result.markdown).toBe(await golden("card-public.md"));
    const again = renderCard({
      card: result.card,
      project: fixtureProject(fixtureConfig("public")),
      facts: FIXTURE_FACTS,
      cardPromptVersion: result.cardPromptVersion,
    });
    expect(again).toBe(result.markdown);
    const second = await (await generate([json(validCard())])).run;
    expect(second.markdown).toBe(result.markdown);
  });

  it("renders a summary-only card with its Modules section", async () => {
    const { run } = await generate([json(validSummaryOnlyCard())], { tier: "summary-only" });
    const result = await run;
    expect(result.cardPromptVersion).toBe("card-summary-only@1");
    expect(result.markdown).toBe(await golden("card-summary-only.md"));
  });

  it("sends the prompt as instructions and the input message as the user message", async () => {
    const { run, model } = await generate([json(validCard())]);
    const result = await run;
    const call = model.doGenerateCalls[0];
    expect(call?.temperature).toBe(0);
    expect(call?.maxOutputTokens).toBe(4000);
    expect(call?.responseFormat).toMatchObject({ type: "json", name: "card" });
    const [system, user] = call?.prompt ?? [];
    expect(system?.role).toBe("system");
    expect(String(system?.content)).toContain("This tier: public");
    expect(user?.role).toBe("user");
    expect(JSON.stringify(user?.content)).toContain(JSON.stringify(result.inputs.text));
  });
});

type Case = {
  name: string;
  step: string;
  error: RegExp;
  mutate: (card: CardJson) => unknown;
};

const AWS_KEY = ["AKIA", "IOSFODNN7EXAMPLE"].join("");

const CASES: Case[] = [
  {
    name: "a fenced code block",
    step: "no-code",
    error: /^architecture: contains a fenced code block$/,
    mutate: (card) => ({ ...card, architecture: "It works like this:\n```\nparse(text)\n```" }),
  },
  {
    name: "an invented URL",
    step: "urls",
    error: /^links\[0\]\.url: URL "https:\/\/invented\.example\.dev" appears in neither/,
    mutate: (card) => ({
      ...card,
      links: [{ label: "Invented", url: "https://invented.example.dev" }],
    }),
  },
  {
    name: "a missing evidence path",
    step: "evidence",
    error: /^evidence\[0\]\.paths\[0\]: "src\/missing\.ts" is not a path of the filtered tree$/,
    mutate: (card) => ({ ...card, evidence: [{ claim: "Missing.", paths: ["src/missing.ts"] }] }),
  },
  {
    name: "an invented number",
    step: "numbers",
    error:
      /^metricsAndFacts\[0\]\.value: number "9731" is neither a computed fact nor in the inputs$/,
    mutate: (card) => ({ ...card, metricsAndFacts: [{ label: "Users", value: "9731" }] }),
  },
  {
    name: "an AWS key",
    step: "scan",
    error:
      /^highlights\[0\]: matches the scan rule builtin:aws-access-key-id \(AKIA…, fingerprint [0-9a-f]{16}\)$/,
    mutate: (card) => ({ ...card, highlights: [`Uses ${AWS_KEY}.`, ...card.highlights.slice(1)] }),
  },
  {
    name: "invalid JSON",
    step: "schema",
    error: /^the output is not valid JSON$/,
    mutate: () => "not json {",
  },
];

describe("generateCard with an invalid answer", () => {
  it.each(CASES)("$name: one repair call fixes it", async ({ mutate }) => {
    const bad = mutate(validCard());
    const { run, model } = await generate([
      typeof bad === "string" ? bad : json(bad),
      json(validCard()),
    ]);
    const result = await run;
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    const repair = model.doGenerateCalls[1]?.prompt ?? [];
    expect(repair.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
  });

  it.each(CASES)(
    "$name: fails $step with a specific error, then card_invalid",
    async (testCase) => {
      const bad = testCase.mutate(validCard());
      const text = typeof bad === "string" ? bad : json(bad);
      const { run, model } = await generate([text, text]);
      const error = await run.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).code).toBe("card_invalid");
      expect((error as CliError).exitCode).toBe(6);
      expect(model.doGenerateCalls).toHaveLength(2);
      const repair = JSON.stringify(model.doGenerateCalls[1]?.prompt.at(-1)?.content);
      expect(repair).toContain(`The card failed the ${testCase.step} check`);
      const lines = (error as CliError).message.split("\n");
      expect(lines[0]).toBe(
        `card for demo failed the ${testCase.step} check after one repair attempt:`,
      );
      expect(lines.slice(1).map((line) => line.replace(/^- /, ""))).toEqual([
        expect.stringMatching(testCase.error),
      ]);
      expect((error as CliError).message).not.toContain(AWS_KEY);
    },
  );

  it("accepts a card finding that a card entry of scan.allow accepts", async () => {
    const bad = CASES.find((testCase) => testCase.step === "scan")?.mutate(validCard());
    const first = await (await generate([json(bad), json(bad)])).run.catch((e: CliError) => e);
    const fingerprint = /fingerprint ([0-9a-f]{16})/.exec((first as CliError).message)?.[1];
    expect(fingerprint).toBeDefined();
    const config = fixtureConfig(
      "public",
      {},
      {
        scan: {
          allow: [
            {
              target: "demo",
              path: "CARD.md",
              rule: "builtin:aws-access-key-id",
              fingerprint: fingerprint ?? "",
              reason: "Documentation example key",
            },
          ],
        },
      },
    );
    const { run, model } = await generate([json(bad)], { config });
    expect((await run).attempts).toBe(1);
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});

describe("summary-only schema refinements (criterion 6)", () => {
  it("fails without modules", async () => {
    const { modules: _, ...card } = validSummaryOnlyCard();
    const { run } = await generate([json(card), json(card)], { tier: "summary-only" });
    await expect(run).rejects.toThrow(/schema check[\s\S]*modules: /);
  });

  it("fails with 2 challenges", async () => {
    const card = validSummaryOnlyCard();
    const two = { ...card, challengesAndDecisions: card.challengesAndDecisions.slice(0, 2) };
    const { run } = await generate([json(two), json(two)], { tier: "summary-only" });
    await expect(run).rejects.toThrow(/challengesAndDecisions: /);
  });

  it("fails with a short architecture and unquantified metrics", async () => {
    const card = {
      ...validSummaryOnlyCard(),
      architecture: "Too short.",
      metricsAndFacts: [{ label: "Style", value: "clean" }],
    };
    const { run } = await generate([json(card), json(card)], { tier: "summary-only" });
    const error = (await run.catch((e: CliError) => e)) as CliError;
    expect(error.message).toContain("architecture: must be 300 to 900 words, got 2");
    expect(error.message).toContain("metricsAndFacts: must be quantified");
  });

  it("the public schema accepts a card without modules", async () => {
    const { modules: _, ...card } = validSummaryOnlyCard();
    const { run } = await generate([json({ ...card, architecture: "Short." })]);
    expect((await run).attempts).toBe(1);
  });
});
