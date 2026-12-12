// The rules of `scripts/readiness-check.mjs` (deploy/OWNER-ENVIRONMENT.md) that decide what runs and
// what fails: the default groups make no paid call, an unknown group is refused, the development
// Convex deployment is optional but never half configured or shared with production, the local
// `.env` never points at production, the Fly region comes from `OWNER_FLY_REGION`, and the output
// masks secrets. Fixture files live in a temporary directory; `fetch` is stubbed and `PATH` emptied,
// so no network call, no `fly` and no paid call is made. Importing the script runs nothing.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Script = {
  DEFAULT_GROUPS: readonly string[];
  PAID_GROUPS: readonly string[];
  OPT_IN_GROUPS: readonly string[];
  selectGroups(requested: readonly string[]): { groups: string[] } | { error: string };
  runChecks(options: {
    root: string;
    groups: readonly string[];
    write: (line: string) => void;
  }): Promise<number>;
};

// A specifier TypeScript does not resolve: the script is plain JavaScript without declarations.
const script = new URL("../../../../scripts/readiness-check.mjs", import.meta.url).href;
const { DEFAULT_GROUPS, PAID_GROUPS, OPT_IN_GROUPS, selectGroups, runChecks } = (await import(
  script
)) as Script;

const PROD_NAME = "happy-otter-123";
const DEV_NAME = "quiet-heron-456";
const PROD_URL = `https://${PROD_NAME}.convex.cloud`;
const DEV_URL = `https://${DEV_NAME}.convex.cloud`;
const PROD_TOKEN = "s3cr3tProdTokenValueABCDEF";
const PROD_KEY = `prod:${PROD_NAME}|${PROD_TOKEN}`;
const DEV_KEY = `dev:${DEV_NAME}|s3cr3tDevTokenValueABCDEF`;
const PROD_SECRET = "prod-state-secret-0123456789abcdefghijklmnop";
const DEV_SECRET = "dev-state-secret-0123456789abcdefghijklmnopq";

const PROD_LINES = [
  `OWNER_CONVEX_PROD_URL=${PROD_URL}`,
  `OWNER_CONVEX_PROD_DEPLOY_KEY='${PROD_KEY}'`,
  `OWNER_PROD_STATE_SECRET=${PROD_SECRET}`,
];
const DEV_LINES = [
  `OWNER_CONVEX_DEV_URL=${DEV_URL}`,
  `OWNER_CONVEX_DEV_DEPLOY_KEY='${DEV_KEY}'`,
  `OWNER_DEV_STATE_SECRET=${DEV_SECRET}`,
];

let root: string;
let fetchCalls: string[];
let savedPath: string | undefined;

/** The Convex deployment API, read-only: deployment_info and list_environment_variables. */
function convexApi(url: string): Response {
  fetchCalls.push(url);
  const name = new URL(url).hostname.split(".")[0];
  const kind = name === PROD_NAME ? "prod" : "dev";
  const secret = kind === "prod" ? PROD_SECRET : DEV_SECRET;
  if (url.endsWith("/api/v1/deployment_info"))
    return Response.json({ kind: "cloud", deploymentType: kind });
  if (url.endsWith("/api/v1/list_environment_variables"))
    return Response.json({ environmentVariables: { ASKFOLIO_STATE_SECRET: secret } });
  return new Response("not found", { status: 404 });
}

async function files(dotEnv: string[], owner: string[]): Promise<void> {
  await writeFile(join(root, ".env"), `${dotEnv.join("\n")}\n`);
  await writeFile(join(root, ".env.owner"), `${owner.join("\n")}\n`);
}

async function check(groups: string[]): Promise<{ code: number; output: string }> {
  const lines: string[] = [];
  const code = await runChecks({ root, groups, write: (line) => lines.push(line) });
  return { code, output: lines.join("\n") };
}

/** Whether `output` has the line of check `name` with `status`. */
function line(output: string, status: "PASS" | "FAIL" | "SKIP", name: string): boolean {
  return output.split("\n").some((text) => new RegExp(`^${status}\\s+${name}\\s`).test(text));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "askfolio-readiness-"));
  fetchCalls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => convexApi(String(input))),
  );
  savedPath = process.env.PATH;
  process.env.PATH = join(root, "no-binaries");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  process.env.PATH = savedPath;
  await rm(root, { recursive: true, force: true });
});

describe("groups", () => {
  it("with no argument, runs the default groups, none of which makes a paid call", () => {
    const selection = selectGroups([]);
    expect(selection).toEqual({ groups: [...DEFAULT_GROUPS] });
    for (const group of [...PAID_GROUPS, "eval", "prod"])
      expect(DEFAULT_GROUPS).not.toContain(group);
    for (const group of PAID_GROUPS) expect(OPT_IN_GROUPS).toContain(group);
  });

  it("refuses an unknown group before reading or calling anything", async () => {
    const { code, output } = await check(["nonexistent"]);
    expect(code).toBe(2);
    expect(output).toContain("Unknown group(s): nonexistent");
    expect(fetchCalls).toEqual([]);
  });

  it("runs the default groups with every provider key set and calls no paid endpoint", async () => {
    await files(
      [
        "ASKFOLIO_LLM_API_KEY=sk-or-v1-0123456789abcdef",
        "ASKFOLIO_ANTHROPIC_API_KEY=sk-ant-api03-0123456789abcdef",
        "ASKFOLIO_JUDGE_API_KEY=sk-proj-0123456789abcdef",
        "ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA",
        "ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA",
      ],
      PROD_LINES,
    );
    const { output } = await check([]);
    expect(output).toContain("(no paid call)");
    expect(fetchCalls.length).toBeGreaterThan(0);
    for (const url of fetchCalls) {
      expect(url).not.toMatch(/openrouter\.ai|anthropic\.com|api\.openai\.com/);
      expect(url).not.toMatch(/\/chat\/completions|\/messages|\/decisions/);
    }
  });
});

describe("the development deployment", () => {
  it("is a SKIP when none of its variables is set", async () => {
    await files([], PROD_LINES);
    const { output } = await check(["convex"]);
    expect(line(output, "SKIP", "convex/dev")).toBe(true);
    expect(line(output, "SKIP", "convex/separation")).toBe(true);
    expect(fetchCalls.some((url) => url.includes(DEV_NAME))).toBe(false);
  });

  it("is a SKIP when its variables keep the template's placeholders", async () => {
    await files(
      [],
      [
        ...PROD_LINES,
        "OWNER_CONVEX_DEV_URL=https://replace-me.convex.cloud",
        "OWNER_CONVEX_DEV_DEPLOY_KEY='replace-me'",
        "OWNER_DEV_STATE_SECRET=replace-me",
      ],
    );
    const { output } = await check(["convex"]);
    expect(line(output, "SKIP", "convex/dev")).toBe(true);
  });

  it("is a FAIL when partly configured", async () => {
    await files([], [...PROD_LINES, `OWNER_CONVEX_DEV_URL=${DEV_URL}`]);
    const { code, output } = await check(["convex"]);
    expect(code).toBe(1);
    expect(line(output, "FAIL", "convex/dev")).toBe(true);
  });

  it("passes when configured and distinct from production", async () => {
    await files([], [...PROD_LINES, ...DEV_LINES]);
    const { code, output } = await check(["convex"]);
    expect(line(output, "PASS", "convex/dev")).toBe(true);
    expect(line(output, "PASS", "convex/separation")).toBe(true);
    expect(code).toBe(0);
  });

  it("is a FAIL when it is the production deployment", async () => {
    await files(
      [],
      [
        ...PROD_LINES,
        `OWNER_CONVEX_DEV_URL=${PROD_URL}`,
        `OWNER_CONVEX_DEV_DEPLOY_KEY='${DEV_KEY}'`,
        `OWNER_DEV_STATE_SECRET=${DEV_SECRET}`,
      ],
    );
    const { code, output } = await check(["convex"]);
    expect(code).toBe(1);
    expect(line(output, "FAIL", "convex/separation")).toBe(true);
  });
});

describe("two deployments", () => {
  it("is a FAIL when they share one state secret", async () => {
    await files(
      [],
      [
        ...PROD_LINES,
        `OWNER_CONVEX_DEV_URL=${DEV_URL}`,
        `OWNER_CONVEX_DEV_DEPLOY_KEY='${DEV_KEY}'`,
        `OWNER_DEV_STATE_SECRET=${PROD_SECRET}`,
      ],
    );
    const { code, output } = await check(["convex"]);
    expect(code).toBe(1);
    expect(line(output, "FAIL", "convex/separation")).toBe(true);
  });
});

describe("the local .env", () => {
  it("is a FAIL when it points at the production deployment", async () => {
    await files(
      [`ASKFOLIO_STATE_URL=${PROD_URL}`, `ASKFOLIO_STATE_SECRET=${PROD_SECRET}`],
      PROD_LINES,
    );
    const { code, output } = await check(["convex"]);
    expect(code).toBe(1);
    expect(line(output, "FAIL", "convex/local-env")).toBe(true);
  });

  it("is a FAIL when it names a deployment and no development deployment is configured", async () => {
    await files(
      [`ASKFOLIO_STATE_URL=${DEV_URL}`, `ASKFOLIO_STATE_SECRET=${DEV_SECRET}`],
      PROD_LINES,
    );
    const { code, output } = await check(["convex"]);
    expect(code).toBe(1);
    expect(line(output, "SKIP", "convex/dev")).toBe(true);
    expect(line(output, "FAIL", "convex/local-env")).toBe(true);
  });

  it("passes when it leaves the state in memory", async () => {
    await files(["ASKFOLIO_STATE_URL="], PROD_LINES);
    const { output } = await check(["convex"]);
    expect(line(output, "PASS", "convex/local-env")).toBe(true);
  });
});

describe("the eval group", () => {
  it("accepts a custom budget above one turn's reservation and refuses one the service cannot use", async () => {
    const env = (budget: string) => [
      "ASKFOLIO_ENV=development",
      "ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=250",
      `ASKFOLIO_DAILY_BUDGET_USD=${budget}`,
      `ASKFOLIO_VISITOR_DAILY_BUDGET_USD=${budget}`,
    ];
    await files(env("3.25"), []);
    const custom = await check(["eval"]);
    expect(custom.code).toBe(0);
    expect(line(custom.output, "PASS", "eval/daily-budget")).toBe(true);
    for (const budget of ["0.05", "0.0500004", "1e3", "9007199254740993"]) {
      await files(env(budget), []);
      const refused = await check(["eval"]);
      expect(line(refused.output, "FAIL", "eval/daily-budget"), budget).toBe(true);
    }
  });
});

describe("the Fly region", () => {
  const owner = (region: string, expression: string) => [
    "OWNER_FLY_APP=demo-app",
    `OWNER_FLY_REGION=${region}`,
    `OWNER_FLY_REGION_EXPRESSION=${expression}`,
    "ASKFOLIO_PUBLIC_URL=https://demo-app.fly.dev",
  ];

  it("comes from OWNER_FLY_REGION, and the expression may start with it", async () => {
    await files([], owner("ams", "ams,eu"));
    const { output } = await check(["fly"]);
    expect(line(output, "PASS", "fly/region")).toBe(true);
    expect(line(output, "PASS", "fly/region-expression")).toBe(true);
  });

  it("is a FAIL when the expression does not start with OWNER_FLY_REGION", async () => {
    await files([], owner("ams", "cdg,eu"));
    const { output } = await check(["fly"]);
    expect(line(output, "FAIL", "fly/region-expression")).toBe(true);
  });
});

describe("the output", () => {
  it("masks secrets and what identifies the deployment", async () => {
    await files([], [...PROD_LINES, ...DEV_LINES]);
    const { output } = await check(["convex"]);
    expect(line(output, "PASS", "convex/prod-deploy-key")).toBe(true);
    expect(line(output, "PASS", "convex/prod-state-secret")).toBe(true);
    for (const value of [PROD_TOKEN, PROD_KEY, PROD_SECRET, DEV_SECRET, PROD_NAME, DEV_NAME])
      expect(output).not.toContain(value);
  });
});
