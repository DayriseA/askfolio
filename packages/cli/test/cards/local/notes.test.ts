// The owner's context in a card (D24, task 49): the owner notes of `card.notes` (S101 (a)-(c)) in
// `card prepare`, `card check` and `build`, and the guardrail `limits.maxCardChars` with the size
// line of `card check` (S101 (h)). Everything runs on a local workspace; no network, no model.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { OWNER_SECTION_TITLE } from "../../../src/cards/render.js";
import type { CardJson } from "../../../src/cards/schema.js";
import {
  type ConfigOptions,
  localWorkspace,
  passingCard,
  readJson,
  type Workspace,
  writeCard,
} from "./fixture.js";

const PROJECT = "demo-public" as const;
const NOTES_PATH = "notes/demo-public.md";
/** A number and a year that only the notes hold. */
const NOTES_NUMBER = "7342";
const NOTES_YEAR = "2019";
const NOTES = [
  "# Demo",
  "",
  `Built during a training course in March ${NOTES_YEAR}; it validated ${NOTES_NUMBER} hours of practice.`,
  "",
  "## Names approved for publication",
  "",
  "Example School",
  "",
].join("\n");

async function notesWorkspace(
  notes: string = NOTES,
  options: ConfigOptions = {},
): Promise<Workspace> {
  const fx = await localWorkspace({ publicNotes: NOTES_PATH, ...options });
  await mkdir(join(fx.ws, "notes"), { recursive: true });
  await writeFile(join(fx.ws, ...NOTES_PATH.split("/")), notes);
  return fx;
}

async function prepare(fx: Workspace): Promise<void> {
  const result = await fx.run(["card", "prepare", PROJECT]);
  if (result.code !== 0) throw new Error(`prepare failed: ${result.stderr}`);
}

type Entry = {
  status: string;
  errors: { step: string; field: string | null; message: string }[];
  chars: number | null;
  estimatedTokens: number | null;
};

async function check(fx: Workspace): Promise<{ code: number; entry: Entry | undefined }> {
  const result = await fx.run(["--json", "card", "check", PROJECT]);
  const document = JSON.parse(result.stdout) as { cards?: Entry[] };
  return { code: result.code, entry: document.cards?.[0] };
}

/** A card whose owner section states the number and the year only the notes hold. */
function ownerCard(): CardJson {
  return {
    ...passingCard(PROJECT),
    roleAndContext: `Sole author. Built during a training course in March ${NOTES_YEAR}, over ${NOTES_NUMBER} hours of practice.`,
  };
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("card prepare with owner notes (S101 (a), (b))", () => {
  test("copies the notes as owner-notes.md beside input.json, which names them", async () => {
    const fx = await notesWorkspace();
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`, owner notes ${NOTES_PATH})`);
    expect(await readFile(fx.prepared(PROJECT, "owner-notes.md"), "utf8")).toBe(NOTES);
    expect(existsSync(fx.prepared(PROJECT, "files", "owner-notes.md"))).toBe(false);
    const input = await readJson<{ ownerNotes: string | null }>(fx.prepared(PROJECT, "input.json"));
    expect(input.ownerNotes).toBe("owner-notes.md");
    const prepareJson = await readJson<{ ownerNotesSha256: string | null }>(
      fx.prepared(PROJECT, "prepare.json"),
    );
    expect(prepareJson.ownerNotesSha256).toBe(sha256(NOTES));
    const json = JSON.parse((await fx.run(["--json", "card", "prepare", PROJECT])).stdout);
    expect(json.projects[0].ownerNotes).toBe(NOTES_PATH);
  });

  test("a project without notes is prepared as before: no owner-notes.md, ownerNotes null", async () => {
    const fx = await localWorkspace();
    await prepare(fx);
    expect(existsSync(fx.prepared(PROJECT, "owner-notes.md"))).toBe(false);
    const input = await readJson<{ ownerNotes: string | null }>(fx.prepared(PROJECT, "input.json"));
    expect(input.ownerNotes).toBeNull();
  });

  test("a declared file that is missing fails the project with exit 3, naming the path", async () => {
    const fx = await localWorkspace({ publicNotes: NOTES_PATH });
    const result = await fx.run(["card", "prepare", "--all"]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain(
      `demo-public: owner notes "${NOTES_PATH}" of demo-public not found; create it, or remove card.notes of demo-public from askfolio.yaml`,
    );
    // The other projects still prepare.
    expect(existsSync(fx.prepared("demo-private", "prepare.json"))).toBe(true);
    expect((await fx.run(["card", "check", PROJECT])).code).toBe(3);
  });

  test("notes over limits.maxNotesChars fail with exit 3, naming the limit and the key", async () => {
    const fx = await notesWorkspace(NOTES, { maxNotesChars: 50 });
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain(
      `owner notes "${NOTES_PATH}" of demo-public hold ${Array.from(NOTES).length} characters, over limits.maxNotesChars (50); shorten them, or raise defaults.limits.maxNotesChars in askfolio.yaml`,
    );
  });
});

describe("the notes in the checks and the key (S101 (c))", () => {
  test("a number and a date only the notes hold pass in the owner's section", async () => {
    const fx = await notesWorkspace();
    await prepare(fx);
    await writeCard(fx, PROJECT, ownerCard());
    const { code, entry } = await check(fx);
    expect(code, JSON.stringify(entry?.errors)).toBe(0);
    const preview = await readFile(fx.prepared(PROJECT, "CARD.preview.md"), "utf8");
    expect(preview).toContain(
      `## ${OWNER_SECTION_TITLE}\n\nSole author. Built during a training course in March ${NOTES_YEAR}, over ${NOTES_NUMBER} hours of practice.\n\n- Used by 3 teams\n\n## Stack`,
    );
  });

  test("the number check reads the notes", async () => {
    const card: CardJson = {
      ...passingCard(PROJECT),
      metricsAndFacts: [{ label: "Practice", value: `${NOTES_NUMBER} hours` }],
    };
    const withNotes = await notesWorkspace();
    await prepare(withNotes);
    await writeCard(withNotes, PROJECT, card);
    expect((await check(withNotes)).code).toBe(0);
    const without = await localWorkspace();
    await prepare(without);
    await writeCard(without, PROJECT, card);
    const { code, entry } = await check(without);
    expect(code).toBe(6);
    expect(entry?.errors).toContainEqual({
      step: "number",
      field: "metricsAndFacts[0].value",
      message: `number "${NOTES_NUMBER}" is neither a computed fact nor in the inputs`,
    });
  });

  const STALE: readonly {
    readonly name: string;
    readonly change: (fx: Workspace) => Promise<void>;
    readonly detail: string;
  }[] = [
    {
      name: "changed notes",
      change: (fx) => writeFile(join(fx.ws, ...NOTES_PATH.split("/")), `${NOTES}More.\n`),
      detail: `owner notes ${NOTES_PATH} changed`,
    },
    {
      name: "notes removed from askfolio.yaml",
      change: (fx) => fx.config({}),
      detail: "owner notes removed from askfolio.yaml",
    },
    {
      name: "a modified owner-notes.md",
      change: (fx) => writeFile(fx.prepared(PROJECT, "owner-notes.md"), "Edited.\n"),
      detail: "owner-notes.md was modified",
    },
  ];

  for (const { name, change, detail } of STALE) {
    test(`card_stale names ${name}`, async () => {
      const fx = await notesWorkspace();
      await prepare(fx);
      await writeCard(fx, PROJECT, ownerCard());
      expect((await check(fx)).code).toBe(0);
      await change(fx);
      const { code, entry } = await check(fx);
      expect(code).toBe(6);
      expect(entry?.errors[0]?.message).toBe(
        `the project changed since askfolio card prepare (${detail}); run: askfolio card prepare ${PROJECT}, update card.json (the previous one is previous-card.json), then askfolio card check ${PROJECT}`,
      );
      // The build refuses it the same way.
      const build = await fx.run(["build", "--project", PROJECT]);
      expect(build.code).toBe(6);
      expect(build.stderr).toContain(`card_stale`);
    });
  }

  test("card_stale names notes added to a project prepared without them", async () => {
    const fx = await localWorkspace();
    await prepare(fx);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await check(fx)).code).toBe(0);
    await mkdir(join(fx.ws, "notes"), { recursive: true });
    await writeFile(join(fx.ws, ...NOTES_PATH.split("/")), NOTES);
    await fx.config({ publicNotes: NOTES_PATH });
    const { code, entry } = await check(fx);
    expect(code).toBe(6);
    expect(entry?.errors[0]?.message).toContain(`(owner notes ${NOTES_PATH} added)`);
  });

  test("the build takes the card with the notes in its key, then reuses it", async () => {
    const fx = await notesWorkspace();
    await prepare(fx);
    await writeCard(fx, PROJECT, ownerCard());
    const first = await fx.run(["build", "--project", PROJECT]);
    expect(first.stdout).toMatch(/^demo-public {3}files ✔ .* {3}card ✔ local \(card-public@4\)$/m);
    const card = await readFile(fx.state("snapshot", "projects", PROJECT, "CARD.md"), "utf8");
    expect(card).toContain(`## ${OWNER_SECTION_TITLE}\n\nSole author. Built during`);
    // Nothing of the notes enters the snapshot but what the card states.
    expect(existsSync(fx.state("snapshot", "projects", PROJECT, "owner-notes.md"))).toBe(false);
    const second = await fx.run(["build", "--project", PROJECT]);
    expect(second.stdout).toMatch(/^demo-public {3}reused$/m);
  });
});

describe("the notes are scanned (S101 (c))", () => {
  const ADDRESS = "someone@other-domain.dev";
  const withAddress = `${NOTES}Contact: ${ADDRESS}\n`;

  test("an address that is not the owner's fails card prepare with exit 5; scan.allow accepts it", async () => {
    const fx = await notesWorkspace(withAddress);
    const result = await fx.run(["card", "prepare", PROJECT]);
    expect(result.code).toBe(5);
    expect(result.stderr).toContain(
      `secret scan failed for demo-public (owner notes ${NOTES_PATH})`,
    );
    const report = await readJson<{
      kind: string;
      findings: { path: string; rules: string[]; fingerprint: string }[];
    }>(fx.state("reports", "demo-public.notes.secrets.json"));
    expect(report.kind).toBe("notes");
    expect(report.findings).toHaveLength(1);
    const finding = report.findings[0];
    expect(finding?.path).toBe(NOTES_PATH);
    expect(finding?.rules).toEqual(["builtin:email"]);
    expect(result.stdout).toContain(
      `- { target: demo-public, path: ${NOTES_PATH}, rule: "builtin:email", fingerprint: ${finding?.fingerprint}, reason: "<why>" }`,
    );
    expect(existsSync(fx.prepared(PROJECT))).toBe(false);

    const allow = `    - { target: demo-public, path: ${NOTES_PATH}, rule: "builtin:email", fingerprint: ${finding?.fingerprint}, reason: Approved by the owner }`;
    await fx.config({ publicNotes: NOTES_PATH, allow: [allow] });
    const allowed = await fx.run(["card", "prepare", PROJECT]);
    expect(allowed.code, allowed.stderr).toBe(0);
    // The notes entry is not reported as unused by the scan of the project's files.
    expect(allowed.stderr).not.toContain("unused");

    // The build scans the notes again before it takes the card.
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    expect((await check(fx)).code).toBe(0);
    await fx.config({ publicNotes: NOTES_PATH });
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(5);
    expect(build.stderr).toContain(
      `secret scan failed for demo-public (owner notes ${NOTES_PATH})`,
    );
  });
});

describe("the size guardrail and the size line (S101 (h))", () => {
  test("a card over limits.maxCardChars is refused, naming the limit and the key, and passes once it is raised", async () => {
    const fx = await localWorkspace({ maxCardChars: 500 });
    await prepare(fx);
    await writeCard(fx, PROJECT, passingCard(PROJECT));
    const { code, entry } = await check(fx);
    expect(code).toBe(6);
    const chars = entry?.chars ?? 0;
    expect(chars).toBeGreaterThan(500);
    expect(entry?.estimatedTokens).toBe(Math.round(chars / 400) * 100);
    expect(entry?.errors).toEqual([
      {
        step: "size",
        field: "CARD.md",
        message: `CARD.md would hold ${chars} characters, over limits.maxCardChars (500); shorten the card, or raise defaults.limits.maxCardChars in askfolio.yaml`,
      },
    ]);
    const human = await fx.run(["card", "check", PROJECT]);
    expect(human.stdout).toContain(
      `✖ demo-public   card.json failed 1 check (card-public@4)\n    card: ${chars} characters (about ${entry?.estimatedTokens} tokens)\n    size      CARD.md: CARD.md would hold`,
    );
    const build = await fx.run(["build", "--project", PROJECT]);
    expect(build.code).toBe(6);
    expect(build.stdout).toMatch(/^demo-public {3}✖ card_invalid$/m);
    expect(build.stderr).toContain(
      `demo-public: CARD.md would hold ${chars} characters, over limits.maxCardChars (500); shorten the card, or raise defaults.limits.maxCardChars in askfolio.yaml, then run: askfolio card check demo-public`,
    );

    // The limit is not an input of the card: raising it keeps the prepared card current.
    await fx.config({ maxCardChars: 40_000 });
    expect((await check(fx)).code).toBe(0);
    expect((await fx.run(["build", "--project", PROJECT])).code).toBe(0);
  });
});
