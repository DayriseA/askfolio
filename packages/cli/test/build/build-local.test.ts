// `askfolio build` and its cards (task 32, task 47; docs/07 §2.5, docs/04 §6.6, §6.7, D23): each
// card it must write is taken from the prepared `card.json`, checked against the build's own
// filtered set and rendered with its provenance line; refused when missing or stale. The build
// makes no model call and reads no `ASKFOLIO_LLM_*` variable. The workspace of the `card prepare`
// and `card check` tests; everything lives under os.tmpdir(), and `fetch` is stubbed to fail the
// test if anything calls it.
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CARD_PROMPT_VERSIONS,
  cardProvenanceLine,
  type LockFile,
  type ProjectMeta,
} from "@askfolio/shared";
import { treeHash, validateSnapshot, walk } from "@askfolio/shared/node";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CardJson } from "../../src/cards/schema.js";
import {
  commitFiles,
  gitAt,
  IDS,
  type Id,
  localWorkspace,
  passingCard,
  readJson,
  SUMMARY_MARKER,
  TIERS,
  type Workspace,
  writeCard,
} from "../cards/local/fixture.js";
import { type CliRun, cli } from "../helpers.js";

const PROJECT = "demo-public" as const;

/** Every `fetch` of a test: none is expected, since the build calls no model. */
let fetches: string[] = [];
beforeEach(() => {
  fetches = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    fetches.push(String(url));
    throw new Error("the build must not call fetch");
  });
});
afterEach(() => {
  expect(fetches).toEqual([]);
  vi.unstubAllGlobals();
});

/** Runs the CLI with `env` added to the fixture's environment (which has no `ASKFOLIO_*`). */
function run(fx: Workspace, argv: string[], env: Record<string, string> = {}): Promise<CliRun> {
  return cli(argv, { cwd: fx.ws, env: { ...fx.env, ...env }, now: new Date() });
}

type BuildDocument = {
  cards: string;
  projects: {
    id: string;
    status: string;
    filesRebuilt: boolean;
    cardRebuilt: boolean;
    cardSource: string | null;
    error?: { code: string; message: string };
  }[];
  cardsChanged: string[];
  notes: string[];
  snapshot: string;
  error?: { code: string; message: string };
};

async function buildJson(
  fx: Workspace,
  argv: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; document: BuildDocument; stderr: string }> {
  const result = await run(fx, ["--json", "build", ...argv], env);
  return {
    code: result.code,
    document: JSON.parse(result.stdout) as BuildDocument,
    stderr: result.stderr,
  };
}

const snapshot = (fx: Workspace, ...rest: string[]) => fx.state("snapshot", ...rest);
const projectDir = (fx: Workspace, id: Id) => snapshot(fx, "projects", id);
const lockOf = (fx: Workspace) => readJson<LockFile>(fx.state("lock.json"));
const metaOf = (fx: Workspace, id: Id) =>
  readJson<ProjectMeta>(join(projectDir(fx, id), "meta.json"));
const cardText = (fx: Workspace, id: Id) => readFile(join(projectDir(fx, id), "CARD.md"), "utf8");

async function expectValid(fx: Workspace): Promise<void> {
  const validation = await validateSnapshot(snapshot(fx), { supportedFormatVersions: [1] });
  expect(validation.ok ? [] : validation.violations).toEqual([]);
}

/** Prepares `ids` and writes a passing card for each. */
async function preparedWithCards(fx: Workspace, ids: readonly Id[]): Promise<void> {
  const result = await fx.run(["card", "prepare", ...ids]);
  expect(result.code, result.stderr).toBe(0);
  for (const id of ids) await writeCard(fx, id, passingCard(id));
}

/** A workspace whose three cards were written by a local agent and built. */
async function builtLocally(): Promise<Workspace> {
  const fx = await localWorkspace();
  await preparedWithCards(fx, IDS);
  const result = await run(fx, ["build"]);
  expect(result.code, result.stderr).toBe(0);
  return fx;
}

function localLine(id: Id): string {
  return cardProvenanceLine({
    cardSource: "local",
    cardPromptVersion: CARD_PROMPT_VERSIONS[TIERS[id]],
    tier: TIERS[id],
  });
}

describe("build: cards written by a local agent (docs/04 §6.7)", () => {
  test("a build of each tier: no model call, no ASKFOLIO_LLM_* variable, provenance everywhere, rule 8", async () => {
    const fx = await localWorkspace();
    expect(Object.keys(fx.env).filter((name) => name.startsWith("ASKFOLIO_"))).toEqual([]);
    await preparedWithCards(fx, IDS);
    // card check renders the card the build will write.
    expect((await fx.run(["card", "check", "--all"])).code).toBe(0);
    const result = await run(fx, ["build"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^demo-public {4}files ✔ .* {3}card ✔ local \(card-public@3\)$/m);
    expect(result.stdout).toMatch(
      /^demo-private {3}files ✔ .* {3}card ✔ local \(card-private@3\)$/m,
    );
    expect(result.stdout).toMatch(
      /^demo-summary {3}files ✔ \(dropped, summary-only\) {3}card ✔ local \(card-summary-only@3\)$/m,
    );
    expect(result.stdout).toContain(
      "3 cards changed. Review them, then run: askfolio push --target <target>",
    );
    await expectValid(fx);

    const lock = await lockOf(fx);
    for (const id of IDS) {
      const card = await cardText(fx, id);
      expect(card.split("\n")[2]).toBe(localLine(id));
      expect(card).toBe(await readFile(fx.prepared(id, "CARD.preview.md"), "utf8"));
      const meta = await metaOf(fx, id);
      expect(meta.cardSource).toBe("local");
      expect(meta).not.toHaveProperty("cardModel");
      expect(lock.projects[id]).toMatchObject({ cardSource: "local", cardPending: false });
      expect(lock.projects[id]).not.toHaveProperty("cardModel");
      const record = await readJson<Record<string, unknown>>(
        fx.state("reports", `${id}.card.json`),
      );
      expect(record).toMatchObject({
        id,
        cardKey: lock.projects[id]?.cardKey,
        cardSource: "local",
        card: passingCard(id),
      });
      expect(record).not.toHaveProperty("cardModel");
    }

    // Rule 8: the summary-only card's directory holds CARD.md and meta.json only; its code is
    // nowhere under snapshot/ or work/, which is empty (the prepared copy stays under cards/).
    expect((await readdir(projectDir(fx, "demo-summary"))).sort()).toEqual([
      "CARD.md",
      "meta.json",
    ]);
    for (const dir of ["snapshot", "work"]) {
      for (const entry of await walk(fx.state(dir))) {
        if (entry.kind !== "file") continue;
        const content = await readFile(entry.absolute);
        expect(content.includes(SUMMARY_MARKER), entry.relative.toString()).toBe(false);
      }
    }
    expect(await readdir(fx.state("work"))).toEqual([]);
    expect(existsSync(fx.prepared("demo-summary", "files", "src", "secret-sauce.ts"))).toBe(true);
  });

  test("--json: the mode, each project's writer and the notes (docs/07 §2.5)", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, IDS);
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(0);
    expect(Object.keys(document)).toEqual([
      "cards",
      "projects",
      "cardsChanged",
      "notes",
      "snapshot",
    ]);
    expect(document.cards).toBe("local");
    expect(document.projects).toEqual(
      IDS.map((id) => ({
        id,
        status: "built",
        filesRebuilt: true,
        cardRebuilt: true,
        cardSource: "local",
      })),
    );
    expect(document.notes).toEqual([]);
  });

  test("a later build reuses the cards, whatever the ASKFOLIO_LLM_* variables hold: it reads none", async () => {
    const fx = await builtLocally();
    const lock = await readFile(fx.state("lock.json"), "utf8");
    const envs: Record<string, string>[] = [
      {},
      { ASKFOLIO_LLM_API_KEY: "invalid" },
      { ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_LLM_TIMEOUT_MS: "soon" },
    ];
    for (const env of envs) {
      const { code, document } = await buildJson(fx, [], env);
      expect(code, JSON.stringify(document)).toBe(0);
      expect(document.projects.map((project) => [project.status, project.cardSource])).toEqual(
        IDS.map(() => ["reused", "local"]),
      );
      expect(document.notes).toEqual([]);
      expect(await readFile(fx.state("lock.json"), "utf8")).toBe(lock);
    }
  });

  test("a card.json fixed after a build replaces the recorded card without --force", async () => {
    const fx = await builtLocally();
    const before = await cardText(fx, PROJECT);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      highlights: [
        "Parses notes without any dependency.",
        "Renders one HTML paragraph per line.",
        "Handles 120 requests per second according to its README.",
      ],
    });
    const result = await run(fx, ["build"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /^demo-public {4}files · unchanged {3}card ✔ local \(card-public@3\)$/m,
    );
    expect(result.stdout).toMatch(/^demo-private +reused$/m);
    expect(result.stdout).toMatch(/^demo-summary +reused$/m);
    expect(result.stdout).toContain("+- Renders one HTML paragraph per line.");
    expect(result.stdout).toContain("1 card changed.");
    expect(await cardText(fx, PROJECT)).not.toBe(before);
    const record = await readJson<{ card: CardJson }>(fx.state("reports", `${PROJECT}.card.json`));
    expect(record.card.highlights[1]).toBe("Renders one HTML paragraph per line.");
    // The same card again: nothing to take.
    const again = await run(fx, ["build"]);
    expect(again.stdout).toMatch(/^demo-public +reused$/m);
    await expectValid(fx);
  });
});

describe("build: missing, stale and invalid cards (docs/04 §6.7)", () => {
  test("a project never prepared and a prepared one without card.json fail with card_missing; the others build", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, ["demo-summary"]);
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(6);
    expect(document.error?.code).toBe("card_missing");
    expect(
      document.projects.map((project) => [project.id, project.status, project.cardSource]),
    ).toEqual([
      ["demo-public", "failed", null],
      ["demo-private", "failed", null],
      ["demo-summary", "built", "local"],
    ]);
    expect(document.projects[0]?.error).toEqual({
      code: "card_missing",
      message: "demo-public is not prepared; run: askfolio card prepare demo-public",
    });
    expect(document.projects[1]?.error).toEqual({
      code: "card_missing",
      message:
        "no card at .askfolio/cards/demo-private/card.json; write it following .askfolio/cards/demo-private/instructions.md, then run: askfolio card check demo-private",
    });

    expect(existsSync(projectDir(fx, "demo-public"))).toBe(false);
    expect(await readdir(fx.state("work"))).toEqual([]);
  });

  const STALE: readonly {
    readonly name: string;
    readonly change: (fx: Workspace) => Promise<void>;
    readonly detail: string | RegExp;
  }[] = [
    {
      name: "the commit (project update)",
      change: async (fx) => {
        await commitFiles(fx.repos[PROJECT], { "src/extra.ts": "export const extra = 1;\n" });
        expect((await fx.run(["project", "update", PROJECT])).code).toBe(0);
      },
      detail: /^commit [0-9a-f]{10} → [0-9a-f]{10}$/,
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
      name: "the card prompt (a directory prepared by an earlier CLI)",
      change: async (fx) => {
        const path = fx.prepared(PROJECT, "prepare.json");
        const prepare = await readJson<Record<string, unknown>>(path);
        await writeFile(path, JSON.stringify({ ...prepare, cardPromptVersion: "card-public@1" }));
      },
      detail: "card prompt card-public@1 → card-public@3",
    },
    {
      name: "a modified file under files/",
      change: (fx) => writeFile(fx.prepared(PROJECT, "files", "notes.txt"), "Edited.\n"),
      detail: "files/ was modified",
    },
  ];

  for (const { name, change, detail } of STALE) {
    test(`card_stale names ${name}, with the commands to run`, async () => {
      const fx = await localWorkspace();
      await preparedWithCards(fx, [PROJECT]);
      await change(fx);
      const lock = await readFile(fx.state("lock.json"), "utf8");
      const { code, document } = await buildJson(fx, ["--project", PROJECT]);
      expect(code).toBe(6);
      expect(document.error?.code).toBe("card_stale");
      const error = document.projects[0]?.error;
      expect(error?.code).toBe("card_stale");
      const match =
        /^the project changed since askfolio card prepare \((.*)\); run: askfolio card prepare demo-public, update card\.json \(the previous one is previous-card\.json\), then askfolio card check demo-public$/.exec(
          error?.message ?? "",
        );
      expect(match?.[1]).toMatch(detail);
      // Nothing of the project was written: no directory, its lock entry as it was.
      expect(existsSync(projectDir(fx, PROJECT))).toBe(false);
      const after = await lockOf(fx);
      expect(after.projects[PROJECT]).toEqual((JSON.parse(lock) as LockFile).projects[PROJECT]);
    });
  }

  test("the build re-pins first: a ref moved to another commit is stale, a ref moved to a tag of the same commit is not", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, [PROJECT]);
    await gitAt(fx.repos[PROJECT], "tag", "v1");
    await commitFiles(fx.repos[PROJECT], { "src/extra.ts": "export const extra = 1;\n" });
    await gitAt(fx.repos[PROJECT], "tag", "v2");
    await fx.config({ publicRef: "v2" });
    const moved = await buildJson(fx, ["--project", PROJECT]);
    expect(moved.code).toBe(6);
    expect(moved.document.projects[0]?.error?.message).toMatch(
      /^the project changed since askfolio card prepare \(commit [0-9a-f]{10} → [0-9a-f]{10}\); /,
    );
    expect(moved.document.notes).toEqual([
      expect.stringMatching(
        /ref changed in askfolio\.yaml \(main → v2\).*\(not recorded: the project failed\)$/,
      ),
    ]);
    // The prepared commit under another name: the card's inputs are those it was written for.
    await fx.config({ publicRef: "v1" });
    const same = await buildJson(fx, ["--project", PROJECT]);
    expect(same.code, JSON.stringify(same.document)).toBe(0);
    expect(same.document.projects[0]).toMatchObject({ status: "built", cardSource: "local" });
    expect((await lockOf(fx)).projects[PROJECT]?.ref).toBe("v1");
  });

  test("a title change after a build: card_stale, previous directory and lock entry kept; restored, reused", async () => {
    const fx = await builtLocally();
    const dirHash = await treeHash(projectDir(fx, PROJECT));
    const entry = (await lockOf(fx)).projects[PROJECT];
    await fx.config({ publicTitle: "Another title" });
    const result = await run(fx, ["build"]);
    expect(result.code).toBe(6);
    expect(result.stdout).toMatch(/^demo-public {4}✖ card_stale$/m);
    expect(result.stderr).toContain(
      "demo-public: the project changed since askfolio card prepare (title changed); run: askfolio card prepare demo-public",
    );
    expect(await treeHash(projectDir(fx, PROJECT))).toBe(dirHash);
    expect((await lockOf(fx)).projects[PROJECT]).toEqual(entry);

    await fx.config();
    const restored = await run(fx, ["build"]);
    expect(restored.code, restored.stderr).toBe(0);
    expect(restored.stdout).toMatch(/^demo-public +reused$/m);
    expect(await treeHash(projectDir(fx, PROJECT))).toBe(dirHash);
  });

  test("a stale prepared card of a project whose card is current is a note; the card is kept", async () => {
    const fx = await builtLocally();
    await writeFile(fx.prepared(PROJECT, "files", "notes.txt"), "Edited.\n");
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(0);
    expect(document.projects.map((project) => project.status)).toEqual([
      "reused",
      "reused",
      "reused",
    ]);
    expect(document.notes).toEqual([
      "· demo-public: prepared card is stale (files/ was modified); the current card is kept",
    ]);
    const human = await run(fx, ["build"]);
    expect(human.stdout).toMatch(
      /^demo-public +reused\n· demo-public: prepared card is stale \(files\/ was modified\); the current card is kept$/m,
    );
    // --no-cards does not look at prepared cards.
    expect((await buildJson(fx, ["--no-cards"])).document.notes).toEqual([]);
  });

  test("--force needs a current prepared card for every selected project", async () => {
    const fx = await builtLocally();
    await rm(fx.prepared("demo-private"), { recursive: true, force: true });
    const { code, document } = await buildJson(fx, ["--force"]);
    expect(code).toBe(6);
    expect(
      document.projects.map((project) => [project.status, project.error?.code ?? null]),
    ).toEqual([
      ["built", null],
      ["failed", "card_missing"],
      ["built", null],
    ]);
    // The failed project keeps its previous directory and its local card.
    expect(document.projects[1]?.cardSource).toBe("local");
  });

  test("a number added to input.json by the agent fails card check and the build alike (review)", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, [PROJECT]);
    const inputPath = fx.prepared(PROJECT, "input.json");
    const input = await readJson<Record<string, unknown>>(inputPath);
    await writeFile(inputPath, `${JSON.stringify({ ...input, note: "4242" }, null, 2)}\n`);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      metricsAndFacts: [{ label: "Widgets", value: "4242 widgets" }],
    });
    const check = await fx.run(["--json", "card", "check", PROJECT]);
    expect(check.code).toBe(6);
    const entry = (
      JSON.parse(check.stdout) as { cards: { errors: { step: string; field: string }[] }[] }
    ).cards[0];
    expect(entry?.errors.map((error) => [error.step, error.field])).toEqual([
      ["number", "metricsAndFacts[0].value"],
    ]);
    const { code, document } = await buildJson(fx, []);
    expect(code).toBe(6);
    expect(document.projects[0]?.error?.message).toMatch(
      /^card\.json failed 1 check \(number metricsAndFacts\[0\]\.value\); /,
    );
  });

  test("a card.json that fails a check is card_invalid, naming steps and fields, never the text", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, [PROJECT]);
    await writeCard(fx, PROJECT, {
      ...passingCard(PROJECT),
      links: [{ label: "Docs", url: "https://unknown.example.org/docs?token=abc123" }],
      evidence: [{ claim: "Somewhere.", paths: ["src/nowhere.ts"] }],
    });
    const { code, document, stderr } = await buildJson(fx, []);
    expect(code).toBe(6);
    const error = document.projects[0]?.error;
    expect(error).toEqual({
      code: "card_invalid",
      message:
        "card.json failed 2 checks (url links[0].url, evidence evidence[0].paths[0]); fix .askfolio/cards/demo-public/card.json, then run: askfolio card check demo-public",
    });
    expect(`${JSON.stringify(document)}${stderr}`).not.toContain("unknown.example.org");
    await writeCard(fx, PROJECT, "{ not json");
    const broken = await buildJson(fx, ["--project", PROJECT]);
    expect(broken.document.projects[0]?.error?.message).toMatch(
      /^card\.json is not valid JSON.*; fix \.askfolio\/cards\/demo-public\/card\.json, then run: askfolio card check demo-public$/,
    );
  });
});

describe("build: usage (docs/07 §2.5, S100 (a))", () => {
  test("--cards, in any form, is an unknown option (exit 2)", async () => {
    const fx = await localWorkspace();
    for (const argv of [
      ["build", "--cards", "local"],
      ["build", "--cards", "api"],
      ["build", "--cards=local", "--no-cards"],
    ]) {
      const result = await run(fx, ["--json", ...argv]);
      expect(result.code, argv.join(" ")).toBe(2);
      const error = JSON.parse(result.stdout).error;
      expect(error.code).toBe("invalid_request");
      expect(error.message).toContain("--cards");
    }
    expect(existsSync(fx.state("snapshot"))).toBe(false);
  });
});
