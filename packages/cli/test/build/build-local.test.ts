// `askfolio build --cards local` (task 32; docs/07 §2.5, docs/04 §6.6, §6.7): cards taken from the
// prepared `card.json`, checked against the build's own filtered set and rendered with the local
// provenance line; refused when missing or stale, never written through the API; the writer
// recorded in `lock.json` decides whether a card is current; `ASKFOLIO_LLM_API_KEY` is needed only
// for a card written through the API. The workspace of the `card prepare` and `card check` tests,
// with a card model injected that counts its creation and fails the test when it is called where
// no call may happen. Everything lives under os.tmpdir(); no test reaches a provider.
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  cardProvenanceLine,
  LOCAL_AGENT_CARD_MODEL,
  type LockFile,
  type ProjectMeta,
} from "@askfolio/shared";
import { treeHash, validateSnapshot, walk } from "@askfolio/shared/node";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import type { CardJson } from "../../src/cards/schema.js";
import type { RunServices } from "../../src/main.js";
import { mockModel, validCard } from "../cards/fixture.js";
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
import { FAKE } from "../scan/fixture.js";

const KEY = {
  ASKFOLIO_LLM_API_KEY: "test-key-not-a-secret",
  ASKFOLIO_LLM_MODEL: "mock-card-model",
};
/** The card model of the API cards these tests write, without the key. */
const MODEL = { ASKFOLIO_LLM_MODEL: "mock-card-model" };
const PROJECT = "demo-public" as const;

/** A card the API writer accepts for the fixture (its numbers are in the sampled README). */
function apiCard(): CardJson {
  return {
    ...validCard(),
    oneLiner: "A card written through the API.",
    metricsAndFacts: [{ label: "Throughput", value: "120 requests per second" }],
  };
}

/** The injected card model: how often it was created, and the calls it answered. */
type Models = { services: RunServices; created: () => number; calls: () => number };

function models(answers: readonly string[] = []): Models {
  let created = 0;
  let model: MockLanguageModelV4 | undefined;
  return {
    services: {
      createModel: () => {
        created += 1;
        model ??= mockModel(answers);
        return model;
      },
      sleep: async () => {},
    },
    created: () => created,
    calls: () => model?.doGenerateCalls.length ?? 0,
  };
}

/** Runs the CLI with `env` added to the fixture's environment (which has no `ASKFOLIO_*`). */
function run(
  fx: Workspace,
  argv: string[],
  m: Models,
  env: Record<string, string> = {},
): Promise<CliRun> {
  return cli(argv, {
    cwd: fx.ws,
    env: { ...fx.env, ...env },
    now: new Date(),
    services: m.services,
  });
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
  m: Models,
  env: Record<string, string> = {},
): Promise<{ code: number; document: BuildDocument; stderr: string }> {
  const result = await run(fx, ["--json", "build", ...argv], m, env);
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

/** A workspace whose three cards were written by a local agent and built with `--cards local`. */
async function builtLocally(): Promise<Workspace> {
  const fx = await localWorkspace();
  await preparedWithCards(fx, IDS);
  const m = models();
  const result = await run(fx, ["build", "--cards", "local"], m);
  expect(result.code, result.stderr).toBe(0);
  expect([m.created(), m.calls()]).toEqual([0, 0]);
  return fx;
}

function localLine(id: Id): string {
  return cardProvenanceLine({
    cardSource: "local",
    cardModel: LOCAL_AGENT_CARD_MODEL,
    cardPromptVersion: `card-${TIERS[id]}@2`,
    tier: TIERS[id],
  });
}

describe("build --cards local: cards written by a local agent (docs/04 §6.7)", () => {
  test("a local build of each tier: no model, no key, local provenance everywhere, rule 8", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, IDS);
    // card check renders the card the build will write.
    expect((await fx.run(["card", "check", "--all"])).code).toBe(0);
    const m = models();
    const result = await run(fx, ["build", "--cards", "local"], m);
    expect(result.code, result.stderr).toBe(0);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
    expect(result.stdout).toMatch(/^demo-public {4}files ✔ .* {3}card ✔ local \(card-public@2\)$/m);
    expect(result.stdout).toMatch(
      /^demo-private {3}files ✔ .* {3}card ✔ local \(card-private@2\)$/m,
    );
    expect(result.stdout).toMatch(
      /^demo-summary {3}files ✔ \(dropped, summary-only\) {3}card ✔ local \(card-summary-only@2\)$/m,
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
      expect([meta.cardSource, meta.cardModel]).toEqual(["local", "local-agent"]);
      expect(lock.projects[id]).toMatchObject({
        cardSource: "local",
        cardModel: "local-agent",
        cardPending: false,
      });
      const record = await readJson<Record<string, unknown>>(
        fx.state("reports", `${id}.card.json`),
      );
      expect(record).toMatchObject({
        id,
        cardKey: lock.projects[id]?.cardKey,
        cardSource: "local",
        cardModel: "local-agent",
        card: passingCard(id),
      });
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
    const { code, document } = await buildJson(fx, ["--cards", "local"], models());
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

  test("a later build reuses the local cards: default mode without a key, an invalid key, or --cards local", async () => {
    const fx = await builtLocally();
    const lock = await readFile(fx.state("lock.json"), "utf8");
    for (const [argv, env] of [
      [[], {}],
      [[], { ASKFOLIO_LLM_API_KEY: "invalid" }],
      [["--cards", "local"], {}],
      [["--cards", "api"], {}],
    ] as const) {
      const m = models();
      const { code, document } = await buildJson(fx, [...argv], m, env);
      expect(code, JSON.stringify(document)).toBe(0);
      expect([m.created(), m.calls()]).toEqual([0, 0]);
      expect(document.projects.map((project) => [project.status, project.cardSource])).toEqual(
        IDS.map(() => ["reused", "local"]),
      );
      expect(document.notes).toEqual([]);
      expect(await readFile(fx.state("lock.json"), "utf8")).toBe(lock);
    }
  });

  test("--cards local keeps a current API card, and takes a prepared card that differs from it", async () => {
    const fx = await localWorkspace();
    const api = models([JSON.stringify(apiCard())]);
    expect((await run(fx, ["build", "--project", PROJECT], api, KEY)).code).toBe(0);
    expect([api.created(), api.calls()]).toEqual([1, 1]);
    expect((await metaOf(fx, PROJECT)).cardSource).toBe("api");

    // The card model is part of an API card's key, so --cards local reads it too (docs/07 §1.3):
    // under another model the API card is due, and with --cards local it needs a local card.
    const other = await buildJson(fx, ["--cards", "local", "--project", PROJECT], models());
    expect(other.code).toBe(6);
    expect(other.document.projects[0]?.error?.code).toBe("card_missing");

    // Not prepared, or prepared without card.json: the API card is kept, no note.
    for (const prepare of [false, true]) {
      if (prepare) expect((await fx.run(["card", "prepare", PROJECT])).code).toBe(0);
      const m = models();
      const { code, document } = await buildJson(
        fx,
        ["--cards", "local", "--project", PROJECT],
        m,
        MODEL,
      );
      expect(code).toBe(0);
      expect([m.created(), m.calls()]).toEqual([0, 0]);
      expect(document.projects).toEqual([
        {
          id: PROJECT,
          status: "reused",
          filesRebuilt: false,
          cardRebuilt: false,
          cardSource: "api",
        },
      ]);
      expect(document.notes).toEqual([]);
    }

    // A current prepared card that differs from the API card's record is taken.
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const m = models();
    const result = await run(fx, ["build", "--cards", "local", "--project", PROJECT], m, MODEL);
    expect(result.code, result.stderr).toBe(0);
    expect(m.created()).toBe(0);
    expect(result.stdout).toMatch(
      /^demo-public {3}files · unchanged {3}card ✔ local \(card-public@2\)$/m,
    );
    expect((await cardText(fx, PROJECT)).split("\n")[2]).toBe(localLine(PROJECT));
    expect((await lockOf(fx)).projects[PROJECT]?.cardSource).toBe("local");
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
    const m = models();
    const result = await run(fx, ["build", "--cards", "local"], m);
    expect(result.code, result.stderr).toBe(0);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
    expect(result.stdout).toMatch(
      /^demo-public {4}files · unchanged {3}card ✔ local \(card-public@2\)$/m,
    );
    expect(result.stdout).toMatch(/^demo-private +reused$/m);
    expect(result.stdout).toMatch(/^demo-summary +reused$/m);
    expect(result.stdout).toContain("+- Renders one HTML paragraph per line.");
    expect(result.stdout).toContain("1 card changed.");
    expect(await cardText(fx, PROJECT)).not.toBe(before);
    const record = await readJson<{ card: CardJson }>(fx.state("reports", `${PROJECT}.card.json`));
    expect(record.card.highlights[1]).toBe("Renders one HTML paragraph per line.");
    // The same card again: nothing to take.
    const again = await run(fx, ["build", "--cards", "local"], models());
    expect(again.stdout).toMatch(/^demo-public +reused$/m);
    await expectValid(fx);
  });

  test("the snapshot validates with mixed writers", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, ["demo-private", "demo-summary"]);
    expect((await run(fx, ["build", "--cards", "local"], models())).code).toBe(6);
    const api = models([JSON.stringify(apiCard())]);
    const result = await run(fx, ["build"], api, KEY);
    expect(result.code, result.stderr).toBe(0);
    expect(api.calls()).toBe(1);
    expect(result.stdout).toMatch(
      /^demo-public {4}files ✔ .* {3}card ✔ regenerated \(card-public@2\)$/m,
    );
    expect((await metaOf(fx, "demo-public")).cardSource).toBe("api");
    expect((await metaOf(fx, "demo-private")).cardSource).toBe("local");
    expect((await metaOf(fx, "demo-summary")).cardSource).toBe("local");
    await expectValid(fx);
    expect((await lockOf(fx)).configSha256).not.toBe("0".repeat(64));
  });
});

describe("build --cards local: missing, stale and invalid cards (docs/04 §6.7)", () => {
  test("a project never prepared and a prepared one without card.json fail with card_missing; the others build", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, ["demo-summary"]);
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    const m = models();
    const { code, document } = await buildJson(fx, ["--cards", "local"], m);
    expect(code).toBe(6);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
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
      detail: "card prompt card-public@1 → card-public@2",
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
      const m = models();
      const { code, document } = await buildJson(fx, ["--cards", "local", "--project", PROJECT], m);
      expect(code).toBe(6);
      expect([m.created(), m.calls()]).toEqual([0, 0]);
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
    const moved = await buildJson(fx, ["--cards", "local", "--project", PROJECT], models());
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
    const same = await buildJson(fx, ["--cards", "local", "--project", PROJECT], models());
    expect(same.code, JSON.stringify(same.document)).toBe(0);
    expect(same.document.projects[0]).toMatchObject({ status: "built", cardSource: "local" });
    expect((await lockOf(fx)).projects[PROJECT]?.ref).toBe("v1");
  });

  test("a title change after a local build: card_stale, previous directory and lock entry kept; restored, reused", async () => {
    const fx = await builtLocally();
    const dirHash = await treeHash(projectDir(fx, PROJECT));
    const entry = (await lockOf(fx)).projects[PROJECT];
    await fx.config({ publicTitle: "Another title" });
    const m = models();
    const result = await run(fx, ["build", "--cards", "local"], m);
    expect(result.code).toBe(6);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
    expect(result.stdout).toMatch(/^demo-public {4}✖ card_stale$/m);
    expect(result.stderr).toContain(
      "demo-public: the project changed since askfolio card prepare (title changed); run: askfolio card prepare demo-public",
    );
    expect(await treeHash(projectDir(fx, PROJECT))).toBe(dirHash);
    expect((await lockOf(fx)).projects[PROJECT]).toEqual(entry);
    // A default build would write it through the API: without a key, that project fails (exit 2).
    const api = models();
    const { code, document } = await buildJson(fx, [], api);
    expect(code).toBe(2);
    expect([api.created(), api.calls()]).toEqual([0, 0]);
    expect(document.projects[0]?.error?.code).toBe("invalid_request");
    expect(document.projects[0]?.error?.message).toContain("ASKFOLIO_LLM_API_KEY");

    await fx.config();
    const restored = await run(fx, ["build", "--cards", "local"], models());
    expect(restored.code, restored.stderr).toBe(0);
    expect(restored.stdout).toMatch(/^demo-public +reused$/m);
    expect(await treeHash(projectDir(fx, PROJECT))).toBe(dirHash);
  });

  test("a stale prepared card of a project whose card is current is a note; the card is kept", async () => {
    const fx = await builtLocally();
    await writeFile(fx.prepared(PROJECT, "files", "notes.txt"), "Edited.\n");
    const m = models();
    const { code, document } = await buildJson(fx, ["--cards", "local"], m);
    expect(code).toBe(0);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
    expect(document.projects.map((project) => project.status)).toEqual([
      "reused",
      "reused",
      "reused",
    ]);
    expect(document.notes).toEqual([
      "· demo-public: prepared card is stale (files/ was modified); the current card is kept",
    ]);
    const human = await run(fx, ["build", "--cards", "local"], models());
    expect(human.stdout).toMatch(
      /^demo-public +reused\n· demo-public: prepared card is stale \(files\/ was modified\); the current card is kept$/m,
    );
    // The default build does not look at prepared cards.
    expect((await buildJson(fx, [], models())).document.notes).toEqual([]);
  });

  test("--force with --cards local needs a current prepared card for every selected project", async () => {
    const fx = await builtLocally();
    await rm(fx.prepared("demo-private"), { recursive: true, force: true });
    const m = models();
    const { code, document } = await buildJson(fx, ["--force", "--cards", "local"], m);
    expect(code).toBe(6);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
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
    const m = models();
    const { code, document } = await buildJson(fx, ["--cards", "local"], m);
    expect(code).toBe(6);
    expect(m.created()).toBe(0);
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
    const m = models();
    const { code, document, stderr } = await buildJson(fx, ["--cards", "local"], m);
    expect(code).toBe(6);
    expect(m.created()).toBe(0);
    const error = document.projects[0]?.error;
    expect(error).toEqual({
      code: "card_invalid",
      message:
        "card.json failed 2 checks (url links[0].url, evidence evidence[0].paths[0]); fix .askfolio/cards/demo-public/card.json, then run: askfolio card check demo-public",
    });
    expect(`${JSON.stringify(document)}${stderr}`).not.toContain("unknown.example.org");
    await writeCard(fx, PROJECT, "{ not json");
    const broken = await buildJson(fx, ["--cards", "local", "--project", PROJECT], models());
    expect(broken.document.projects[0]?.error?.message).toMatch(
      /^card\.json is not valid JSON.*; fix \.askfolio\/cards\/demo-public\/card\.json, then run: askfolio card check demo-public$/,
    );
  });
});

describe("build: ASKFOLIO_LLM_API_KEY is checked lazily (docs/07 §1.3, §2.5, S95 (n))", () => {
  test("an API build that must write a card without the key fails that project with exit 2 and builds the others", async () => {
    const fx = await localWorkspace();
    await preparedWithCards(fx, ["demo-private", "demo-summary"]);
    // demo-public is never built; demo-private gets a new commit, so its card must be written
    // again; demo-summary's card stays current, and its files stage reruns (a filter change).
    expect((await run(fx, ["build", "--cards", "local"], models())).code).toBe(6);
    await commitFiles(fx.repos["demo-private"], { "src/extra.ts": "export const extra = 1;\n" });
    expect((await fx.run(["project", "update", "demo-private"])).code).toBe(0);
    const api = models();
    const result = await buildJson(fx, [], api);
    expect(result.code).toBe(2);
    expect([api.created(), api.calls()]).toEqual([0, 0]);
    expect(result.document.error?.code).toBe("invalid_request");
    expect(
      result.document.projects.map((project) => [
        project.id,
        project.status,
        project.cardSource,
        project.error?.code ?? null,
      ]),
    ).toEqual([
      ["demo-public", "failed", null, "invalid_request"],
      ["demo-private", "failed", "local", "invalid_request"],
      ["demo-summary", "reused", "local", null],
    ]);
    expect(result.document.projects[0]?.error?.message).toBe(
      "ASKFOLIO_LLM_API_KEY is not set, and the card of demo-public must be written through the API (--cards api); set the variable, or have a local agent write the card: askfolio card prepare demo-public, then askfolio build --cards local",
    );
    expect(result.document.projects[1]?.error?.message).toMatch(
      /^ASKFOLIO_LLM_API_KEY is not set, and the card of demo-private /,
    );
    // The project that built is in the snapshot; the failed ones keep what they had.
    expect((await metaOf(fx, "demo-summary")).cardSource).toBe("local");
    expect(existsSync(projectDir(fx, "demo-public"))).toBe(false);
    await expectValid(fx);
  });

  test("the missing key comes last in the exit priority (docs/07 §2.5)", async () => {
    const fx = await localWorkspace();
    // demo-public: no key for its API card (2); demo-private: a secret in its files (5).
    await commitFiles(fx.repos["demo-private"], {
      "src/config.ts": `export const key = "${FAKE["openai-key"]}";\n`,
    });
    const m = models();
    const result = await buildJson(fx, ["--project", PROJECT, "--project", "demo-private"], m);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
    expect(result.document.projects.map((project) => project.error?.code)).toEqual([
      "invalid_request",
      "secrets_found",
    ]);
    expect(result.code).toBe(5);
  });

  test("criterion 4: build --force without the key fails every project with invalid_request, exit 2, no call", async () => {
    const fx = await builtLocally();
    const m = models();
    const result = await run(fx, ["build", "--force"], m);
    expect(result.code).toBe(2);
    expect([m.created(), m.calls()]).toEqual([0, 0]);
    for (const id of IDS) {
      expect(result.stdout).toMatch(new RegExp(`^${id} +✖ invalid_request$`, "m"));
      expect(result.stderr).toContain(`${id}: ASKFOLIO_LLM_API_KEY is not set`);
    }
    await expectValid(fx);
  });

  test("with the key, an API build creates one model and writes the card", async () => {
    const fx = await localWorkspace();
    const m = models([JSON.stringify(apiCard())]);
    const result = await run(fx, ["build", "--project", PROJECT], m, KEY);
    expect(result.code, result.stderr).toBe(0);
    expect([m.created(), m.calls()]).toEqual([1, 1]);
  });
});

describe("build --cards: usage (docs/07 §2.5)", () => {
  test("--cards with --no-cards, or another writer, is a usage error (exit 2)", async () => {
    const fx = await localWorkspace();
    for (const argv of [
      ["build", "--cards", "local", "--no-cards"],
      ["build", "--cards", "api", "--no-cards"],
      ["build", "--cards", "agent"],
    ]) {
      const m = models();
      const result = await run(fx, ["--json", ...argv], m);
      expect(result.code, argv.join(" ")).toBe(2);
      expect(JSON.parse(result.stdout).error.code).toBe("invalid_request");
      expect(m.created()).toBe(0);
    }
    expect(existsSync(fx.state("snapshot"))).toBe(false);
  });
});
