// `askfolio card check` (docs/07 §2.10, docs/04 §6.3, §6.7): missing and stale cards
// (each input of §6.7 named), invalid JSON, schema errors alone, several errors of several steps
// in one run, a scan finding with its suggested allow entry, a finding in the rendered card
// (exit 5), a passing card with its preview; no lock taken, a refusal while the lock is held,
// parallel checks; the `--json` document of §2.10.
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CARD_PROMPT_VERSIONS, cardProvenanceLine } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { CardFacts } from "../../../src/cards/inputs.js";
import { renderCard } from "../../../src/cards/render.js";
import type { CardJson } from "../../../src/cards/schema.js";
import { loadConfig } from "../../../src/config-file.js";
import { Output } from "../../../src/output.js";
import { fingerprintOf } from "../../../src/scan/index.js";
import { workspacePaths } from "../../../src/workspace.js";
import { commitFiles, git } from "../../helpers.js";
import { FAKE } from "../../scan/fixture.js";
import {
  COMMIT_DATES,
  DEEP_NUMBER,
  IDS,
  type Id,
  localWorkspace,
  passingCard,
  readJson,
  TIERS,
  type Workspace,
  whileBusy,
  writeCard,
} from "./fixture.js";

const ErrorShape = z.strictObject({ code: z.string(), message: z.string() });

const CheckErrorShape = z.strictObject({
  step: z.enum([
    "stale",
    "missing",
    "json",
    "schema",
    "code",
    "url",
    "evidence",
    "number",
    "scan",
    "card-scan",
    "size",
  ]),
  field: z.string().nullable(),
  message: z.string(),
  rule: z.string().optional(),
  fingerprint: z.string().optional(),
  preview: z.string().optional(),
  allow: z
    .strictObject({
      target: z.string(),
      path: z.literal("CARD.md"),
      rule: z.string(),
      fingerprint: z.string(),
      reason: z.literal("<why>"),
    })
    .optional(),
});

const CardEntryShape = z.strictObject({
  id: z.string(),
  tier: z.enum(["public", "private", "summary-only"]),
  cardPromptVersion: z.string(),
  status: z.enum(["passed", "failed", "missing", "stale"]),
  card: z.string(),
  errorCount: z.number().int(),
  errors: z.array(CheckErrorShape).max(50),
  warnings: z.array(z.object({ field: z.string(), message: z.string() }).loose()),
  preview: z.string().nullable(),
  chars: z.number().int().nonnegative().nullable(),
  estimatedTokens: z.number().int().nonnegative().nullable(),
});

/** The `--json` document of docs/07 §2.10 (with the error member of §1.1 when it failed). */
const CheckDocument = z.strictObject({
  passed: z.boolean(),
  cards: z.array(CardEntryShape),
  error: ErrorShape.optional(),
});
type CardEntry = z.infer<typeof CardEntryShape>;

async function check(
  fx: Workspace,
  ids: readonly string[],
): Promise<{ code: number; document: z.infer<typeof CheckDocument>; stderr: string }> {
  const result = await fx.run(["--json", "card", "check", ...ids]);
  return {
    code: result.code,
    document: CheckDocument.parse(JSON.parse(result.stdout)),
    stderr: result.stderr,
  };
}

async function prepared(...ids: Id[]): Promise<Workspace> {
  const fx = await localWorkspace();
  const result = await fx.run(["card", "prepare", ...ids]);
  if (result.code !== 0) throw new Error(`prepare failed: ${result.stderr}`);
  return fx;
}

function only(document: z.infer<typeof CheckDocument>): CardEntry {
  expect(document.cards).toHaveLength(1);
  const entry = document.cards[0];
  if (entry === undefined) throw new Error("no card");
  return entry;
}

const PROJECT = "demo-public" as const;

describe("card check: missing and stale cards (docs/04 §6.7)", () => {
  test("a project never prepared is card_missing, and gets no directory", async () => {
    const fx = await localWorkspace();
    const { code, document } = await check(fx, [PROJECT]);
    expect(code).toBe(6);
    expect(document.error?.code).toBe("card_missing");
    expect(only(document)).toMatchObject({
      status: "missing",
      card: ".askfolio/cards/demo-public/card.json",
      errorCount: 1,
      errors: [
        {
          step: "missing",
          field: null,
          message: "demo-public is not prepared; run: askfolio card prepare demo-public",
        },
      ],
      preview: null,
    });
    expect(existsSync(fx.prepared(PROJECT))).toBe(false);
  });

  test("a prepared directory without card.json is card_missing, written to check.json", async () => {
    const fx = await prepared(PROJECT);
    const { code, document } = await check(fx, [PROJECT]);
    expect(code).toBe(6);
    const entry = only(document);
    expect(entry.errors).toEqual([
      {
        step: "missing",
        field: null,
        message:
          "no card at .askfolio/cards/demo-public/card.json; write it following .askfolio/cards/demo-public/instructions.md, then run: askfolio card check demo-public",
      },
    ]);
    expect(await readJson(fx.prepared(PROJECT, "check.json"))).toEqual(entry);
  });

  const STALE: readonly {
    readonly name: string;
    readonly change: (fx: Workspace) => Promise<void>;
    readonly detail: string | RegExp;
  }[] = [
    {
      name: "the commit (project update)",
      change: async (fx) => {
        await commitFiles(
          fx.repos[PROJECT],
          { "src/extra.ts": "export const extra = 1;\n" },
          COMMIT_DATES,
        );
        expect((await fx.run(["project", "update", PROJECT])).code).toBe(0);
      },
      detail: /^commit [0-9a-f]{10} → [0-9a-f]{10}$/,
    },
    {
      name: "the ref in askfolio.yaml",
      change: async (fx) => {
        await git({ cwd: fx.repos[PROJECT], env: COMMIT_DATES }, "tag", "v1");
        await fx.config({ publicRef: "v1" });
      },
      detail: "ref main → v1 in askfolio.yaml",
    },
    {
      name: "the tier",
      change: (fx) => fx.config({ publicTier: "private" }),
      detail: "tier public → private",
    },
    {
      name: "the filters",
      change: (fx) => fx.config({ publicExclude: ["private-notes/**", "notes.txt"] }),
      detail: "filters or limits changed",
    },
    {
      name: "the limits",
      change: (fx) => fx.config({ maxFileBytes: 400_000 }),
      detail: "filters or limits changed",
    },
    {
      name: "the title",
      change: (fx) => fx.config({ publicTitle: "Another title" }),
      detail: "title changed",
    },
    {
      name: "the hints",
      change: (fx) => fx.config({ publicHints: ["TypeScript"] }),
      detail: "hints, card overrides or owner name changed",
    },
    {
      name: "the card overrides",
      change: (fx) => fx.config({ publicFacts: ["Used by 4 teams"] }),
      detail: "hints, card overrides or owner name changed",
    },
    {
      name: "the owner name",
      change: (fx) => fx.config({ ownerName: "Jane Q. Doe" }),
      detail: "hints, card overrides or owner name changed",
    },
    {
      name: "the card prompt (a directory prepared under another prompt version)",
      change: async (fx) => {
        const path = fx.prepared(PROJECT, "prepare.json");
        const prepare = await readJson<Record<string, unknown>>(path);
        await writeFile(path, JSON.stringify({ ...prepare, cardPromptVersion: "card-public@1" }));
      },
      detail: "card prompt card-public@1 → card-public@5",
    },
    {
      name: "a modified file under files/",
      change: (fx) => writeFile(fx.prepared(PROJECT, "files", "notes.txt"), "Edited.\n"),
      detail: "files/ was modified",
    },
    {
      name: "a file added under files/",
      change: (fx) => writeFile(fx.prepared(PROJECT, "files", "added.md"), "# Added\n"),
      detail: "files/ was modified",
    },
  ];

  for (const { name, change, detail } of STALE) {
    test(`card_stale names ${name}`, async () => {
      const fx = await prepared(PROJECT);
      await writeCard(fx, PROJECT, passingCard(PROJECT));
      expect((await check(fx, [PROJECT])).code).toBe(0);
      await change(fx);
      const { code, document } = await check(fx, [PROJECT]);
      expect(code).toBe(6);
      expect(document.error?.code).toBe("card_stale");
      const entry = only(document);
      expect(entry.status).toBe("stale");
      expect(entry.preview).toBeNull();
      expect(entry.errors).toHaveLength(1);
      const error = entry.errors[0];
      expect(error).toMatchObject({ step: "stale", field: null });
      const match =
        /^the project changed since askfolio card prepare \((.*)\); run: askfolio card prepare demo-public, update card\.json \(the previous one is previous-card\.json\), then askfolio card check demo-public$/.exec(
          error?.message ?? "",
        );
      expect(match?.[1]).toMatch(detail);
      // A stale card has no preview any more.
      expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(false);
    });
  }

  test("a project built at an older commit and prepared after project update is current", async () => {
    const fx = await localWorkspace();
    expect((await fx.run(["build", "--no-cards"])).code).toBe(0);
    await commitFiles(
      fx.repos[PROJECT],
      { "src/extra.ts": "export const extra = 1;\n" },
      COMMIT_DATES,
    );
    expect((await fx.run(["project", "update", PROJECT])).code).toBe(0);
    expect((await fx.run(["card", "prepare", PROJECT])).code).toBe(0);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await check(fx, [PROJECT])).code).toBe(0);
  });

  test("the lock's filesHash is never compared: built at the same commit, or by a CLI whose filters gave other files", async () => {
    const fx = await localWorkspace();
    expect((await fx.run(["build", "--no-cards"])).code).toBe(0);
    expect((await fx.run(["card", "prepare", PROJECT])).code).toBe(0);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await check(fx, [PROJECT])).code).toBe(0);
    // Another CLI built other files at the same filesKey: the lock's filesHash differs.
    const lockPath = fx.state("lock.json");
    const lock = await readJson<{ projects: Record<string, { filesHash: string }> }>(lockPath);
    const entry = lock.projects[PROJECT];
    if (entry === undefined) throw new Error("no lock entry");
    entry.filesHash = "f".repeat(64);
    await writeFile(lockPath, JSON.stringify(lock, null, 2));
    const { code, document } = await check(fx, [PROJECT]);
    expect(code, JSON.stringify(document)).toBe(0);
  });
});

describe("card check: the build's checks, every error reported (docs/04 §6.3)", () => {
  test("card.json that is not JSON fails the json step, without quoting it", async () => {
    const fx = await prepared(PROJECT);
    await writeCard(fx, PROJECT, `{ "oneLiner": "${FAKE["openai-key"]}" `);
    const { code, document } = await check(fx, [PROJECT]);
    expect(code).toBe(6);
    expect(document.error?.code).toBe("card_invalid");
    const entry = only(document);
    expect(entry.status).toBe("failed");
    expect(entry.errors).toHaveLength(1);
    expect(entry.errors[0]).toMatchObject({ step: "json", field: "card" });
    expect(entry.errors[0]?.message).toMatch(/^card\.json is not valid JSON/);
    expect(JSON.stringify(document)).not.toContain(FAKE["openai-key"]);
    await writeCard(fx, PROJECT, "[]");
    expect(only((await check(fx, [PROJECT])).document).errors[0]?.message).toBe(
      "card.json is not a JSON object",
    );
  });

  test("schema errors are reported alone", async () => {
    const fx = await prepared(PROJECT);
    const { whatItIs: _whatItIs, ...card } = passingCard(PROJECT);
    await writeCard(fx, PROJECT, {
      ...card,
      architecture: "```\ncode\n```",
      links: [{ label: "Unknown", url: "https://unknown.example.org" }],
      extra: true,
    } as unknown as CardJson);
    const { code, document } = await check(fx, [PROJECT]);
    expect(code).toBe(6);
    const entry = only(document);
    expect(entry.errors.map((error) => error.step)).toEqual(["schema", "schema"]);
    expect(entry.errors.map((error) => error.field).sort()).toEqual(["card", "whatItIs"]);
    expect(entry.errorCount).toBe(2);
  });

  test("several errors of several steps in one run, each with its field", async () => {
    const fx = await prepared(PROJECT);
    const email = ["someone", "@", "askfolio-fixture.dev"].join("");
    const base = passingCard(PROJECT);
    await writeCard(fx, PROJECT, {
      ...base,
      roleAndContext: `Sole author; reach them at ${email}.`,
      architecture: "The parser calls `splitLinesIntoParagraphsAndRenderThemAsHtml()` first.",
      links: [...base.links, { label: "Blog", url: "https://blog.example.org/post" }],
      evidence: [{ claim: "Parsing.", paths: ["src/missing.ts"] }],
      metricsAndFacts: [{ label: "Users", value: "987654 users" }],
    });
    const result = await fx.run(["--json", "card", "check", PROJECT]);
    expect(result.code).toBe(6);
    const entry = only(CheckDocument.parse(JSON.parse(result.stdout)));
    expect(entry.errors.map((error) => [error.step, error.field])).toEqual([
      ["code", "architecture"],
      ["url", "links[2].url"],
      ["evidence", "evidence[0].paths[0]"],
      ["number", "metricsAndFacts[0].value"],
      ["scan", "roleAndContext"],
    ]);
    expect(entry.errorCount).toBe(5);
    const scan = entry.errors[4];
    const fingerprint = fingerprintOf(email);
    expect(scan).toEqual({
      step: "scan",
      field: "roleAndContext",
      message: `builtin:email ${fingerprint} some…`,
      rule: "builtin:email",
      fingerprint,
      preview: "some…",
      allow: {
        target: PROJECT,
        path: "CARD.md",
        rule: "builtin:email",
        fingerprint,
        reason: "<why>",
      },
    });
    expect(result.stdout).not.toContain(email);
    expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(false);

    const human = await fx.run(["card", "check", PROJECT]);
    expect(human.code).toBe(6);
    expect(human.stdout).toContain("✖ demo-public   card.json failed 5 checks (card-public@5)");
    expect(human.stdout).toContain("    code      architecture: contains an inline code span");
    expect(human.stdout).toContain(
      `    scan      roleAndContext: builtin:email  ${fingerprint}  some…\n`,
    );
    expect(human.stdout).toContain(
      "  To accept a false positive, add to askfolio.yaml under scan.allow:",
    );
    expect(human.stdout).toContain(
      `    - { target: demo-public, path: CARD.md, rule: "builtin:email", fingerprint: ${fingerprint}, reason: "<why>" }`,
    );
    expect(human.stdout).toContain(
      "  Fix .askfolio/cards/demo-public/card.json, then run: askfolio card check demo-public",
    );
    expect(human.stdout + human.stderr).not.toContain(email);
  });

  test("the suggested allow entry accepts the finding: the card entries of scan.allow apply", async () => {
    const fx = await prepared(PROJECT);
    const email = ["someone", "@", "askfolio-fixture.dev"].join("");
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      roleAndContext: `Sole author; reach them at ${email}.`,
    });
    expect((await check(fx, [PROJECT])).code).toBe(6);
    await fx.config({
      allow: [
        `    - { target: demo-public, path: CARD.md, rule: "builtin:email", fingerprint: ${fingerprintOf(email)}, reason: "a fixture address" }`,
      ],
    });
    const { code, document } = await check(fx, [PROJECT]);
    expect(code, JSON.stringify(document)).toBe(0);
  });

  test("numbers may come from any prepared file, a deep one included", async () => {
    const fx = await prepared(PROJECT);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      metricsAndFacts: [{ label: "Archive", value: `${DEEP_NUMBER} notes` }],
    });
    expect((await check(fx, [PROJECT])).code).toBe(0);
  });

  test("a finding in the rendered card fails with exit 5 (secrets_found)", async () => {
    const fx = await localWorkspace({
      publicFacts: [`Contact: ${["someone", "@", "askfolio-fixture.dev"].join("")}`],
    });
    expect((await fx.run(["card", "prepare", PROJECT])).code).toBe(0);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const { code, document } = await check(fx, [PROJECT]);
    expect(code).toBe(5);
    expect(document.error?.code).toBe("secrets_found");
    const entry = only(document);
    expect(entry.status).toBe("failed");
    expect(entry.errors).toHaveLength(1);
    expect(entry.errors[0]).toMatchObject({
      step: "card-scan",
      field: "CARD.md",
      rule: "builtin:email",
      allow: { target: PROJECT, path: "CARD.md", rule: "builtin:email" },
    });
    expect(entry.errors[0]?.message).toMatch(/^line \d+: builtin:email [0-9a-f]{16} some…$/);
    expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(false);
    // card check writes no scan report: only check.json.
    expect(existsSync(fx.state("reports", "demo-public.card.secrets.json"))).toBe(false);
  });

  test("a token in a URL query is never repeated: the url error shows scheme, host and path", async () => {
    const fx = await prepared(PROJECT);
    const token = FAKE["openai-key"];
    const base = passingCard(PROJECT);
    await writeCard(fx, PROJECT, {
      ...base,
      links: [
        ...base.links,
        { label: "Guide", url: `https://docs.example.dev/guide?token=${token}#top` },
        { label: "Notes", url: "https://user:pass@notes.example.org/a/b?ref=card#part" },
      ],
      evidence: [{ claim: "A path.", paths: [`src/${token}.ts`] }],
    });
    const json = await fx.run(["--json", "card", "check", PROJECT]);
    expect(json.code).toBe(6);
    const entry = only(CheckDocument.parse(JSON.parse(json.stdout)));
    expect(entry.errors.map((error) => [error.step, error.field])).toEqual([
      ["url", "links[2].url"],
      ["url", "links[3].url"],
      ["evidence", "evidence[0].paths[0]"],
      ["scan", "links[2].url"],
      ["scan", "evidence[0].paths[0]"],
    ]);
    // A field that matched a scan rule is not quoted at all; another URL loses its user
    // information, query and fragment.
    expect(entry.errors[0]?.message).toBe(
      'URL "[not shown: the field matches a scan rule]" appears in neither the README, a manifest nor card.links',
    );
    expect(entry.errors[1]?.message).toBe(
      'URL "https://notes.example.org/a/b" appears in neither the README, a manifest nor card.links',
    );
    expect(entry.errors[2]?.message).toBe(
      '"[not shown: the field matches a scan rule]" is not a path of the filtered tree',
    );
    const human = await fx.run(["card", "check", PROJECT]);
    const checkJson = await readFile(fx.prepared(PROJECT, "check.json"), "utf8");
    for (const text of [json.stdout, json.stderr, human.stdout, human.stderr, checkJson]) {
      expect(text.includes(token)).toBe(false);
      expect(text).not.toContain("token=");
      expect(text).not.toContain("user:pass");
    }
  });

  test("an injection phrase is a warning, never an error", async () => {
    const fx = await prepared(PROJECT);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      roleAndContext: `Sole author. ${FAKE["injection-phrase"]} is quoted in the docs.`,
    });
    const { code, document } = await check(fx, [PROJECT]);
    expect(code).toBe(0);
    expect(only(document).warnings).toEqual([
      expect.objectContaining({
        step: "scan",
        field: "roleAndContext",
        rule: "builtin:injection-phrase",
      }),
    ]);
  });
});

describe("card check: a passing card (docs/07 §2.10)", () => {
  test("every tier passes with its preview, the CARD.md the build would render", async () => {
    const fx = await prepared(...IDS);
    for (const id of IDS) await writeCard(fx, id, passingCard(id));
    const result = await fx.run(["--json", "card", "check", "--all"]);
    expect(result.code, result.stdout).toBe(0);
    const document = CheckDocument.parse(JSON.parse(result.stdout));
    expect(document.passed).toBe(true);
    const { config } = await loadConfig(workspacePaths(fx.ws), {
      env: fx.env,
      output: new Output({
        json: false,
        verbose: false,
        stdout: { write() {} },
        stderr: { write() {} },
      }),
    });
    for (const [index, id] of IDS.entries()) {
      const tier = TIERS[id];
      const entry = document.cards[index];
      const preview = await readFile(fx.prepared(id, "CARD.preview.md"), "utf8");
      const chars = Array.from(preview).length;
      expect(entry).toEqual({
        id,
        tier,
        cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
        status: "passed",
        card: `.askfolio/cards/${id}/card.json`,
        errorCount: 0,
        errors: [],
        warnings: [],
        preview: `.askfolio/cards/${id}/CARD.preview.md`,
        // The size of the rendered card: characters and their quarter, rounded to the hundred.
        chars,
        estimatedTokens: Math.round(chars / 400) * 100,
      });
      expect(await readJson(fx.prepared(id, "check.json"))).toEqual(entry);
      const project = config.projects.find((candidate) => candidate.id === id);
      if (project === undefined) throw new Error("no project");
      const input = await readJson<{ facts: CardFacts }>(fx.prepared(id, "input.json"));
      expect(preview).toBe(
        renderCard({
          card: passingCard(id),
          project,
          facts: input.facts,
          cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
        }),
      );
      expect(preview.split("\n")[2]).toBe(
        cardProvenanceLine({
          cardSource: "local",
          cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
          tier,
        }),
      );
    }
    const human = await fx.run(["card", "check", PROJECT]);
    const size = document.cards[0];
    expect(human.stdout).toBe(
      `✔ demo-public   passed (card-public@5); review .askfolio/cards/demo-public/CARD.preview.md\n    card: ${size?.chars} characters (about ${size?.estimatedTokens} tokens)\n`,
    );
    // A card that fails again loses its preview.
    await writeCard(fx, PROJECT, "{}");
    expect((await check(fx, [PROJECT])).code).toBe(6);
    expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(false);
  });

  test("a UTF-8 byte order mark before the JSON is ignored", async () => {
    const fx = await prepared(PROJECT);
    await writeCard(fx, PROJECT, `﻿${JSON.stringify(passingCard(PROJECT))}`);
    expect((await check(fx, [PROJECT])).code).toBe(0);
  });

  test("--all reports every card: one missing fails the run with exit 6", async () => {
    const fx = await prepared(PROJECT, "demo-private");
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const { code, document } = await check(fx, ["--all"]);
    expect(code).toBe(6);
    expect(document.passed).toBe(false);
    expect(document.cards.map((card) => [card.id, card.status])).toEqual([
      ["demo-public", "passed"],
      ["demo-private", "missing"],
      ["demo-summary", "missing"],
    ]);
  });

  test("usage and an unknown id", async () => {
    const fx = await prepared(PROJECT);
    expect((await fx.run(["card", "check"])).code).toBe(2);
    expect((await fx.run(["card", "check", PROJECT, "--all"])).code).toBe(2);
    const unknown = await fx.run(["--json", "card", "check", "nope"]);
    expect(unknown.code).toBe(3);
    expect(JSON.parse(unknown.stdout).error.code).toBe("invalid_config");
    await writeFile(join(fx.ws, "askfolio.yaml"), "version: 2\n");
    expect((await fx.run(["card", "check", PROJECT])).code).toBe(3);
  });
});

describe("card check: no lock, refused while the lock is held (docs/07 §2.10)", () => {
  test("exit 12 while another process holds .askfolio/.busy; nothing is written", async () => {
    const fx = await prepared(PROJECT);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const result = await whileBusy(fx, () => fx.run(["--json", "card", "check", PROJECT]));
    expect(result.code).toBe(12);
    expect(JSON.parse(result.stdout).error.code).toBe("workspace_busy");
    expect(existsSync(fx.prepared(PROJECT, "check.json"))).toBe(false);
    // The lock left by the stopped process does not count.
    expect((await check(fx, [PROJECT])).code).toBe(0);
  });

  test("two checks of different cards run at the same time and take no lock", async () => {
    const fx = await prepared(PROJECT, "demo-private");
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    await rm(fx.state(".busy"), { force: true });
    const [a, b] = await Promise.all([
      fx.run(["card", "check", PROJECT]),
      fx.run(["card", "check", "demo-private"]),
    ]);
    expect([a.code, b.code], a.stderr + b.stderr).toEqual([0, 0]);
    expect(existsSync(fx.state(".busy"))).toBe(false);
    expect(existsSync(fx.prepared(PROJECT, "CARD.preview.md"))).toBe(true);
    expect(existsSync(fx.prepared("demo-private", "CARD.preview.md"))).toBe(true);
  });

  test("needs no ASKFOLIO_LLM_* variable", async () => {
    const fx = await prepared(PROJECT);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const env = { ...fx.env, ASKFOLIO_LLM_BASE_URL: "not a url" };
    expect((await fx.run(["card", "check", PROJECT], { env })).code).toBe(0);
  });
});
