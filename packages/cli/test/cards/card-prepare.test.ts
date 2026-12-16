// `askfolio card prepare` (docs/07 §2.9, docs/04 §6.7): the prepared directory of each
// tier, byte for byte; the agent's inputs hold no excluded or secret-bearing file; a summary-only
// project's files never reach the snapshot (rule 8); prepare never touches the snapshot; a scan
// finding fails with exit 5 and keeps the previous directory; card.json moves to
// previous-card.json; usage, unknown ids, the workspace lock; project remove deletes the directory.
import { existsSync } from "node:fs";
import { chmod, readdir, readFile, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import {
  CARD_PROMPT_VERSIONS,
  COMMIT_HASH_PATTERN,
  type LockFile,
  SHA256_HEX_PATTERN,
} from "@askfolio/shared";
import { treeHash, walk } from "@askfolio/shared/node";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { computeCardKey, ownerInputsSha256 } from "../../src/cards/card-key.js";
import { CARD_PROMPT_FILES, PROMPTS_DIR } from "../../src/cards/prompts.js";
import { cardJsonSchemaDocument } from "../../src/cards/schema.js";
import { loadConfig } from "../../src/config-file.js";
import { Output } from "../../src/output.js";
import { cliVersion } from "../../src/version.js";
import { workspacePaths } from "../../src/workspace.js";
import { commitFiles, git, repoWith } from "../helpers.js";
import { FAKE } from "../scan/fixture.js";
import {
  COMMIT_DATES,
  cardWorkspace,
  FORBIDDEN,
  IDS,
  passingCard,
  REPO_FILES,
  readJson,
  SUMMARY_MARKER,
  TIERS,
  type Workspace,
  whileBusy,
  writeCard,
} from "./workspace-fixture.js";

const GOLDEN = new URL("./golden/prepared-input.json.golden", import.meta.url);

/** The `--json` document of docs/07 §2.9. */
const PrepareDocument = z.strictObject({
  projects: z.array(
    z.strictObject({
      id: z.string(),
      tier: z.enum(["public", "private", "summary-only"]),
      status: z.enum(["prepared", "failed"]),
      dir: z.string().nullable(),
      cardPromptVersion: z.string(),
      fileCount: z.number().int().nullable(),
      bytes: z.number().int().nullable(),
      previousCard: z.boolean(),
      ownerNotes: z.string().nullable(),
      error: z.strictObject({ code: z.string(), message: z.string() }).optional(),
    }),
  ),
  error: z.strictObject({ code: z.string(), message: z.string() }).optional(),
});

async function filesUnder(dir: string): Promise<string[]> {
  return (await walk(dir))
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.relative.toString("utf8").split("\\").join("/"))
    .sort();
}

describe("card prepare: the prepared directory (docs/04 §6.7)", () => {
  test("each tier gets instructions, schema, input, files and prepare.json, byte for byte", async () => {
    const fx = await cardWorkspace();
    const result = await fx.run(["--json", "card", "prepare", "--all"]);
    expect(result.code, result.stderr).toBe(0);
    const document = PrepareDocument.parse(JSON.parse(result.stdout));
    expect(document.projects.map((project) => [project.id, project.status])).toEqual(
      IDS.map((id) => [id, "prepared"]),
    );
    const lock = await readJson<LockFile>(fx.state("lock.json"));

    for (const id of IDS) {
      const tier = TIERS[id];
      const entry = document.projects.find((project) => project.id === id);
      expect(entry).toMatchObject({
        tier,
        dir: `.askfolio/cards/${id}`,
        cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
        previousCard: false,
      });
      expect((await readdir(fx.prepared(id))).sort()).toEqual([
        "card.schema.json",
        "files",
        "input.json",
        "instructions.md",
        "prepare.json",
      ]);
      // instructions.md is the tier's prompt file, front matter included.
      expect(await readFile(fx.prepared(id, "instructions.md"))).toEqual(
        await readFile(new URL(CARD_PROMPT_FILES[tier], PROMPTS_DIR)),
      );
      expect(await readFile(fx.prepared(id, "card.schema.json"), "utf8")).toBe(
        `${JSON.stringify(cardJsonSchemaDocument(tier), null, 2)}\n`,
      );
      const files = await filesUnder(fx.prepared(id, "files"));
      const input = await readJson<{ tree: string[]; readme: string | null }>(
        fx.prepared(id, "input.json"),
      );
      expect(input.tree).toEqual(files);
      expect(input.readme).toBe("README.md");
      expect(entry?.fileCount).toBe(files.length);

      const prepare = await readJson<Record<string, unknown>>(fx.prepared(id, "prepare.json"));
      const commit = await git({ cwd: fx.repos[id], env: COMMIT_DATES }, "rev-parse", "HEAD");
      const filesHash = await treeHash(fx.prepared(id, "files"));
      const { config: parsed } = await loadConfig(workspacePaths(fx.ws), {
        env: fx.env,
        output: silent(),
      });
      const project = parsed.projects.find((candidate) => candidate.id === id);
      if (project === undefined) throw new Error("no project");
      expect(Object.keys(prepare)).toEqual([
        "formatVersion",
        "id",
        "tier",
        "title",
        "commit",
        "filesKey",
        "filesHash",
        "cardPromptVersion",
        "cardKey",
        "ownerInputsSha256",
        "ownerNotesSha256",
        "cliVersion",
        "preparedAt",
      ]);
      expect(prepare).toMatchObject({
        formatVersion: 1,
        id,
        tier,
        title: project.title,
        commit,
        filesHash,
        cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
        cardKey: computeCardKey({
          filesHash,
          project,
          ownerName: "Jane Doe",
          notesSha256: null,
          cardPromptVersion: CARD_PROMPT_VERSIONS[tier],
        }),
        ownerInputsSha256: ownerInputsSha256(project, "Jane Doe", null),
        ownerNotesSha256: null,
        cliVersion: cliVersion(),
        preparedAt: "2026-10-22T10:00:00Z",
      });
      expect(prepare.commit).toMatch(COMMIT_HASH_PATTERN);
      expect(prepare.filesKey).toMatch(SHA256_HEX_PATTERN);
      // The pin step recorded the pin, and nothing of a build.
      expect(lock.projects[id]).toMatchObject({
        commit,
        filesHash: null,
        dirHash: null,
        cardSource: "none",
      });
    }
    // Nothing else was written: no snapshot, and work/ is empty.
    expect(existsSync(fx.state("snapshot"))).toBe(false);
    expect(await readdir(fx.state("work"))).toEqual([]);
  });

  test("input.json is the golden file: project and facts as in the message, the whole tree", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-public"])).code).toBe(0);
    const text = await readFile(fx.prepared("demo-public", "input.json"), "utf8");
    expect(text).toBe((await readFile(GOLDEN, "utf8")).replace(/\r\n/g, "\n"));
    // Written like the message: two-space indent, keys in the message's order.
    expect(Object.keys(JSON.parse(text))).toEqual([
      "project",
      "facts",
      "tree",
      "readme",
      "ownerNotes",
    ]);
  });

  test("files/ is what the snapshot holds in projects/<id>/files/ (public, private) and what the build filtered (summary-only)", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "--all"])).code).toBe(0);
    const build = await fx.run(["build", "--no-cards"]);
    expect(build.code, build.stderr).toBe(0);
    const lock = await readJson<LockFile>(fx.state("lock.json"));
    for (const id of IDS) {
      const prepared = await treeHash(fx.prepared(id, "files"));
      expect(lock.projects[id]?.filesHash).toBe(prepared);
      if (TIERS[id] === "summary-only") continue;
      const snapshot = fx.state("snapshot", "projects", id, "files");
      expect(await treeHash(snapshot)).toBe(prepared);
      expect(await filesUnder(snapshot)).toEqual(await filesUnder(fx.prepared(id, "files")));
    }
  });

  test("the agent's inputs hold no excluded file, no .env, no private key (docs/04 §6.7)", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "--all"])).code).toBe(0);
    for (const id of IDS) {
      const paths = await filesUnder(fx.prepared(id));
      expect(paths.filter((path) => /private-notes|\.env|id_rsa|\.pem/.test(path))).toEqual([]);
      for (const path of paths) {
        const text = await readFile(join(fx.prepared(id), ...path.split("/")), "utf8");
        for (const value of FORBIDDEN) expect(text.includes(value), `${id}/${path}`).toBe(false);
      }
    }
  });

  test("rule 8: a summary-only project's files stay under .askfolio/cards/, never in the snapshot", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-summary"])).code).toBe(0);
    expect(
      await readFile(fx.prepared("demo-summary", "files", "src", "secret-sauce.ts"), "utf8"),
    ).toContain(SUMMARY_MARKER);
    expect(existsSync(fx.state("snapshot"))).toBe(false);
    const build = await fx.run(["build", "--no-cards"]);
    expect(build.code, build.stderr).toBe(0);
    expect(existsSync(fx.state("snapshot", "projects", "demo-summary", "files"))).toBe(false);
    for (const dir of ["snapshot", "work"]) {
      for (const entry of await walk(fx.state(dir))) {
        if (entry.kind !== "file") continue;
        const bytes = await readFile(entry.absolute);
        expect(bytes.includes(SUMMARY_MARKER), entry.relative.toString()).toBe(false);
      }
    }
    // The prepared copy outlives the build, so the agent can still fix the card.
    expect(existsSync(fx.prepared("demo-summary", "files", "src", "secret-sauce.ts"))).toBe(true);
  });

  test("prepare never touches .askfolio/snapshot/ (tree hash before and after)", async () => {
    const fx = await cardWorkspace();
    const build = await fx.run(["build", "--no-cards"]);
    expect(build.code, build.stderr).toBe(0);
    const before = await treeHash(fx.state("snapshot"));
    const lockBefore = await readFile(fx.state("lock.json"), "utf8");
    expect((await fx.run(["card", "prepare", "--all"])).code).toBe(0);
    expect(await treeHash(fx.state("snapshot"))).toBe(before);
    // Every pin was current: lock.json is not rewritten.
    expect(await readFile(fx.state("lock.json"), "utf8")).toBe(lockBefore);
  });
});

describe("card prepare: output, failures and reruns (docs/07 §2.9)", () => {
  test("the human output names each directory, then what to do next", async () => {
    const fx = await cardWorkspace();
    const result = await fx.run(["card", "prepare", "--all"]);
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines.filter((line) => line.startsWith("· "))).toHaveLength(3); // pinned
    const prepared = lines.filter((line) => line.startsWith("✔ "));
    expect(prepared[0]).toMatch(
      /^✔ demo-public {4}prepared \.askfolio\/cards\/demo-public \(card-public@5, 11 files, \d+ B\)$/,
    );
    expect(prepared).toHaveLength(3);
    expect(lines.at(-1)).toBe(
      "Next: write .askfolio/cards/<id>/card.json following its instructions.md, then run: askfolio card check <id>",
    );
  });

  test("a rerun moves card.json to previous-card.json", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    const written = await readFile(fx.prepared("demo-private", "card.json"));
    const result = await fx.run(["--json", "card", "prepare", "demo-private"]);
    expect(result.code, result.stderr).toBe(0);
    expect(PrepareDocument.parse(JSON.parse(result.stdout)).projects[0]?.previousCard).toBe(true);
    expect(existsSync(fx.prepared("demo-private", "card.json"))).toBe(false);
    expect(await readFile(fx.prepared("demo-private", "previous-card.json"))).toEqual(written);
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    const again = await fx.run(["card", "prepare", "demo-private"]);
    expect(again.stdout).toContain("; card.json moved to previous-card.json)");
  });

  test("two prepares in a row, no card.json written between them, keep the previous-card.json of the first", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    const written = await readFile(fx.prepared("demo-private", "card.json"));
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    // The second prepare finds previous-card.json and no card.json: the approved card stays.
    const json = await fx.run(["--json", "card", "prepare", "demo-private"]);
    expect(json.code, json.stderr).toBe(0);
    // previousCard says that a card.json was moved; none was.
    expect(PrepareDocument.parse(JSON.parse(json.stdout)).projects[0]?.previousCard).toBe(false);
    expect(await readFile(fx.prepared("demo-private", "previous-card.json"))).toEqual(written);
    expect(existsSync(fx.prepared("demo-private", "card.json"))).toBe(false);
    const human = await fx.run(["card", "prepare", "demo-private"]);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toMatch(
      /^✔ demo-private {3}prepared \.askfolio\/cards\/demo-private \(card-private@5, .*; previous-card\.json kept\)$/m,
    );
    expect(await readFile(fx.prepared("demo-private", "previous-card.json"))).toEqual(written);
  });

  test("a prepare that finds both card.json and previous-card.json keeps the card.json as previous-card.json", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    const older = await readFile(fx.prepared("demo-private", "previous-card.json"));
    const newer = { ...passingCard("demo-private"), oneLiner: "A newer card of the private demo." };
    await writeCard(fx, "demo-private", newer);
    const written = await readFile(fx.prepared("demo-private", "card.json"));
    expect(written).not.toEqual(older);
    const result = await fx.run(["card", "prepare", "demo-private"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("; card.json moved to previous-card.json)");
    expect(await readFile(fx.prepared("demo-private", "previous-card.json"))).toEqual(written);
    expect(existsSync(fx.prepared("demo-private", "card.json"))).toBe(false);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a prepared directory that cannot be searched fails the project and stays as it was",
    async () => {
      const fx = await cardWorkspace();
      expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
      await writeCard(fx, "demo-private", passingCard("demo-private"));
      const written = await readFile(fx.prepared("demo-private", "card.json"));
      const prepareJson = await readFile(fx.prepared("demo-private", "prepare.json"));
      // Readable and writable, not searchable: lstat of its entries fails with EACCES; its parent
      // stays writable, so the directory could be moved aside.
      await chmod(fx.prepared("demo-private"), 0o600);
      let result: Awaited<ReturnType<Workspace["run"]>>;
      try {
        result = await fx.run(["card", "prepare", "demo-private", "demo-public"]);
      } finally {
        await chmod(fx.prepared("demo-private"), 0o755);
      }
      expect(result.code).toBe(1);
      expect(result.stdout).toMatch(/^✖ demo-private +internal_error$/m);
      expect(result.stdout).toMatch(/^✔ demo-public +prepared /m);
      expect(result.stderr).toContain(
        "demo-private: cannot inspect .askfolio/cards/demo-private/card.json (EACCES); the prepared directory of demo-private was left as it was; fix the access to .askfolio/cards/demo-private/card.json, then run: askfolio card prepare demo-private",
      );
      expect(await readFile(fx.prepared("demo-private", "card.json"))).toEqual(written);
      expect(await readFile(fx.prepared("demo-private", "prepare.json"))).toEqual(prepareJson);
      expect(existsSync(fx.state("cards", "demo-private.previous"))).toBe(false);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a previous card that cannot be copied fails the project, naming both paths and the code",
    async () => {
      const fx = await cardWorkspace();
      expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
      await writeCard(fx, "demo-private", passingCard("demo-private"));
      await chmod(fx.prepared("demo-private", "card.json"), 0o000);
      let result: Awaited<ReturnType<Workspace["run"]>>;
      try {
        result = await fx.run(["card", "prepare", "demo-private"]);
      } finally {
        await chmod(fx.prepared("demo-private", "card.json"), 0o644);
      }
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        "demo-private: cannot copy .askfolio/cards/demo-private/card.json to .askfolio/work/demo-private/previous-card.json (EACCES); the prepared directory of demo-private was left as it was; fix the cause the error code names, then run: askfolio card prepare demo-private",
      );
      expect(existsSync(fx.prepared("demo-private", "card.json"))).toBe(true);
      expect(existsSync(fx.prepared("demo-private", "prepare.json"))).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "the backup of an interrupted prepare is kept beside a dangling link at the live path",
    async () => {
      const fx = await cardWorkspace();
      expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
      await writeCard(fx, "demo-private", passingCard("demo-private"));
      expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
      const kept = await readFile(fx.prepared("demo-private", "previous-card.json"));
      // The only copy of the card is in the backup; the live path is a link to nothing.
      const backup = fx.state("cards", "demo-private.previous");
      await rename(fx.prepared("demo-private"), backup);
      await symlink(fx.state("cards", "nowhere"), fx.prepared("demo-private"));
      const result = await fx.run(["card", "prepare", "demo-private", "demo-public"]);
      expect(result.code).toBe(1);
      expect(result.stdout).toMatch(/^✖ demo-private +internal_error$/m);
      expect(result.stdout).toMatch(/^✔ demo-public +prepared /m);
      expect(result.stderr).toContain(
        "demo-private: cannot restore .askfolio/cards/demo-private.previous to .askfolio/cards/demo-private, which exists and is not a directory; .askfolio/cards/demo-private.previous, the prepared directory an interrupted card prepare left (it may hold the only copy of the card), was kept; move or remove .askfolio/cards/demo-private, then run: askfolio card prepare demo-private",
      );
      expect(await readFile(join(backup, "previous-card.json"))).toEqual(kept);
      // The remedy the message names: the backup is restored, and the card kept.
      await rm(fx.prepared("demo-private"));
      const again = await fx.run(["card", "prepare", "demo-private"]);
      expect(again.code, again.stderr).toBe(0);
      expect(again.stdout).toContain("; previous-card.json kept)");
      expect(await readFile(fx.prepared("demo-private", "previous-card.json"))).toEqual(kept);
      expect(existsSync(backup)).toBe(false);
    },
  );

  test("a prepare that finds neither file leaves no previous-card.json", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-private"])).code).toBe(0);
    const again = await fx.run(["card", "prepare", "demo-private"]);
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).not.toContain("previous-card.json");
    expect(existsSync(fx.prepared("demo-private", "previous-card.json"))).toBe(false);
  });

  test("a scan finding fails with exit 5, keeps the previous directory, and the others still prepare", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "--all"])).code).toBe(0);
    await writeCard(fx, "demo-private", passingCard("demo-private"));
    const before = await treeHash(fx.prepared("demo-private"));
    await commitFiles(
      fx.repos["demo-private"],
      {
        "src/keys.ts": `export const key = "${FAKE["aws-access-key-id"]}";\n`,
      },
      COMMIT_DATES,
    );
    expect((await fx.run(["project", "update", "demo-private"])).code).toBe(0);

    const result = await fx.run(["--json", "card", "prepare", "demo-private", "demo-public"]);
    expect(result.code).toBe(5);
    const document = PrepareDocument.parse(JSON.parse(result.stdout));
    expect(document.error?.code).toBe("secrets_found");
    expect(document.projects.map((project) => [project.id, project.status])).toEqual([
      ["demo-public", "prepared"],
      ["demo-private", "failed"],
    ]);
    expect(document.projects[1]).toMatchObject({
      dir: null,
      fileCount: null,
      bytes: null,
      error: { code: "secrets_found" },
    });
    expect(await treeHash(fx.prepared("demo-private"))).toBe(before);
    expect(existsSync(fx.state("reports", "demo-private.secrets.json"))).toBe(true);
    expect(result.stdout).not.toContain(FAKE["aws-access-key-id"]);

    const human = await fx.run(["card", "prepare", "demo-private"]);
    expect(human.code).toBe(5);
    expect(human.stdout).toContain("✖ secret scan failed for demo-private (1 finding)");
    expect(human.stdout).toContain(
      "To accept a false positive, add to askfolio.yaml under scan.allow:",
    );
    expect(human.stdout).toMatch(/^✖ demo-private {3}secrets_found$/m);
    expect(human.stdout + human.stderr).not.toContain(FAKE["aws-access-key-id"]);
    expect(await readdir(fx.state("work"))).toEqual([]);
  });

  test("a pin whose ref differs from askfolio.yaml is resolved again and recorded, no other lock field changes", async () => {
    const fx = await cardWorkspace();
    const build = await fx.run(["build", "--no-cards"]);
    expect(build.code, build.stderr).toBe(0);
    const before = await readJson<LockFile>(fx.state("lock.json"));
    await git({ cwd: fx.repos["demo-public"], env: COMMIT_DATES }, "tag", "v1");
    await fx.config({ publicRef: "v1" });
    const result = await fx.run(["card", "prepare", "demo-public"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("· demo-public: ref changed in askfolio.yaml (main → v1)");
    const after = await readJson<LockFile>(fx.state("lock.json"));
    expect(after.projects["demo-public"]).toMatchObject({
      ...before.projects["demo-public"],
      ref: "v1",
      pinnedAt: "2026-10-22T10:00:00Z",
      source: { ...before.projects["demo-public"]?.source, resolvedRef: "refs/tags/v1" },
    });
    expect(after.projects["demo-private"]).toEqual(before.projects["demo-private"]);
    expect(after.configSha256).toBe(before.configSha256);
  });

  test("a re-pin of a project that fails later is printed as not recorded, and lock.json keeps its entry", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-public"])).code).toBe(0);
    const before = await readFile(fx.state("lock.json"), "utf8");
    await commitFiles(
      fx.repos["demo-public"],
      {
        "src/keys.ts": `export const key = "${FAKE["aws-access-key-id"]}";\n`,
      },
      COMMIT_DATES,
    );
    await git({ cwd: fx.repos["demo-public"], env: COMMIT_DATES }, "tag", "v2");
    await fx.config({ publicRef: "v2" });
    const result = await fx.run(["card", "prepare", "demo-public"]);
    expect(result.code).toBe(5);
    expect(result.stdout).toMatch(
      /^· demo-public: ref changed in askfolio\.yaml \(main → v2\); v2 → [0-9a-f]{10} \(not recorded: the project failed\)$/m,
    );
    expect(result.stdout).not.toContain("(pinned)");
    expect(await readFile(fx.state("lock.json"), "utf8")).toBe(before);
  });

  test("usage: <id>... or --all (exit 2); an unknown id fails with exit 3 before anything runs", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare"])).code).toBe(2);
    expect((await fx.run(["card", "prepare", "demo-public", "--all"])).code).toBe(2);
    expect((await fx.run(["card"])).code).toBe(2);
    const unknown = await fx.run(["--json", "card", "prepare", "demo-public", "nope"]);
    expect(unknown.code).toBe(3);
    expect(JSON.parse(unknown.stdout).error).toEqual({
      code: "invalid_config",
      message: 'unknown project id "nope"',
    });
    expect(existsSync(fx.state("cards"))).toBe(false);
    expect(existsSync(fx.state("lock.json"))).toBe(false);
  });

  test("needs no ASKFOLIO_LLM_* variable: invalid ones are not even read", async () => {
    const fx = await cardWorkspace();
    const env = { ...fx.env, ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_LLM_TIMEOUT_MS: "soon" };
    const result = await fx.run(["card", "prepare", "demo-public"], { env });
    expect(result.code, result.stderr).toBe(0);
  });

  test("holds the workspace lock: exit 12 while another process holds it", async () => {
    const fx = await cardWorkspace();
    const result = await whileBusy(fx, () => fx.run(["--json", "card", "prepare", "--all"]));
    expect(result.code).toBe(12);
    expect(JSON.parse(result.stdout).error.code).toBe("workspace_busy");
    expect(existsSync(fx.state("cards"))).toBe(false);
  });

  test("an interrupted replacement is restored from its backup before the next one", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "demo-public"])).code).toBe(0);
    await writeCard(fx, "demo-public", passingCard("demo-public"));
    await rename(fx.prepared("demo-public"), fx.state("cards", "demo-public.previous"));
    const result = await fx.run(["card", "prepare", "demo-public"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("restoring .askfolio/cards/demo-public/");
    expect(existsSync(fx.prepared("demo-public", "previous-card.json"))).toBe(true);
    expect(existsSync(fx.state("cards", "demo-public.previous"))).toBe(false);
  });

  test("project remove deletes .askfolio/cards/<id>/", async () => {
    const fx = await cardWorkspace();
    expect((await fx.run(["card", "prepare", "--all"])).code).toBe(0);
    const result = await fx.run(["project", "remove", "demo-summary"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("deleted .askfolio/cards/demo-summary/");
    expect(existsSync(fx.prepared("demo-summary"))).toBe(false);
    expect(existsSync(fx.prepared("demo-public"))).toBe(true);
  });
});

/** An output that discards everything. */
function silent(): Output {
  return new Output({
    json: false,
    verbose: false,
    stdout: { write() {} },
    stderr: { write() {} },
  });
}

describe("card prepare: the warning of stage 5 (docs/04 §4.2)", () => {
  test("files dropped under a directory named like build output are named on stderr, in --json mode too", async () => {
    const fx = await cardWorkspace();
    const repo = await repoWith(
      { ...REPO_FILES["demo-public"], "src/build/tool.ts": "export const tool = 1;\n" },
      COMMIT_DATES,
    );
    await fx.config({ publicSource: repo });
    const result = await fx.run(["--json", "card", "prepare", "demo-public"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      'warning: demo-public: 1 tracked file dropped under directories named like dependency or build output: src/build/ (1); if a directory holds source code, list "<directory>/**" under keep of demo-public in askfolio.yaml; otherwise list it under exclude, which also silences this warning; see .askfolio/reports/demo-public.filter.json\n',
    );
    // The other projects drop nothing under such a directory: no warning names them.
    const all = await fx.run(["card", "prepare", "--all"]);
    expect(all.code, all.stderr).toBe(0);
    expect(all.stderr.match(/named like dependency or build output/g)).toHaveLength(1);
  });
});
