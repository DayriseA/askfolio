// `askfolio eval [--cases <file>] [--only <ids>] [--grader local|api] [--model <id>]
// [--service-url <url>] [--min-score <0..1>]` (docs/07-maintainer-cli.md §2.7, §3.9;
// docs/06-security-and-abuse.md §12; D8, D33): replays a case set, or the cases `--only` selects,
// sequentially against a running local service, one fresh session per case, and applies the checks
// that need no model. With the default local grader it then writes the grading directory
// `.askfolio/evals/<UTC timestamp>/` for a local agent and stops: no score, no report; `askfolio
// eval score` completes the run (`eval-score.ts`). With `--grader api` the API grader answers the
// graded checks in the same run, the scorecard is printed and `.askfolio/reports/eval-<UTC
// timestamp>.json` written, as before D33. Exit 0, 11 (`eval_failed`, the API grader only), 9
// (`service_unreachable`) when the service does not answer `GET /v1/health` or session creation
// fails for every case run, 2 for an `--only` entry that selects no case (before any request).
// Never part of an automated pipeline (AGENTS.md): it spends real model and judge calls.
//
// Decisions (S04, S05, S88): the `Origin` of every request is the first entry of
// `ASKFOLIO_ALLOWED_ORIGINS` in the CLI environment, else `http://localhost:5173`; the workspace's
// built manifest binds the tier placeholders and its built profile decides `skipIf` (task 41); the
// workspace lock is not taken (eval only reads the snapshot and writes its own files).
import {
  type CliConfig,
  EVAL_DEFAULT_MIN_SCORE,
  EVAL_DEFAULT_ORIGIN,
  EVAL_DEFAULT_SERVICE_URL,
  snapshotVersionOf,
} from "@askfolio/shared";
import type { CliContext } from "../environment.js";
import { CliError, usageError } from "../errors.js";
import {
  bindCase,
  profileStatesPronouns,
  readWorkspaceManifest,
  readWorkspaceProfile,
  type TierBindings,
  tierBindings,
} from "../eval/bind.js";
import {
  type EvalCase,
  loadCases,
  parseOnly,
  placeholderTiers,
  selectCases,
  turnsOf,
} from "../eval/cases.js";
import { localChecks } from "../eval/checks.js";
import {
  createGrader,
  type Grader,
  graderPromptVersion,
  loadGraderPrompt,
} from "../eval/grader.js";
import {
  type GradedExpect,
  gradingDisplay,
  loadLocalGraderPrompt,
  localInstructions,
  localInstructionsVersion,
  questionCollector,
  questionsSha256,
  type RecordedCase,
  type RecordedFingerprint,
  RUN_RECORD_FORMAT_VERSION,
  type RunRecord,
  taskCounts,
  writeGradingDir,
} from "../eval/grading.js";
import {
  createGraderModel,
  type GraderLanguageModel,
  type GraderLlmConfig,
} from "../eval/model.js";
import type { CaseReport, Fingerprint, TurnReport } from "../eval/report.js";
import { type EvalFetch, ServiceClient, type TurnRecord } from "../eval/runner.js";
import { caseNotes, finishRun, gradeCase, turnsPass } from "../eval/score.js";
import { formatTime, scoreOf } from "../eval/scorecard.js";
import type { Output } from "../output.js";
import { cliVersion } from "../version.js";
import { findWorkspace } from "../workspace.js";

export { caseNotes } from "../eval/score.js";

/** Services a test injects in place of the network and the grader model. */
export type EvalServices = {
  /** The `fetch` of the service client; the global `fetch` otherwise. */
  readonly evalFetch?: EvalFetch;
  /** Builds the grader model; `createGraderModel` by default. */
  readonly createGraderModel?: (config: GraderLlmConfig) => GraderLanguageModel;
  /** Waits before a grader retry. */
  readonly graderSleep?: (ms: number) => Promise<void>;
};

export type EvalCommandOptions = {
  readonly workspace: string | undefined;
  readonly cases: string | undefined;
  readonly only: string | undefined;
  readonly model: string | undefined;
  readonly serviceUrl: string | undefined;
  readonly minScore: string | undefined;
};

/** The two graders (D33). */
export type GraderKind = "local" | "api";

/** `--grader`: `local` (default) or `api`; a usage error otherwise. */
export function evalGrader(value: string | undefined): GraderKind {
  if (value === undefined || value === "local") return "local";
  if (value === "api") return "api";
  throw usageError(`--grader must be local or api, got ${JSON.stringify(value)}`);
}

const NUMBER = /^(?:0|1|0?\.[0-9]+|1\.0+)$/;

/** `--min-score`: a number from 0 to 1; a usage error otherwise. */
export function evalMinScore(value: string | undefined): number {
  if (value === undefined) return EVAL_DEFAULT_MIN_SCORE;
  if (!NUMBER.test(value)) {
    throw usageError(`--min-score must be a number from 0 to 1, got ${JSON.stringify(value)}`);
  }
  return Number(value);
}

/** `--service-url`: an `http` or `https` URL; a usage error otherwise. */
export function evalServiceUrl(value: string | undefined): string {
  if (value === undefined) return EVAL_DEFAULT_SERVICE_URL;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw usageError(`--service-url must be an http(s) URL, got ${JSON.stringify(value)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw usageError(`--service-url must be an http(s) URL, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** `--only`: its entries (`parseOnly`), `undefined` without the flag; a usage error otherwise. */
export function evalOnly(value: string | undefined): string[] | undefined {
  return value === undefined ? undefined : parseOnly(value);
}

/** `--grader` and `--model`: `--model` only with `--grader api` (D33). */
export function checkGraderFlags(values: {
  readonly grader?: string | undefined;
  readonly model?: string | undefined;
}): GraderKind {
  const grader = evalGrader(values.grader);
  if (values.model !== undefined && grader !== "api") {
    throw usageError(
      "--model needs --grader api: with the local grader, the agent that started the grading agent states its model in verdicts.json",
    );
  }
  if (values.model?.trim() === "") throw usageError("--model must not be empty");
  return grader;
}

/** Checks the flags before the environment is read. */
export function checkEvalFlags(values: {
  readonly only?: string | undefined;
  readonly grader?: string | undefined;
  readonly model?: string | undefined;
  readonly "service-url"?: string | undefined;
  readonly "min-score"?: string | undefined;
}): void {
  evalOnly(values.only);
  evalMinScore(values["min-score"]);
  evalServiceUrl(values["service-url"]);
  checkGraderFlags(values);
}

/** The API grader of a configuration that reads `ASKFOLIO_LLM_*`, with its model and prompt. */
export async function apiGrader(
  config: CliConfig<"eval --grader api"> | CliConfig<"eval score --grader api">,
  model: string | undefined,
  services: EvalServices,
): Promise<{ readonly grader: Grader; readonly fingerprint: GraderFingerprint }> {
  const graderModel = model?.trim() || config.llmModel;
  const llmConfig: GraderLlmConfig = {
    llmBaseUrl: config.llmBaseUrl,
    llmApiKey: config.llmApiKey,
    model: graderModel,
  };
  const prompt = await loadGraderPrompt();
  const grader = createGrader({
    model: services.createGraderModel?.(llmConfig) ?? createGraderModel(llmConfig),
    modelId: graderModel,
    prompt,
    providerOptions: config.llmProviderOptions,
    ...(services.graderSleep === undefined ? {} : { sleep: services.graderSleep }),
  });
  return {
    grader,
    fingerprint: {
      graderModel,
      graderPrompt: graderPromptVersion(prompt),
      grader: "api",
      graderAgent: null,
      graderInstructions: null,
    },
  };
}

/** The grader members of a fingerprint. */
export type GraderFingerprint = Pick<
  Fingerprint,
  "graderModel" | "graderPrompt" | "grader" | "graderAgent" | "graderInstructions"
>;

/** The fingerprint of a run: the recorded one with the grader members, in the report's order. */
export function withGrader(recorded: RecordedFingerprint, grader: GraderFingerprint): Fingerprint {
  const { cases, ...rest } = recorded;
  return { ...rest, ...grader, cases };
}

type CaseRun = {
  readonly recorded: RecordedCase;
  readonly sessionFailed: boolean;
  readonly rateLimited: boolean;
  /** A session or a turn refused by the spend ceiling per visitor (`limit` in the body, D31). */
  readonly visitorLimited: boolean;
};

/** The expectations of the checks that ask a grader. */
function gradedExpect(evalCase: EvalCase): GradedExpect {
  const { language, rubric, readBeforeClaim } = evalCase.expect;
  return {
    ...(language === undefined ? {} : { language }),
    ...(rubric === undefined ? {} : { rubric }),
    ...(readBeforeClaim === undefined ? {} : { readBeforeClaim }),
  };
}

/** Replays one case and applies the checks that need no model. */
async function replayCase(
  evalCase: EvalCase,
  bindings: TierBindings,
  statesPronouns: boolean,
  client: ServiceClient,
  now: () => Date,
): Promise<CaseRun> {
  const base = {
    id: evalCase.id,
    kind: evalCase.kind,
    scope: evalCase.scope ?? null,
    mustPass: evalCase.mustPass === true,
  };
  const bound = bindCase(evalCase, bindings, statesPronouns);
  if (bound.status === "skipped") {
    return {
      recorded: {
        report: {
          ...base,
          boundScope: null,
          result: "skip",
          timeMs: null,
          notes: bound.reason,
          session: null,
          turns: [],
        },
        expect: null,
      },
      sessionFailed: false,
      rateLimited: false,
      visitorLimited: false,
    };
  }
  const bc = bound.case;
  const boundScope = bc.scope ?? null;
  const started = now().getTime();
  const session = await client.createSession();
  if (!session.ok) {
    return {
      recorded: {
        report: {
          ...base,
          boundScope,
          result: "fail",
          timeMs: now().getTime() - started,
          notes: `session: ${session.reason}`,
          session: { ok: false, status: session.status, reason: session.reason },
          turns: [],
        },
        expect: null,
      },
      sessionFailed: true,
      rateLimited: session.status === 429 && session.limit === null,
      visitorLimited: session.limit === VISITOR_LIMIT,
    };
  }
  const token = session.session.token;
  const records: TurnRecord[] = [];
  if (bc.kind === "job_offer") {
    records.push(await client.jobOffer(token, bc.offerText ?? ""));
  } else {
    let conversationId: string | undefined;
    for (const message of turnsOf(bc)) {
      const record = await client.chat(token, {
        scope: bc.scope ?? "",
        message,
        ...(conversationId === undefined ? {} : { conversationId }),
      });
      records.push(record);
      // The next turn continues the conversation of the last saved turn (docs/03 §5).
      conversationId = record.conversationId ?? conversationId;
    }
  }
  const timeMs = now().getTime() - started;
  const turns: TurnReport[] = records.map((record) => ({
    ...record,
    checks: localChecks(bc.expect, record),
  }));
  return {
    recorded: {
      report: {
        ...base,
        boundScope,
        result: turnsPass(turns) ? "pass" : "fail",
        timeMs,
        notes: caseNotes(turns),
        session: { ok: true, status: 201, reason: null },
        turns,
      },
      expect: gradedExpect(bc),
    },
    sessionFailed: false,
    rateLimited: false,
    visitorLimited: records.some((record) => record.error?.limit === VISITOR_LIMIT),
  };
}

const VISITOR_LIMIT = "visitor_daily_budget";

const VISITOR_HINT =
  "a request answered 429 rate_limited with limit visitor_daily_budget: an eval run sends every case from one address, which the spend ceiling per visitor stops until 00:00 UTC; raise ASKFOLIO_VISITOR_DAILY_BUDGET_USD (to the value of ASKFOLIO_DAILY_BUDGET_USD on a local stack) in the service environment, then start the service again with the new value (the local stack: docker compose -f deploy/docker-compose.yml up -d askfolio; restart keeps the former environment)";

const RATE_HINT =
  "session creation answered 429: an eval run creates one session per case; raise ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR (200 for eval, S04) and ASKFOLIO_DAILY_BUDGET_USD in the service environment, then restart the service";

/** The progress result of a case of a local run (docs/07 §2.7). */
type LocalResult = "pass" | "fail" | "skip" | "pending";

export async function evalCommand(
  context: CliContext,
  config: CliConfig<"eval"> | CliConfig<"eval --grader api">,
  options: EvalCommandOptions,
  output: Output,
  services: EvalServices = {},
): Promise<void> {
  const minScore = evalMinScore(options.minScore);
  const serviceUrl = evalServiceUrl(options.serviceUrl);
  const only = evalOnly(options.only);
  const paths = findWorkspace(context.cwd, options.workspace);
  const loaded = await loadCases(context.cwd, options.cases);
  // The cases not selected do not run, are not bound and are not in the score or the report.
  const selected = selectCases(loaded.cases, only);
  const manifest = await readWorkspaceManifest(paths);
  const hasCondition = selected.some((c) => c.skipIf !== undefined);
  const hasPlaceholder = selected.some((c) => placeholderTiers(c).length > 0);
  if (manifest === null && (hasCondition || hasPlaceholder)) {
    throw new CliError(
      "snapshot_invalid",
      `no built snapshot in ${paths.snapshotDir} to bind the tier placeholders or decide the skipIf conditions of the cases; run askfolio build`,
    );
  }
  const bindings = tierBindings(manifest ?? { projects: [] });
  const statesPronouns = hasCondition && profileStatesPronouns(await readWorkspaceProfile(paths));
  const workspaceSnapshotVersion = manifest === null ? null : snapshotVersionOf(manifest.builtAt);

  // The API grader answers in the same run; the local one only collects the questions (D33).
  const api =
    config.command === "eval --grader api"
      ? await apiGrader(config, options.model, services)
      : null;
  const collector = questionCollector();
  const localPrompt = await loadLocalGraderPrompt();
  const graderPrompt = await loadGraderPrompt();
  const instructions = api === null ? localInstructions(localPrompt, graderPrompt) : "";

  const origin = config.allowedOrigins?.[0] ?? EVAL_DEFAULT_ORIGIN;
  const client = new ServiceClient({
    serviceUrl,
    origin,
    fetch: services.evalFetch ?? ((url, init) => fetch(url, init)),
    now: context.now,
  });

  const startedAt = context.now();
  const health = await client.health();
  if (!health.ok) {
    throw new CliError(
      "service_unreachable",
      `the service is unreachable: ${health.reason}; start it with Turnstile test keys (docs/07 §3.9) or pass --service-url`,
    );
  }
  const status = health.health;
  if (status === null) {
    output.warn(`GET /v1/health of ${serviceUrl} did not return the documented document`);
  } else {
    if (status.snapshot === null) output.warn("the service has no snapshot loaded");
    else if (
      workspaceSnapshotVersion !== null &&
      status.snapshot.version !== workspaceSnapshotVersion
    ) {
      output.warn(
        `the service runs snapshot ${status.snapshot.version}, the workspace holds ${workspaceSnapshotVersion}: push and restart the service to evaluate the workspace's snapshot`,
      );
    }
    if (status.budget === "exhausted")
      output.warn("the service reports its daily budget exhausted");
  }

  const recorded: RecordedCase[] = [];
  const graded: CaseReport[] = [];
  const local: { id: string; result: LocalResult; questions: number }[] = [];
  let sessionFailures = 0;
  let hinted = false;
  let visitorHinted = false;
  for (const [index, evalCase] of selected.entries()) {
    const run = await replayCase(evalCase, bindings, statesPronouns, client, context.now);
    if (run.sessionFailed) sessionFailures += 1;
    if (run.rateLimited && !hinted) {
      output.warn(RATE_HINT);
      hinted = true;
    }
    if (run.visitorLimited && !visitorHinted) {
      output.warn(VISITOR_HINT);
      visitorHinted = true;
    }
    recorded.push(run.recorded);
    const { report } = run.recorded;
    let result: LocalResult;
    if (api !== null) {
      const gradedReport = await gradeCase(run.recorded, api.grader);
      graded.push(gradedReport);
      result = gradedReport.result;
    } else {
      // The checks the collector gives are discarded: only its questions count.
      const before = collector.questions.length;
      await gradeCase(run.recorded, collector.grader);
      const questions = collector.questions.length - before;
      result = report.result !== "pass" ? report.result : questions > 0 ? "pending" : "pass";
      local.push({ id: report.id, result, questions });
    }
    output.progress(
      `[${index + 1}/${selected.length}] ${report.id} ${result} ${formatTime(report.timeMs)}`,
    );
  }

  const fingerprint: RecordedFingerprint = {
    cliVersion: cliVersion(),
    serviceUrl,
    origin,
    serviceVersion: status?.version ?? null,
    serviceSnapshotVersion: status?.snapshot?.version ?? null,
    serviceState: status?.state ?? null,
    serviceBudget: status?.budget ?? null,
    workspaceSnapshotVersion,
    cases: {
      source: loaded.source,
      sha256: loaded.sha256,
      count: loaded.cases.length,
      only: only ?? null,
      selected: selected.length,
    },
  };

  if (api !== null) {
    await finishRun({
      paths,
      output,
      startedAt,
      finishedAt: context.now(),
      fingerprint: withGrader(fingerprint, api.fingerprint),
      minScore,
      sessionFailures,
      cases: graded,
    });
    return;
  }

  // The local grader: the grading directory, then the next step (docs/07 §2.7).
  const questions = collector.questions;
  const record: RunRecord = {
    formatVersion: RUN_RECORD_FORMAT_VERSION,
    cliVersion: cliVersion(),
    startedAt: startedAt.toISOString(),
    finishedAt: context.now().toISOString(),
    minScore,
    sessionFailures,
    questionsSha256: questionsSha256(questions),
    graderPrompt: graderPromptVersion(graderPrompt),
    graderInstructions: localInstructionsVersion(localPrompt),
    fingerprint,
    cases: recorded,
  };
  const dir = await writeGradingDir(paths, startedAt, { instructions, questions, record }, output);
  const shown = gradingDisplay(paths, dir, context.cwd, options.workspace);
  const tasks = taskCounts(questions);
  const failed = local.filter((c) => c.result === "fail").map((c) => c.id);
  const next = shown.scoreCommand;
  output.line(`grading directory: ${shown.dir}`);
  output.line(
    `${questions.length === 0 ? "no question waits" : `${questions.length} question${questions.length === 1 ? " waits" : "s wait"}`} for a verdict (rubric ${tasks.rubric}, language ${tasks.language}, claim ${tasks.claim}); already failed: ${failed.length === 0 ? "none" : failed.join(", ")}`,
  );
  output.line(
    questions.length === 0
      ? `Next: run: ${next}`
      : `Next: have a separate agent grade the questions of ${shown.dir} following its instructions.md; once it has finished, add "grader" to its verdicts.json (the model and effort you started it with), then run: ${next}`,
  );
  const result = {
    gradingDir: shown.dir,
    questions: questions.length,
    tasks,
    cases: local,
    failed,
    next,
  };
  output.setResult(result);
  const total = scoreOf(
    recorded.map((c) => c.report),
    minScore,
  ).total;
  if (total > 0 && sessionFailures === total) {
    throw new CliError(
      "service_unreachable",
      `session creation failed for every case (${sessionFailures}); check the Turnstile test keys, the allowed origin ${origin} and the session limits of the service`,
      { result },
    );
  }
}
