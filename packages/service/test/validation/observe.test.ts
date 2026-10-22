// Observation mode for public scope (docs/05 §5.7, §9.3; rule 12): after delivery, an answer that
// was not judged but touched public files is judged asynchronously; the verdict lands on the
// question-log row and the call's ledger row (`judge_observe`) goes through `recordSpend`. Calls
// are skipped below 10 % of the budget (the degraded budget while degraded); a failure never
// throws and never touches delivery.
import type { RecordSpendInput, Tier } from "@askfolio/shared";
import { MemoryStateStore } from "@askfolio/state";
import { admitInput, finishInput, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { createLogger } from "../../src/logger.js";
import { type ObserveDeps, type ObserveInput, observeAnswer } from "../../src/validation/index.js";
import { devConfig, fakeClock, LogCapture, T0, testServiceState } from "../helpers.js";
import { degradedSetup } from "../state/degraded-harness.js";
import { fakeJudge, type JudgeAnswer } from "./helpers.js";

const PUBLIC = new Map<string, Tier>([["demo-public", "public"]]);
const TEXT = "The greeting library formats names. MARKER-OBSERVED";

function fakeHolder(remainingUsd = 2, budgetUsd = 2) {
  const spends: RecordSpendInput[] = [];
  return {
    spends,
    holder: {
      recordSpend: async (input: RecordSpendInput) => {
        spends.push(input);
        return { day: "2026-10-22", totalUsd: 0, exhausted: false };
      },
      budgetHeadroom: () => ({ budgetUsd, remainingUsd }),
    },
  };
}

function depsOf(
  answers: readonly JudgeAnswer[],
  options: { observe?: boolean; holder?: ObserveDeps["holder"]; noJudge?: boolean } = {},
) {
  const judge = fakeJudge(answers);
  const logs = new LogCapture();
  const fake = fakeHolder();
  const deps: ObserveDeps = {
    config: devConfig({
      ASKFOLIO_JUDGE_OBSERVE_PUBLIC: options.observe === false ? "false" : "true",
    }),
    judge: options.noJudge === true ? null : judge.client,
    holder: options.holder ?? fake.holder,
    clock: () => T0,
    logger: createLogger("debug", logs),
  };
  return { deps, judge, logs, spends: fake.spends };
}

function inputOf(overrides: Partial<ObserveInput> = {}) {
  const observations: Parameters<ObserveInput["recordObservation"]>[0][] = [];
  const input: ObserveInput = {
    text: TEXT,
    judgeVerdict: "not_applied",
    touchedProjects: PUBLIC,
    questionLogId: "row-1",
    requestId: "req-1",
    recordObservation: async (observation) => {
      observations.push(observation);
    },
    ...overrides,
  };
  return { input, observations };
}

describe("observeAnswer", () => {
  it("stores observed_pass or observed_flag and the judge_observe ledger row", async () => {
    for (const [probability, verdict] of [
      [0.39, "observed_pass"],
      [0.4, "observed_flag"],
    ] as const) {
      const { deps, judge, spends } = depsOf([probability]);
      const { input, observations } = inputOf();
      expect(await observeAnswer(deps, input)).toEqual({ kind: "observed", verdict });
      expect(judge.texts).toEqual([TEXT]);
      expect(observations).toEqual([{ questionLogId: "row-1", verdict, probability }]);
      expect(spends).toHaveLength(1);
      expect(spends[0]?.rows).toMatchObject([
        {
          kind: "judge_observe",
          request_id: "req-1",
          model: "gpt-6-luna",
          cost_source: "estimated",
          input_tokens: Math.ceil((TEXT.length + 100) / 3),
          output_tokens: 0,
        },
      ]);
    }
  });

  it("is off unless ASKFOLIO_JUDGE_OBSERVE_PUBLIC is true", async () => {
    const { deps, judge } = depsOf([0.1], { observe: false });
    expect(await observeAnswer(deps, inputOf().input)).toEqual({
      kind: "skipped",
      reason: "disabled",
    });
    expect(judge.texts).toEqual([]);
  });

  it("observes only unjudged answers that touched public files", async () => {
    const { deps, judge } = depsOf([0.1]);
    for (const overrides of [
      { judgeVerdict: "pass" as const },
      { judgeVerdict: "refused" as const },
      { touchedProjects: new Map<string, Tier>() },
      { touchedProjects: new Map<string, Tier>([["demo-summary", "summary-only"]]) },
    ]) {
      expect(await observeAnswer(deps, inputOf(overrides).input)).toEqual({
        kind: "skipped",
        reason: "not_public",
      });
    }
    expect(judge.texts).toEqual([]);
  });

  it("skips without a judge or a question-log row", async () => {
    const noJudge = depsOf([0.1], { noJudge: true });
    expect(await observeAnswer(noJudge.deps, inputOf().input)).toMatchObject({
      reason: "no_judge",
    });
    const noRow = depsOf([0.1]);
    expect(await observeAnswer(noRow.deps, inputOf({ questionLogId: null }).input)).toMatchObject({
      reason: "no_row",
    });
    expect(noRow.judge.texts).toEqual([]);
  });

  it("skips when less than 10 % of the budget remains", async () => {
    for (const [remaining, budget, skipped] of [
      [0.19, 2, true],
      [0.2, 2, false],
      [0, 0, true],
      [0.04, 0.5, true],
      [0.05, 0.5, false],
    ] as const) {
      const { deps, judge } = depsOf([0.1], { holder: fakeHolder(remaining, budget).holder });
      const result = await observeAnswer(deps, inputOf().input);
      expect(result.kind === "skipped" && result.reason === "budget").toBe(skipped);
      expect(judge.texts).toHaveLength(skipped ? 0 : 1);
    }
  });

  it("records the spend of a failed call, stores no verdict and never throws", async () => {
    const { deps, spends, logs } = depsOf([{ failure: "http_error", status: 500 }]);
    const { input, observations } = inputOf();
    expect(await observeAnswer(deps, input)).toEqual({ kind: "failed", errorClass: "http_error" });
    expect(observations).toEqual([]);
    expect(spends).toHaveLength(1);
    expect(logs.events("judge_observe_failed")).toMatchObject([
      { level: "warn", errorClass: "http_error" },
    ]);

    const throwing = depsOf([0.1]);
    const failingInput = inputOf({
      recordObservation: async () => {
        throw new Error("store down");
      },
    }).input;
    expect(await observeAnswer(throwing.deps, failingInput)).toEqual({
      kind: "failed",
      errorClass: "Error",
    });
    expect(throwing.logs.text()).not.toContain("MARKER-OBSERVED");
    expect(logs.text()).not.toContain("MARKER-OBSERVED");
  });
});

describe("with the state holder", () => {
  it("writes the verdict on the turn's row and the ledger row through the holder", async () => {
    const clock = fakeClock();
    const store = new MemoryStateStore({ clock });
    const state = testServiceState(devConfig(), { clock, store });
    const { admission, turn } = await state.holder.admitTurn(admitInput({ now: T0 }));
    expect(admission.ok).toBe(true);
    const finished = await turn?.finish(finishInput({ now: T0 }));
    const questionLogId = finished?.questionLogId ?? null;
    expect(questionLogId).not.toBeNull();
    const { deps } = depsOf([0.55], { holder: state.holder });
    const result = await observeAnswer(
      { ...deps, clock },
      inputOf({
        questionLogId,
        recordObservation: (observation) =>
          turn?.recordObservation(observation) ?? Promise.resolve(),
      }).input,
    );
    expect(result).toEqual({ kind: "observed", verdict: "observed_flag" });
    const tables = store.inspect();
    expect(tables.question_log.at(-1)).toMatchObject({
      judge_verdict: "observed_flag",
      judge_probability: 0.55,
    });
    expect(tables.spend_ledger.map((row) => row.kind)).toContain("judge_observe");
  });

  it("uses the budget mirror: skipped once 90 % of the day's budget is spent", async () => {
    const clock = fakeClock();
    const state = testServiceState(devConfig({ ASKFOLIO_DAILY_BUDGET_USD: "2" }), { clock });
    await state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 1.81)] });
    const { deps, judge } = depsOf([0.1], { holder: state.holder });
    expect(await observeAnswer({ ...deps, clock }, inputOf().input)).toMatchObject({
      reason: "budget",
    });
    expect(judge.texts).toEqual([]);
    expect(state.holder.budgetHeadroom().remainingUsd).toBeCloseTo(0.19, 10);
  });

  it("uses the degraded budget while degraded", async () => {
    const { net, state, clock } = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: "2" });
    await state.holder.budgetState("2026-10-22");
    net.down();
    await state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 0.3)] });
    expect(state.holder.degraded).toBe(true);
    expect(state.holder.budgetHeadroom()).toEqual({ budgetUsd: 0.5, remainingUsd: 0.2 });
    const open = depsOf([0.1], { holder: state.holder });
    expect(await observeAnswer({ ...open.deps, clock }, inputOf().input)).toMatchObject({
      kind: "observed",
    });
    await state.holder.recordSpend({ now: T0, rows: [spendRow(T0, 0.16)] });
    const closed = depsOf([0.1], { holder: state.holder });
    expect(await observeAnswer({ ...closed.deps, clock }, inputOf().input)).toMatchObject({
      reason: "budget",
    });
    expect(closed.judge.texts).toEqual([]);
  });
});
