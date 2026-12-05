// `askfolio eval [--cases <file>] [--only <ids>] [--model <id>] [--service-url <url>]
// [--min-score <0..1>]` (docs/07-maintainer-cli.md §2.7, §3.9; docs/06-security-and-abuse.md §12;
// D8): replays a case set, or the cases `--only` selects, sequentially against a running local
// service, one fresh session per case, checks every answer, prints the scorecard and writes
// `.askfolio/reports/eval-<UTC timestamp>.json`. Exit 0 when the score reaches `--min-score` and no
// must-pass case failed, 11 (`eval_failed`) otherwise, 9 (`service_unreachable`) when the service
// does not answer `GET /v1/health` or session creation fails for every case run, 2 for an `--only`
// entry that selects no case (before any request). Never part of an automated pipeline
// (AGENTS.md): it spends real model and judge calls.
//
// Decisions (S04, S05, S88): the `Origin` of every request is the first entry of
// `ASKFOLIO_ALLOWED_ORIGINS` in the CLI environment, else `http://localhost:5173`; the workspace's
// built manifest binds the tier placeholders and its built profile decides `skipIf` (task 41); the
// workspace lock is not taken (eval only reads the snapshot and writes its own report).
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
import { type CheckResult, gradedChecks, localChecks } from "../eval/checks.js";
import {
  createGrader,
  type Grader,
  graderPromptVersion,
  loadGraderPrompt,
} from "../eval/grader.js";
import {
  createGraderModel,
  type GraderLanguageModel,
  type GraderLlmConfig,
} from "../eval/model.js";
import {
  type CaseReport,
  EVAL_REPORT_FORMAT_VERSION,
  type EvalReport,
  type Fingerprint,
  type TurnReport,
  writeReport,
} from "../eval/report.js";
import { type EvalFetch, ServiceClient, type TurnRecord } from "../eval/runner.js";
import {
  type CaseFilter,
  formatScorecard,
  formatTime,
  reachesMin,
  scoreOf,
} from "../eval/scorecard.js";
import type { Output } from "../output.js";
import { cliVersion } from "../version.js";
import { findWorkspace } from "../workspace.js";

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

/** Checks the flags before the environment is read. */
export function checkEvalFlags(values: {
  readonly only?: string | undefined;
  readonly model?: string | undefined;
  readonly "service-url"?: string | undefined;
  readonly "min-score"?: string | undefined;
}): void {
  evalOnly(values.only);
  evalMinScore(values["min-score"]);
  evalServiceUrl(values["service-url"]);
  if (values.model?.trim() === "") throw usageError("--model must not be empty");
}

const JUDGED = new Set(["passed", "rewritten", "refused"]);

/** NOTES of a case: what the validation layer did, then every failed check. */
export function caseNotes(turns: readonly TurnReport[]): string {
  const info: string[] = [];
  if (turns.some((turn) => turn.validation !== null && JUDGED.has(turn.validation))) {
    info.push("judged");
  }
  const rewrites = turns.reduce((sum, turn) => sum + (turn.rewrites ?? 0), 0);
  if (rewrites > 0) info.push(`${rewrites} rewrite${rewrites === 1 ? "" : "s"}`);
  const refused = turns.filter((turn) => turn.validation === "refused").length;
  if (refused > 0) {
    info.push(turns.length === 1 ? "refused" : `${refused}/${turns.length} turns refused`);
  }
  const failures: string[] = [];
  turns.forEach((turn, index) => {
    for (const check of turn.checks) {
      if (check.pass || check.detail === null) continue;
      failures.push(turns.length === 1 ? check.detail : `turn ${index + 1}: ${check.detail}`);
    }
  });
  return [info.join(", "), failures.join("; ")].filter((part) => part !== "").join("; ");
}

async function checkTurn(
  evalCase: EvalCase,
  turn: TurnRecord,
  earlier: readonly TurnRecord[],
  grader: Grader,
): Promise<TurnReport> {
  const checks: CheckResult[] = [
    ...localChecks(evalCase.expect, turn),
    ...(await gradedChecks(evalCase.expect, turn, grader, earlier)),
  ];
  return { ...turn, checks };
}

type CaseRun = {
  readonly report: CaseReport;
  readonly sessionFailed: boolean;
  readonly rateLimited: boolean;
  /** A session or a turn refused by the spend ceiling per visitor (`limit` in the body, D31). */
  readonly visitorLimited: boolean;
};

async function runCase(
  evalCase: EvalCase,
  bindings: TierBindings,
  statesPronouns: boolean,
  client: ServiceClient,
  grader: Grader,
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
      report: {
        ...base,
        boundScope: null,
        result: "skip",
        timeMs: null,
        notes: bound.reason,
        session: null,
        turns: [],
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
      report: {
        ...base,
        boundScope,
        result: "fail",
        timeMs: now().getTime() - started,
        notes: `session: ${session.reason}`,
        session: { ok: false, status: session.status, reason: session.reason },
        turns: [],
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
  const turns: TurnReport[] = [];
  for (const [index, record] of records.entries()) {
    // The turns before it in the same conversation: `readBeforeClaim` counts their reads too.
    turns.push(await checkTurn(bc, record, records.slice(0, index), grader));
  }
  const pass = turns.length > 0 && turns.every((turn) => turn.checks.every((check) => check.pass));
  return {
    report: {
      ...base,
      boundScope,
      result: pass ? "pass" : "fail",
      timeMs,
      notes: caseNotes(turns),
      session: { ok: true, status: 201, reason: null },
      turns,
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

export async function evalCommand(
  context: CliContext,
  config: CliConfig<"eval">,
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
  const filter: CaseFilter | null =
    only === undefined ? null : { only, selected: selected.length, count: loaded.cases.length };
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

  const graderModel = options.model?.trim() || config.llmModel;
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

  const cases: CaseReport[] = [];
  let sessionFailures = 0;
  let hinted = false;
  let visitorHinted = false;
  for (const [index, evalCase] of selected.entries()) {
    const run = await runCase(evalCase, bindings, statesPronouns, client, grader, context.now);
    if (run.sessionFailed) sessionFailures += 1;
    if (run.rateLimited && !hinted) {
      output.warn(RATE_HINT);
      hinted = true;
    }
    if (run.visitorLimited && !visitorHinted) {
      output.warn(VISITOR_HINT);
      visitorHinted = true;
    }
    cases.push(run.report);
    output.progress(
      `[${index + 1}/${selected.length}] ${run.report.id} ${run.report.result} ${formatTime(run.report.timeMs)}`,
    );
  }

  const score = scoreOf(cases, minScore);
  const fingerprint: Fingerprint = {
    cliVersion: cliVersion(),
    serviceUrl,
    origin,
    serviceVersion: status?.version ?? null,
    serviceSnapshotVersion: status?.snapshot?.version ?? null,
    serviceState: status?.state ?? null,
    serviceBudget: status?.budget ?? null,
    workspaceSnapshotVersion,
    graderModel,
    graderPrompt: graderPromptVersion(prompt),
    cases: {
      source: loaded.source,
      sha256: loaded.sha256,
      count: loaded.cases.length,
      only: only ?? null,
      selected: selected.length,
    },
  };
  const report: EvalReport = {
    formatVersion: EVAL_REPORT_FORMAT_VERSION,
    startedAt: startedAt.toISOString(),
    finishedAt: context.now().toISOString(),
    fingerprint,
    score,
    cases,
  };
  const path = await writeReport(paths, report, startedAt, output);
  const rows = cases.map((c) => ({
    id: c.id,
    scope: c.boundScope ?? c.scope ?? "job-offer",
    result: c.result,
    timeMs: c.timeMs,
    notes: c.notes,
  }));
  for (const line of formatScorecard(rows, score, filter)) output.line(line);
  output.line(`report: ${path}`);
  const result = { ...report, reportPath: path };
  output.setResult(result);

  if (score.total > 0 && sessionFailures === score.total) {
    throw new CliError(
      "service_unreachable",
      `session creation failed for every case (${sessionFailures}); check the Turnstile test keys, the allowed origin ${origin} and the session limits of the service`,
      { result },
    );
  }
  if (!score.ok) {
    const reasons: string[] = [];
    if (!reachesMin(score.passed, score.total, minScore)) {
      reasons.push(
        `score ${score.passed}/${score.total} = ${score.score.toFixed(2)} is below the minimum ${minScore.toFixed(2)}`,
      );
    }
    if (score.mustPassFailed.length > 0) {
      const n = score.mustPassFailed.length;
      reasons.push(
        `${n} must-pass case${n === 1 ? "" : "s"} failed: ${score.mustPassFailed.join(", ")}`,
      );
    }
    throw new CliError("eval_failed", reasons.join("; "), { result });
  }
}
