// The command dispatcher of `askfolio` (docs/07-maintainer-cli.md §1, §2): global flags, argument
// parsing with `node:util` `parseArgs`, one handler per command, and the mapping of every
// failure to its exit code (errors.ts). `run` never throws and never exits the process: it returns
// the exit code, so tests run the CLI in-process with an injected context.
import { parseArgs } from "node:util";
import type { CliCommand, CliConfig } from "@askfolio/shared";
import type { BuildServices } from "./build/orchestrate.js";
import { build } from "./commands/build.js";
import { cardCheck, cardPrepare, checkCardSelection } from "./commands/card.js";
import { checkEvalFlags, checkGraderFlags, evalCommand, evalGrader } from "./commands/eval.js";
import { evalScoreCommand } from "./commands/eval-score.js";
import {
  guide,
  HEADLESS_GUIDE_URL,
  HEADLESS_TOPIC,
  INTEGRATION_GUIDE_URL,
  INTEGRATION_TOPIC,
} from "./commands/guide.js";
import { init } from "./commands/init.js";
import { type LogExportServices, logExport, logExportFormat } from "./commands/log-export.js";
import { projectAdd } from "./commands/project-add.js";
import { projectRemove } from "./commands/project-remove.js";
import { projectUpdate } from "./commands/project-update.js";
import { type PushServices, push } from "./commands/push.js";
import { type CliContext, loadCliConfig } from "./environment.js";
import { CliError, type ExitCode, usageError } from "./errors.js";
import type { EvalServices } from "./eval/grader.js";
import { guardStream, Output } from "./output.js";
import { cliVersion } from "./version.js";

/** Every flag of every command, with its type; each command accepts the global ones plus its own. */
const OPTIONS = {
  workspace: { type: "string" },
  verbose: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  "owner-name": { type: "string" },
  "owner-email": { type: "string", multiple: true },
  source: { type: "string" },
  tier: { type: "string" },
  ref: { type: "string" },
  title: { type: "string" },
  all: { type: "boolean" },
  project: { type: "string", multiple: true },
  force: { type: "boolean" },
  "no-cards": { type: "boolean" },
  target: { type: "string" },
  "dry-run": { type: "boolean" },
  "base-image": { type: "string" },
  "fly-config": { type: "string" },
  format: { type: "string" },
  cases: { type: "string" },
  only: { type: "string" },
  grader: { type: "string" },
  model: { type: "string" },
  "service-url": { type: "string" },
  "min-score": { type: "string" },
} as const;

type OptionName = keyof typeof OPTIONS;
type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>
>["values"];

const GLOBAL_OPTIONS: readonly OptionName[] = ["workspace", "verbose", "json", "help", "version"];

type CommandSpec = {
  readonly name: string;
  /** The command name of `parseCliConfig`; for `eval`, it depends on `--grader` (D10). */
  readonly configCommand: CliCommand | ((values: Values) => CliCommand);
  readonly options: readonly OptionName[];
  /** Positional arguments after the command words: names, and how many are required. */
  readonly positionals: readonly string[];
  readonly required: number;
  /** The last positional repeats (`<id>...`). */
  readonly variadic?: true;
  readonly usage: string;
  /** `--json` has no effect: the command writes its own machine-readable output (`log export`). */
  readonly ignoresJson?: true;
  /**
   * The command reads no variable, so the environment is not validated at all (`guide`, docs/07
   * §2.11): an invalid `ASKFOLIO_*` value cannot make it fail, as for `--help`.
   */
  readonly configFree?: true;
  /** Checks the flag values before the environment is read, so a usage error is reported first. */
  readonly check?: (values: Values, positionals: readonly string[]) => void;
  readonly run: (
    context: CliContext,
    values: Values,
    positionals: readonly string[],
    output: Output,
    command: { readonly config: CliConfig | null; readonly services: RunServices },
  ) => Promise<void>;
};

/** Services a programmatic caller (tests) injects; a process run uses the defaults. */
export type RunServices = BuildServices & PushServices & LogExportServices & EvalServices;

function requireOption(values: Values, name: "source" | "tier", command: string): string {
  const value = values[name];
  if (value === undefined) throw usageError(`${command} needs --${name}`);
  return value;
}

const COMMANDS: readonly CommandSpec[] = [
  {
    name: "init",
    configCommand: "init",
    options: ["owner-name", "owner-email"],
    positionals: [],
    required: 0,
    usage: "askfolio init [--owner-name <name>] [--owner-email <email>]...",
    run: (context, values, _positionals, output) =>
      init(
        context,
        {
          workspace: values.workspace,
          ownerName: values["owner-name"],
          ownerEmails: values["owner-email"] ?? [],
        },
        output,
      ),
  },
  {
    name: "build",
    configCommand: "build",
    options: ["project", "force", "no-cards"],
    positionals: [],
    required: 0,
    usage:
      "askfolio build [--project <id>]... [--force] [--no-cards]\n  (takes each card to write from .askfolio/cards/<id>/card.json; no model call)",
    run: (context, values, _positionals, output, command) =>
      build(
        context,
        {
          workspace: values.workspace,
          projects: values.project ?? [],
          force: values.force === true,
          cards: values["no-cards"] === true ? "none" : "local",
        },
        output,
        command.services,
      ),
  },
  {
    name: "card prepare",
    configCommand: "card",
    options: ["all"],
    positionals: ["<id>..."],
    required: 0,
    variadic: true,
    usage:
      "askfolio card prepare (<id>... | --all)\n  (fetches, filters and scans each project into .askfolio/cards/<id>/ for a local agent; no model call)",
    check: (values, positionals) => {
      checkCardSelection("card prepare", positionals, values.all === true);
    },
    run: (context, values, positionals, output, command) =>
      cardPrepare(
        context,
        { workspace: values.workspace, ids: positionals, all: values.all === true },
        output,
        command.services,
      ),
  },
  {
    name: "card check",
    configCommand: "card",
    options: ["all"],
    positionals: ["<id>..."],
    required: 0,
    variadic: true,
    usage:
      "askfolio card check (<id>... | --all)\n  (runs the build's checks on .askfolio/cards/<id>/card.json and lists every error; no model call)",
    check: (values, positionals) => {
      checkCardSelection("card check", positionals, values.all === true);
    },
    run: (context, values, positionals, output, command) =>
      cardCheck(
        context,
        { workspace: values.workspace, ids: positionals, all: values.all === true },
        output,
        command.services,
      ),
  },
  {
    name: "push",
    configCommand: "push",
    options: ["target", "dry-run", "force", "base-image", "fly-config"],
    positionals: [],
    required: 0,
    usage:
      "askfolio push --target (local:<dir> | fly:<app>) [--dry-run] [--force] [--base-image <ref>] [--fly-config <path>]\n  (fly: needs Docker, flyctl logged in and CONVEX_DEPLOY_KEY for the Convex CLI)",
    run: (context, values, _positionals, output, command) =>
      push(
        context,
        command.config as CliConfig<"push">,
        {
          workspace: values.workspace,
          target: values.target,
          dryRun: values["dry-run"] === true,
          force: values.force === true,
          baseImage: values["base-image"],
          flyConfig: values["fly-config"],
        },
        output,
        command.services,
      ),
  },
  {
    name: "project add",
    configCommand: "project",
    options: ["source", "tier", "ref", "title"],
    positionals: ["<id>"],
    required: 1,
    usage:
      "askfolio project add <id> --source <url|path> --tier <public|private|summary-only> [--ref <ref>] [--title <title>]\n  (a relative --source path resolves against the workspace root)",
    run: (context, values, positionals, output) =>
      projectAdd(
        context,
        {
          workspace: values.workspace,
          id: positionals[0] ?? "",
          source: requireOption(values, "source", "project add"),
          tier: requireOption(values, "tier", "project add"),
          ref: values.ref,
          title: values.title,
        },
        output,
      ),
  },
  {
    name: "project update",
    configCommand: "project",
    options: ["ref", "all"],
    positionals: ["<id>"],
    required: 0,
    usage: "askfolio project update (<id> | --all) [--ref <ref>]",
    run: (context, values, positionals, output) =>
      projectUpdate(
        context,
        {
          workspace: values.workspace,
          id: positionals[0],
          all: values.all === true,
          ref: values.ref,
        },
        output,
      ),
  },
  {
    name: "project remove",
    configCommand: "project",
    options: [],
    positionals: ["<id>"],
    required: 1,
    usage: "askfolio project remove <id>",
    run: (context, values, positionals, output) =>
      projectRemove(context, { workspace: values.workspace, id: positionals[0] ?? "" }, output),
  },
  {
    name: "eval",
    configCommand: (values) => (evalGrader(values.grader) === "api" ? "eval --grader api" : "eval"),
    options: ["cases", "only", "grader", "model", "service-url", "min-score"],
    positionals: [],
    required: 0,
    usage:
      "askfolio eval [--cases <file>] [--only <ids>] [--grader local|api] [--model <id>] [--service-url <url>] [--min-score <0..1>]\n  (--only: case ids or categories, comma-separated, for example A,J4,P)\n  (against a running local service with Turnstile test keys; spends model and judge calls)\n  (local grader, the default: writes .askfolio/evals/<timestamp>/ for a local agent, then askfolio eval score;\n   --grader api: graded in the same run through ASKFOLIO_LLM_*, --model only with it)",
    check: (values) => {
      checkEvalFlags(values);
    },
    run: (context, values, _positionals, output, command) =>
      evalCommand(
        context,
        command.config as CliConfig<"eval"> | CliConfig<"eval --grader api">,
        {
          workspace: values.workspace,
          cases: values.cases,
          only: values.only,
          model: values.model,
          serviceUrl: values["service-url"],
          minScore: values["min-score"],
        },
        output,
        command.services,
      ),
  },
  {
    name: "eval score",
    configCommand: (values) =>
      evalGrader(values.grader) === "api" ? "eval score --grader api" : "eval score",
    options: ["grader", "model"],
    positionals: ["<directory>"],
    required: 0,
    usage:
      "askfolio eval score [<directory>] [--grader local|api] [--model <id>]\n  (scores a grading directory of askfolio eval, the latest of .askfolio/evals/ by default, from its verdicts.json;\n   --grader api: asks the API grader instead, through ASKFOLIO_LLM_*; no service request)",
    check: (values) => {
      checkGraderFlags(values);
    },
    run: (context, values, positionals, output, command) =>
      evalScoreCommand(
        context,
        command.config as CliConfig<"eval score"> | CliConfig<"eval score --grader api">,
        { workspace: values.workspace, directory: positionals[0], model: values.model },
        output,
        command.services,
      ),
  },
  {
    name: "log export",
    configCommand: "log export",
    options: ["format"],
    positionals: [],
    required: 0,
    usage:
      "askfolio log export [--format json|csv]\n  (reads ASKFOLIO_STATE_URL and ASKFOLIO_STATE_SECRET; needs no workspace; --json has no effect)",
    ignoresJson: true,
    check: (values) => {
      logExportFormat(values.format);
    },
    run: (context, values, _positionals, output, command) =>
      logExport(
        context,
        command.config as CliConfig<"log export">,
        { format: values.format },
        output,
        command.services,
      ),
  },
  {
    name: "guide",
    configCommand: "guide",
    options: [],
    positionals: ["<topic>"],
    required: 0,
    usage:
      "askfolio guide [integration | headless]\n  (prints the operator guide, docs/12-operator-guide.md; with integration the integration guide, docs/13-integration-guide.md; with headless the headless client's guide, docs/14-headless-client.md; needs no workspace; --json has no effect)",
    ignoresJson: true,
    configFree: true,
    check: (_values, positionals) => {
      const topic = positionals[0];
      if (topic !== undefined && topic !== INTEGRATION_TOPIC && topic !== HEADLESS_TOPIC) {
        throw usageError(
          `unknown guide ${JSON.stringify(topic)}\nUsage: askfolio guide [integration | headless]`,
        );
      }
    },
    run: async (context, _values, positionals) => {
      if (positionals[0] === INTEGRATION_TOPIC) {
        guide(context.stdout, INTEGRATION_GUIDE_URL, "integration guide");
      } else if (positionals[0] === HEADLESS_TOPIC) {
        guide(context.stdout, HEADLESS_GUIDE_URL, "headless client's guide");
      } else guide(context.stdout);
    },
  },
];

const GLOBAL_USAGE = [
  "Usage: askfolio [--workspace <dir>] [--verbose] [--json] <command> [options]",
  "",
  "Commands:",
  ...COMMANDS.map((command) => `  ${command.usage}`),
  "",
  "Global flags:",
  "  --workspace <dir>  workspace root (default: nearest ancestor with askfolio.yaml; init: current directory)",
  "  --verbose          debug logs on stderr",
  "  --json             one JSON document on stdout instead of human output",
  "  --help, --version",
].join("\n");

/** Command words that take a subcommand (`askfolio card check`). */
const COMMAND_GROUPS: readonly string[] = ["project", "log", "card"];

/** `askfolio <group> --help`: the usage of every subcommand of the group, or `null`. */
function groupUsage(word: string | undefined): string | null {
  if (word === undefined || !COMMAND_GROUPS.includes(word)) return null;
  return [
    `Usage: askfolio ${word} <subcommand> [options]`,
    "",
    "Subcommands:",
    ...COMMANDS.filter((command) => command.name.startsWith(`${word} `)).map(
      (command) => `  ${command.usage}`,
    ),
  ].join("\n");
}

/** `--json` is known before parsing succeeds, so that a usage error is reported as JSON too. */
function wantsJson(argv: readonly string[]): boolean {
  const end = argv.indexOf("--");
  return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
}

function findCommand(positionals: readonly string[]): { spec: CommandSpec; rest: string[] } {
  const [first, second] = positionals;
  if (first === undefined) throw usageError(`missing command\n${GLOBAL_USAGE}`);
  // `eval` is a command and `eval score` its subcommand (D10).
  const words = COMMAND_GROUPS.includes(first) || (first === "eval" && second === "score") ? 2 : 1;
  if (first === "project" && second === undefined) {
    throw usageError("missing project subcommand: add, update or remove");
  }
  if (first === "card" && second === undefined) {
    throw usageError("missing card subcommand: prepare or check");
  }
  if (first === "log" && second === undefined) throw usageError("missing log subcommand: export");
  const name = positionals.slice(0, words).join(" ");
  const spec = COMMANDS.find((command) => command.name === name);
  if (spec === undefined) throw usageError(`unknown command ${JSON.stringify(name)}`);
  return { spec, rest: positionals.slice(words) };
}

/** Runs `askfolio <argv>`; returns the exit code. */
export async function run(
  argv: readonly string[],
  context: CliContext,
  services: RunServices = {},
): Promise<ExitCode> {
  // A reader that closes the pipe (`askfolio build | head -1`) ends the output, not the command;
  // any other stream error stays an uncaught one.
  guardStream(context.stdout);
  guardStream(context.stderr);
  const output = new Output({
    json: wantsJson(argv),
    verbose: argv.includes("--verbose"),
    stdout: context.stdout,
    stderr: context.stderr,
  });
  return runCommand(argv, context, services, output);
}

async function runCommand(
  argv: readonly string[],
  context: CliContext,
  services: RunServices,
  output: Output,
): Promise<ExitCode> {
  try {
    let parsed: { values: Values; positionals: string[] };
    try {
      parsed = parseArgs({
        args: [...argv],
        options: OPTIONS,
        allowPositionals: true,
        strict: true,
      });
    } catch (error) {
      throw usageError((error as Error).message);
    }
    const { values, positionals } = parsed;

    if (values.version === true) {
      output.line(cliVersion());
      output.setResult({ version: cliVersion() });
      output.finish();
      return 0;
    }
    if (values.help === true && positionals.length === 0) {
      output.line(GLOBAL_USAGE);
      output.setResult({ usage: GLOBAL_USAGE });
      output.finish();
      return 0;
    }

    const group =
      values.help === true && positionals.length === 1 ? groupUsage(positionals[0]) : null;
    if (group !== null) {
      output.line(group);
      output.setResult({ usage: group });
      output.finish();
      return 0;
    }

    const { spec, rest } = findCommand(positionals);
    if (spec.ignoresJson === true) output.ignoreJson();
    if (values.help === true) {
      output.line(`Usage: ${spec.usage}`);
      output.setResult({ usage: spec.usage });
      output.finish();
      return 0;
    }
    for (const name of Object.keys(values) as OptionName[]) {
      if (!GLOBAL_OPTIONS.includes(name) && !spec.options.includes(name)) {
        throw usageError(`unknown flag --${name} for askfolio ${spec.name}\nUsage: ${spec.usage}`);
      }
    }
    if (rest.length < spec.required) {
      throw usageError(`missing argument ${spec.positionals[rest.length]}\nUsage: ${spec.usage}`);
    }
    if (spec.variadic !== true && rest.length > spec.positionals.length) {
      throw usageError(
        `unexpected argument ${JSON.stringify(rest[spec.positionals.length])}\nUsage: ${spec.usage}`,
      );
    }

    spec.check?.(values, rest);
    const configCommand =
      typeof spec.configCommand === "function" ? spec.configCommand(values) : spec.configCommand;
    const config =
      spec.configFree === true ? null : loadCliConfig(context.env, configCommand, output);
    await spec.run(context, values, rest, output, { config, services });
    output.finish();
    return 0;
  } catch (error) {
    if (error instanceof CliError) {
      output.fail(error.code, error.message, error.result);
      return error.exitCode;
    }
    output.debug((error as Error)?.stack ?? String(error));
    output.fail(
      "internal_error",
      `unexpected error: ${(error as Error)?.message ?? String(error)}`,
    );
    return 1;
  }
}
