// Fixture snapshot for tests and local verification: a valid snapshot (docs/02 §5.2, docs/04 §3)
// written straight into a directory, with the layout of `ASKFOLIO_SNAPSHOT_DIR`, so later tasks
// can exercise the service without a build or an LLM. Cards follow the layout of docs/04 §6.4 and
// the index the line format of §7; their prose is placeholder text. Each card is recorded as
// written through the API by `FIXTURE_CARD_MODEL` and opens with that provenance line (§6.4).
import { createHash } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cardProvenanceLine } from "../card-provenance.js";
import {
  INDEX_PATH,
  MANIFEST_PATH,
  type ManifestProject,
  PROFILE_PATH,
  type ProjectMeta,
  ProjectMetaSchema,
  type ResolvedManifest,
  ResolvedManifestSchema,
  SNAPSHOT_LIMIT_DEFAULTS,
  snapshotVersionOf,
} from "../snapshot.js";
import type { Tier } from "../tier.js";
import { CARD_PROMPT_VERSIONS } from "../versions.js";
import { treeHash } from "./tree-hash.js";

export type FixtureProject = {
  readonly id: string;
  readonly title: string;
  readonly tier: Tier;
  /** One sentence, used in `index.md` and the card. */
  readonly oneLiner: string;
  /**
   * The filtered file set, POSIX paths to UTF-8 content. Written to `files/` for `public` and
   * `private` projects; for `summary-only` it is only measured for `meta.json` (as in a real
   * build, where those files reach the card prompt but never the snapshot).
   */
  readonly files: Readonly<Record<string, string>>;
};

export type FixtureSnapshotOptions = {
  readonly projects: readonly FixtureProject[];
  /** Manifest `builtAt`, UTC ISO 8601. Default: `FIXTURE_BUILT_AT`. */
  readonly builtAt?: string;
  /** Default: `FIXTURE_OWNER_NAME`. */
  readonly ownerName?: string;
};

export type FixtureSnapshot = {
  readonly manifest: ResolvedManifest;
  /** The snapshot version name, `snapshotVersionOf(manifest.builtAt)`. */
  readonly version: string;
};

export const FIXTURE_BUILT_AT = "2026-10-20T15:12:00Z";
export const FIXTURE_OWNER_NAME = "Jane Doe";
export const FIXTURE_CLI_VERSION = "0.0.0-fixture";
export const FIXTURE_CARD_MODEL = "fixture/card-model";

const DEMO_PUBLIC: FixtureProject = {
  id: "demo-public",
  title: "Demo public project",
  tier: "public",
  oneLiner: "A small TypeScript library that formats greetings.",
  files: {
    "README.md": "# Demo public project\n\nA small TypeScript library that formats greetings.\n",
    "package.json": `${JSON.stringify(
      {
        name: "demo-public",
        version: "1.0.0",
        type: "module",
        dependencies: { zod: "4.6.7" },
        devDependencies: { vitest: "5.0.5" },
      },
      null,
      2,
    )}\n`,
    "src/index.ts":
      'export { greet } from "./greet.js";\nexport { farewell } from "./farewell.js";\n',
    "src/greet.ts":
      '/** Returns a greeting for `name`. */\nexport function greet(name: string): string {\n  return "Hello, " + name + "!";\n}\n',
    "src/farewell.ts":
      '/** Returns a farewell for `name`. */\nexport function farewell(name: string): string {\n  return "Goodbye, " + name + ".";\n}\n',
    "test/greet.test.ts":
      'import { expect, test } from "vitest";\nimport { greet } from "../src/greet.js";\n\ntest("greets", () => {\n  expect(greet("Ada")).toBe("Hello, Ada!");\n});\n',
  },
};

const DEMO_PRIVATE: FixtureProject = {
  id: "demo-private",
  title: "Demo private project",
  tier: "private",
  oneLiner: "An invoicing service whose code stays private.",
  files: {
    "README.md": "# Demo private project\n\nComputes invoice totals from usage records.\n",
    "src/invoice.ts":
      "export type Line = { quantity: number; unitPriceCents: number };\n\nexport function totalCents(lines: Line[]): number {\n  return lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);\n}\n",
    "src/usage.ts":
      'import type { Line } from "./invoice.js";\n\nexport function toLines(usage: Record<string, number>, priceCents: number): Line[] {\n  return Object.values(usage).map((quantity) => ({ quantity, unitPriceCents: priceCents }));\n}\n',
  },
};

const DEMO_SUMMARY: FixtureProject = {
  id: "demo-summary",
  title: "Demo summary-only project",
  tier: "summary-only",
  oneLiner: "A logistics platform described by its card only.",
  files: {
    "README.md": "# Demo summary-only project\n\nRoutes deliveries between depots.\n",
    "src/routing.ts":
      "export function shortest(distances: number[]): number {\n  return Math.min(...distances);\n}\n",
  },
};

/** The fixture projects of `scripts/dev/make-fixture-snapshot.mjs`. */
export const FIXTURE_PROJECTS = Object.freeze({
  demoPublic: DEMO_PUBLIC,
  demoPrivate: DEMO_PRIVATE,
  demoSummary: DEMO_SUMMARY,
});

/** `demo-public`, then `demo-private` when asked, then `demo-summary`. */
export function fixtureProjects(
  options: { readonly withPrivate?: boolean } = {},
): FixtureProject[] {
  return options.withPrivate === true
    ? [DEMO_PUBLIC, DEMO_PRIVATE, DEMO_SUMMARY]
    : [DEMO_PUBLIC, DEMO_SUMMARY];
}

const LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "TypeScript",
  ".js": "JavaScript",
  ".md": "Markdown",
  ".json": "JSON",
};

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot);
}

function assertSafePath(path: string): void {
  const segments = path.split("/");
  if (
    path.includes("\\") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error(`fixture file path must be a relative POSIX path: ${JSON.stringify(path)}`);
  }
}

/** A UTC ISO 8601 time without milliseconds. */
function isoSeconds(time: Date): string {
  return `${time.toISOString().slice(0, 19)}Z`;
}

function renderCard(project: FixtureProject, meta: ProjectMeta): string {
  const languages = meta.stack.languages.map((language) => language.name).join(", ");
  const sections: [string, string][] = [
    ["What it is", project.oneLiner],
    ["Role and context", "Role not specified. Fixture project of the Askfolio test suite."],
    ["Stack", languages === "" ? "Not documented." : `Languages: ${languages}.`],
    [
      "Architecture",
      project.tier === "summary-only"
        ? "A single module described in prose.\n\n### Modules\n\n- **routing**: chooses the shortest route."
        : "A few source files with one responsibility each.",
    ],
    ["Highlights", "- Small and readable.\n- Covered by the fixture of the test suite."],
    ["Challenges and decisions", "Not documented."],
    [
      "Metrics and facts",
      `- Files: ${meta.stats.fileCount}\n- Lines: ${meta.stats.lines}\n- Last commit: ${meta.committedAt.slice(0, 10)}`,
    ],
    ["Links", "Not documented."],
  ];
  return [
    `# ${project.title}`,
    "",
    cardProvenanceLine(meta),
    "",
    ...sections.flatMap(([heading, body]) => [`## ${heading}`, "", body, ""]),
  ].join("\n");
}

function renderIndex(
  ownerName: string,
  projects: readonly FixtureProject[],
  metas: ProjectMeta[],
): string {
  const lines = projects.map((project, i) => {
    const stack = (metas[i]?.stack.languages ?? []).slice(0, 3).map((language) => language.name);
    return `- **${project.title}** (\`project:${project.id}\`, ${project.tier}). ${project.oneLiner} Stack: ${stack.join(", ") || "Not documented"}. Card: \`projects/${project.id}/CARD.md\``;
  });
  return [`# Projects of ${ownerName}`, "", ...lines, ""].join("\n");
}

function renderProfile(ownerName: string): string {
  return [
    `# ${ownerName}`,
    "## Summary",
    "Backend engineer. Fixture profile of the Askfolio test suite.",
    "## Experience",
    "- 2023-now, Example Company, Engineer. Builds TypeScript services.",
    "## Skills",
    "TypeScript, Node.js, testing.",
    "## How I work",
    "Small changes, written decisions.",
    "## Practical",
    "Remote. Contact: the portfolio contact page.",
    "",
  ].join("\n");
}

function metaOf(project: FixtureProject, builtAt: string): ProjectMeta {
  const paths = Object.keys(project.files).sort();
  const perLanguage = new Map<string, { files: number; lines: number }>();
  let lines = 0;
  let bytes = 0;
  for (const path of paths) {
    const text = project.files[path] ?? "";
    const count = lineCount(text);
    lines += count;
    bytes += Buffer.byteLength(text, "utf8");
    const language = LANGUAGES[extensionOf(path)];
    if (language !== undefined) {
      const current = perLanguage.get(language) ?? { files: 0, lines: 0 };
      perLanguage.set(language, { files: current.files + 1, lines: current.lines + count });
    }
  }
  const languages = [...perLanguage.entries()]
    .map(([name, stats]) => ({ name, ...stats }))
    .sort((a, b) => b.lines - a.lines || (a.name < b.name ? -1 : 1));

  const dependencies: ProjectMeta["stack"]["dependencies"] = [];
  const packageJson = project.files["package.json"];
  if (packageJson !== undefined) {
    const parsed = JSON.parse(packageJson) as { dependencies?: Record<string, string> };
    for (const [name, version] of Object.entries(parsed.dependencies ?? {})) {
      dependencies.push({ ecosystem: "npm", name, version });
    }
  }

  const committedAt = isoSeconds(new Date(new Date(builtAt).getTime() - 3_600_000));
  return ProjectMetaSchema.parse({
    formatVersion: 1,
    id: project.id,
    title: project.title,
    tier: project.tier,
    source:
      project.tier === "public"
        ? { kind: "git", url: `https://example.com/fixtures/${project.id}.git` }
        : { kind: project.tier === "private" ? "git" : "local", url: null },
    commit: createHash("sha1").update(project.id).digest("hex"),
    committedAt,
    builtAt,
    cardPromptVersion: CARD_PROMPT_VERSIONS[project.tier],
    cardModel: FIXTURE_CARD_MODEL,
    cardSource: "api",
    stack: { languages, dependencies },
    stats: { fileCount: paths.length, lines, bytes },
    links: [],
  });
}

async function write(root: string, path: string, content: string): Promise<void> {
  const target = join(root, ...path.split("/"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, { flag: "wx" });
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Writes a valid snapshot into `dir`, which is created when missing and must be empty. Returns
 * the manifest and the snapshot version name.
 */
export async function writeFixtureSnapshot(
  dir: string,
  options: FixtureSnapshotOptions,
): Promise<FixtureSnapshot> {
  const builtAt = options.builtAt ?? FIXTURE_BUILT_AT;
  const ownerName = options.ownerName ?? FIXTURE_OWNER_NAME;
  const version = snapshotVersionOf(builtAt); // throws on an invalid time

  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).length > 0) {
    throw new Error(`fixture snapshot directory is not empty: ${dir}`);
  }
  for (const project of options.projects) {
    for (const path of Object.keys(project.files)) assertSafePath(path);
  }

  const metas: ProjectMeta[] = [];
  const manifestProjects: ManifestProject[] = [];
  for (const project of options.projects) {
    const base = `projects/${project.id}`;
    const meta = metaOf(project, builtAt);
    metas.push(meta);
    await write(dir, `${base}/CARD.md`, renderCard(project, meta));
    await write(dir, `${base}/meta.json`, json(meta));
    let fileCount = 0;
    let bytes = 0;
    if (project.tier !== "summary-only") {
      await mkdir(join(dir, "projects", project.id, "files"), { recursive: true });
      for (const [path, content] of Object.entries(project.files)) {
        await write(dir, `${base}/files/${path}`, content);
        fileCount += 1;
        bytes += Buffer.byteLength(content, "utf8");
      }
    }
    manifestProjects.push({
      id: project.id,
      title: project.title,
      tier: project.tier,
      commit: meta.commit,
      builtAt,
      cardPromptVersion: meta.cardPromptVersion,
      dirHash: await treeHash(join(dir, "projects", project.id)),
      fileCount,
      bytes,
    });
  }
  await mkdir(join(dir, "projects"), { recursive: true });

  const profile = renderProfile(ownerName);
  const index = renderIndex(ownerName, options.projects, metas);
  await write(dir, PROFILE_PATH, profile);
  await write(dir, INDEX_PATH, index);

  const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
  const manifest = ResolvedManifestSchema.parse({
    formatVersion: 1,
    builtAt,
    cliVersion: FIXTURE_CLI_VERSION,
    owner: { name: ownerName },
    limits: { ...SNAPSHOT_LIMIT_DEFAULTS },
    profile: { path: PROFILE_PATH, sha256: sha256(profile) },
    index: { path: INDEX_PATH, sha256: sha256(index) },
    projects: manifestProjects,
  });
  await write(dir, MANIFEST_PATH, json(manifest));
  return { manifest, version };
}
