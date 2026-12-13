// The validation layer in the service process: the rubric is loaded at startup, the
// judge client exists only with `ASKFOLIO_JUDGE_API_KEY`, and the layer runs rewrites on the
// agent's model. The judge's `fetch` is stubbed: no network.
import { describe, expect, it } from "vitest";
import { loadJudgeRubric } from "../../src/validation/index.js";
import { devEnv, fakeClock, fixtureSnapshot, startedService } from "../helpers.js";
import { decisionsBody, JUDGE_KEY, jsonResponse, stubDecisions } from "./helpers.js";

describe("startup wiring of the validation layer", () => {
  it("loads the rubric and builds no judge without ASKFOLIO_JUDGE_API_KEY", async () => {
    const { service } = await startedService(devEnv(), { stateDeps: { clock: fakeClock() } });
    expect(service.judgeRubric.version).toBe((await loadJudgeRubric()).version);
    expect(service.judge).toBeNull();
    expect(service.validation.rubricVersion).toBeNull();
  });

  it("builds the Decisions API client with the configured key, model and base URL", async () => {
    const { dir } = await fixtureSnapshot({ readOnly: true, withPrivate: true });
    const stub = stubDecisions(() => jsonResponse(decisionsBody(0.2)));
    const { service } = await startedService(
      devEnv({
        ASKFOLIO_SNAPSHOT_DIR: dir,
        ASKFOLIO_JUDGE_API_KEY: JUDGE_KEY,
        ASKFOLIO_JUDGE_BASE_URL: "https://judge.example.test/v1",
      }),
      { stateDeps: { clock: fakeClock() }, judgeFetch: stub.fetch },
    );
    expect(service.snapshot?.tiers.get("demo-private")).toBe("private");
    expect(service.judge?.model).toBe("gpt-6-luna");
    expect(service.validation.rubricVersion).toBe((await loadJudgeRubric()).version);
    expect(await service.judge?.judge("Prose.")).toMatchObject({ ok: true, probability: 0.2 });
    expect(stub.requests[0]?.url).toBe("https://judge.example.test/v1/decisions");
  });
});
