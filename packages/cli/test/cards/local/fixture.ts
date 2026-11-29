// Fixtures of the local card writer tests (`card prepare`, `card check`, task 31): a workspace with
// one project per tier, each a local git repository with fixed commit dates, holding files the
// filter must keep from the agent (an excluded directory, a `.env` file, private keys) next to the
// card fixture's files. Everything lives under os.tmpdir(); no test reaches a network or a model.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CardJson } from "../../../src/cards/schema.js";
import { type CliRun, cli, tempDir, testEnv } from "../../helpers.js";
import { FAKE } from "../../scan/fixture.js";
import { FIXTURE_FILES, validCard, validSummaryOnlyCard } from "../fixture.js";

const j = (...parts: string[]): string => parts.join("");

/** Content only an excluded file holds. */
export const EXCLUDED_MARKER = j("EXCLUDED", "_NOTES_", "b41c");
/** Content only the summary-only repository's code holds (rule 8). */
export const SUMMARY_MARKER = j("SUMMARY", "_ONLY_", "9e2d");
/** A number only a deep file of the project holds, which the agent may read. */
export const DEEP_NUMBER = "4711";

/** Files the filter drops before the scan: never in a prepared directory. */
export const FILTERED_FILES: Readonly<Record<string, string>> = Object.freeze({
  "private-notes/plan.md": `# Plan\n\n${EXCLUDED_MARKER}\n`,
  ".env": `OPENAI_API_KEY=${FAKE["openai-key"]}\n`,
  "deploy/id_rsa": `${FAKE["private-key"]}\nfake\n`,
  "deploy/server.pem": `${FAKE["private-key"]}\nfake\n`,
});

/** The values none of the agent's inputs may contain. */
export const FORBIDDEN: readonly string[] = [
  EXCLUDED_MARKER,
  FAKE["openai-key"],
  FAKE["private-key"],
];

const BASE_FILES: Record<string, string> = {
  ...FIXTURE_FILES,
  ...FILTERED_FILES,
  "docs/numbers.txt": `The archive stores ${DEEP_NUMBER} notes.\n`,
};

export const REPO_FILES = Object.freeze({
  "demo-public": { ...BASE_FILES },
  "demo-private": { ...BASE_FILES, "src/billing.ts": "export const rate = 2;\n" },
  "demo-summary": {
    ...BASE_FILES,
    "src/secret-sauce.ts": `export const marker = "${SUMMARY_MARKER}";\n`,
  },
});

export const IDS = ["demo-public", "demo-private", "demo-summary"] as const;
export type Id = (typeof IDS)[number];
export const TIERS = {
  "demo-public": "public",
  "demo-private": "private",
  "demo-summary": "summary-only",
} as const;

export const T1 = new Date("2026-10-22T10:00:00.000Z");
const COMMIT_DATE = "2026-10-20T14:58:31Z";

const PROFILE = [
  "# Jane Doe",
  "## Summary",
  "Backend engineer. Fixture profile of the card tests.",
  "",
].join("\n");

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/** `git` in `cwd` with a fixed identity and fixed commit dates. */
export async function gitAt(cwd: string, ...args: string[]): Promise<string> {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    {
      cwd,
      env: await testEnv({ GIT_AUTHOR_DATE: COMMIT_DATE, GIT_COMMITTER_DATE: COMMIT_DATE }),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}

async function repoWith(files: Record<string, string>): Promise<string> {
  const repo = await tempDir("askfolio-local-card-repo-");
  await gitAt(repo, "init", "-q", "-b", "main");
  await writeTree(repo, files);
  await gitAt(repo, "add", ".");
  await gitAt(repo, "commit", "-q", "-m", "init");
  return repo;
}

/** Commits `files` on top of `repo`; returns the new commit. */
export async function commitFiles(repo: string, files: Record<string, string>): Promise<string> {
  await writeTree(repo, files);
  await gitAt(repo, "add", ".");
  await gitAt(repo, "commit", "-q", "-m", "change");
  return gitAt(repo, "rev-parse", "HEAD");
}

/** What `askfolio.yaml` says; every field has the fixture's default. */
export type ConfigOptions = {
  readonly ownerName?: string;
  readonly publicTitle?: string;
  readonly publicTier?: "public" | "private";
  readonly publicRef?: string;
  readonly publicExclude?: readonly string[];
  readonly publicHints?: readonly string[];
  readonly publicFacts?: readonly string[];
  readonly maxFileBytes?: number;
  readonly maxCardChars?: number;
  readonly maxNotesChars?: number;
  /** `card.restrictions` and `card.forbiddenTerms` of demo-public (D25). */
  readonly publicRestrictions?: readonly string[];
  readonly publicForbiddenTerms?: readonly string[];
  /** `card.forbiddenPatterns` of demo-public (D25). */
  readonly publicForbiddenPatterns?: readonly string[];
  /** `title` of demo-private. */
  readonly privateTitle?: string;
  /** `card.forbiddenTerms` of demo-private (D25). */
  readonly privateForbiddenTerms?: readonly string[];
  /** `card.notes` of demo-public, a path relative to the workspace (D24). */
  readonly publicNotes?: string;
  /** `source` of demo-public, instead of its repository outside the workspace. */
  readonly publicSource?: string;
  /** `source` of demo-private, instead of its repository outside the workspace. */
  readonly privateSource?: string;
  /** `card.notes` of demo-private. */
  readonly privateNotes?: string;
  /** `profile`, instead of the default `profile/PROFILE.md`. */
  readonly profile?: string;
  /** Extra `scan.allow` lines, already indented under `allow:`. */
  readonly allow?: readonly string[];
};

export type Workspace = {
  readonly ws: string;
  readonly repos: Readonly<Record<Id, string>>;
  readonly env: Record<string, string>;
  config(options?: ConfigOptions): Promise<void>;
  run(argv: string[], options?: { env?: Record<string, string>; now?: Date }): Promise<CliRun>;
  /** `.askfolio/<...>`. */
  state(...segments: string[]): string;
  /** `.askfolio/cards/<id>/<...>`. */
  prepared(id: Id, ...segments: string[]): string;
};

/** `defaults.limits` of `askfolio.yaml`, with the limits the options set, or nothing. */
function limitLines(o: ConfigOptions): string[] {
  const limits = (["maxFileBytes", "maxCardChars", "maxNotesChars"] as const).flatMap((name) =>
    o[name] === undefined ? [] : [`    ${name}: ${o[name]}`],
  );
  return limits.length === 0 ? [] : ["defaults:", "  limits:", ...limits];
}

export async function localWorkspace(options: ConfigOptions = {}): Promise<Workspace> {
  const ws = await tempDir("askfolio-local-card-ws-");
  const repos = {
    "demo-public": await repoWith(REPO_FILES["demo-public"]),
    "demo-private": await repoWith(REPO_FILES["demo-private"]),
    "demo-summary": await repoWith(REPO_FILES["demo-summary"]),
  };
  await writeTree(ws, { "profile/PROFILE.md": PROFILE });
  const env = await testEnv();
  const config = async (o: ConfigOptions = {}) => {
    const allow = o.allow ?? [];
    await writeFile(
      join(ws, "askfolio.yaml"),
      [
        "version: 1",
        ...(o.profile === undefined ? [] : [`profile: ${JSON.stringify(o.profile)}`]),
        "owner:",
        `  name: ${o.ownerName ?? "Jane Doe"}`,
        '  emails: ["jane@janedoe.dev"]',
        ...limitLines(o),
        "scan:",
        "  tools: { gitleaks: off, trufflehog: off }",
        ...(allow.length === 0 ? [] : ["  allow:", ...allow]),
        "projects:",
        "  - id: demo-public",
        `    title: ${o.publicTitle ?? "Public demo"}`,
        `    source: ${JSON.stringify(o.publicSource ?? repos["demo-public"])}`,
        `    tier: ${o.publicTier ?? "public"}`,
        ...(o.publicRef === undefined ? [] : [`    ref: ${o.publicRef}`]),
        `    exclude: ${JSON.stringify(o.publicExclude ?? ["private-notes/**"])}`,
        ...(o.publicHints === undefined
          ? []
          : [`    hints: { languages: ${JSON.stringify(o.publicHints)} }`]),
        "    card:",
        "      role: Sole author",
        `      facts: ${JSON.stringify(o.publicFacts ?? ["Used by 3 teams"])}`,
        '      links: [{ label: Live demo, url: "https://demo.example.dev" }]',
        ...(o.publicNotes === undefined ? [] : [`      notes: ${JSON.stringify(o.publicNotes)}`]),
        ...(o.publicRestrictions === undefined
          ? []
          : [`      restrictions: ${JSON.stringify(o.publicRestrictions)}`]),
        ...(o.publicForbiddenTerms === undefined
          ? []
          : [`      forbiddenTerms: ${JSON.stringify(o.publicForbiddenTerms)}`]),
        ...(o.publicForbiddenPatterns === undefined
          ? []
          : [`      forbiddenPatterns: ${JSON.stringify(o.publicForbiddenPatterns)}`]),
        "  - id: demo-private",
        `    title: ${o.privateTitle ?? "Private demo"}`,
        `    source: ${JSON.stringify(o.privateSource ?? repos["demo-private"])}`,
        "    tier: private",
        '    exclude: ["private-notes/**"]',
        ...(o.privateNotes === undefined && o.privateForbiddenTerms === undefined
          ? []
          : [
              "    card:",
              ...(o.privateNotes === undefined
                ? []
                : [`      notes: ${JSON.stringify(o.privateNotes)}`]),
              ...(o.privateForbiddenTerms === undefined
                ? []
                : [`      forbiddenTerms: ${JSON.stringify(o.privateForbiddenTerms)}`]),
            ]),
        "  - id: demo-summary",
        "    title: Summary demo",
        `    source: ${JSON.stringify(repos["demo-summary"])}`,
        "    tier: summary-only",
        '    exclude: ["private-notes/**"]',
        "",
      ].join("\n"),
    );
  };
  await config(options);
  return {
    ws,
    repos,
    env,
    config,
    run: (argv, o = {}) => cli(argv, { cwd: ws, env: o.env ?? env, now: o.now ?? T1 }),
    state: (...segments) => join(ws, ".askfolio", ...segments),
    prepared: (id, ...segments) => join(ws, ".askfolio", "cards", id, ...segments),
  };
}

/** A card that passes every check for the project `id` of the fixture. */
export function passingCard(id: Id): CardJson {
  return TIERS[id] === "summary-only" ? validSummaryOnlyCard() : validCard();
}

/** Writes `card` (an object, or a text as is) to the prepared `card.json` of `id`. */
export async function writeCard(fx: Workspace, id: Id, card: CardJson | string): Promise<void> {
  await writeFile(
    fx.prepared(id, "card.json"),
    typeof card === "string" ? card : `${JSON.stringify(card, null, 2)}\n`,
  );
}

export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/**
 * Runs `body` while another process holds `.askfolio/.busy` (as a running build would), then
 * stops that process.
 */
export async function whileBusy<T>(fx: Workspace, body: () => Promise<T>): Promise<T> {
  await mkdir(fx.state(), { recursive: true });
  const busy = fx.state(".busy");
  const holder = spawn(
    process.execPath,
    [
      "-e",
      `require("fs").writeFileSync(${JSON.stringify(busy)}, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), command: "build" }), { flag: "wx" }); console.log("ready"); setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      holder.stdout.on("data", () => resolve());
      holder.on("exit", () => reject(new Error("holder exited")));
    });
    return await body();
  } finally {
    const exited = new Promise((resolve) => holder.on("exit", resolve));
    holder.kill();
    await exited;
  }
}
