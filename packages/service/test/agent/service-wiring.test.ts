// The agent runtime in the service process (docs/05 §2.1, §2.4, §8, §9.3): built at startup over
// the configured provider, its `resilientFetch` is the `fetch` of the Convex caller (task 15's
// global-fetch placeholder replaced, S76 (h)), and a provider 402 or key-limit 403 sets the health
// budget flag.
import { SYSTEM_PROMPT_VERSION } from "@askfolio/shared";
import type { HttpCallerOptions, StateCaller } from "@askfolio/state";
import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { createScopeView } from "../../src/tools/index.js";
import { devEnv, fakeClock, fixtureSnapshot, startedService } from "../helpers.js";
import {
  drain,
  KEY_LIMIT_403_BODY,
  MODERATION_403_BODY,
  providerRefusal,
  scriptedModel,
} from "./helpers.js";

const STATE_URL = "https://fixture-deployment.convex.cloud";
const STATE_SECRET = "wiring-test-state-secret-0123456789-abc";

describe("startup wiring", () => {
  it("gives the Convex caller the resilientFetch of the LLM client", async () => {
    const options: HttpCallerOptions[] = [];
    const createCaller = (given: HttpCallerOptions): StateCaller => {
      options.push(given);
      return {
        query: async () => ({ day: "2026-10-22", totalUsd: 0, exhausted: false }),
        mutation: async () => {
          throw new Error("not used");
        },
      } as unknown as StateCaller;
    };
    const { service } = await startedService(
      devEnv({ ASKFOLIO_STATE_URL: STATE_URL, ASKFOLIO_STATE_SECRET: STATE_SECRET }),
      { stateDeps: { createCaller, clock: fakeClock() } },
    );
    expect(options).toHaveLength(1);
    expect(options[0]?.fetch).toBe(service.resilientFetch.fetch);
    expect(options[0]?.timeoutMs).toBe(service.config.stateTimeoutMs);
    expect(service.agent.systemPrompt.version).toBe(SYSTEM_PROMPT_VERSION);
    expect(typeof service.agent.model).toBe("object");
  });

  it("sets the provider-402 flag of health when the provider answers 402", async () => {
    const { dir } = await fixtureSnapshot({ readOnly: true });
    const { model } = scriptedModel([
      {
        throws: new APICallError({
          message: "Key limit exceeded",
          url: "https://openrouter.ai/api/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 402,
          isRetryable: false,
        }),
      },
    ]);
    const { service } = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }), {
      agentModel: model,
      stateDeps: { clock: fakeClock() },
    });
    const snapshot = service.snapshot;
    if (snapshot === null) throw new Error("the fixture snapshot did not load");
    const view = createScopeView(snapshot, "profile");
    if (view === null) throw new Error("no profile view");
    expect(service.serviceState.healthBudget.current()).toBe("ok");
    const { result } = await drain(
      service.agent.runTurn({ view, history: [], message: "Hi", conversationId: null }),
    );
    expect(result.error?.kind).toBe("provider_exhausted");
    expect(service.serviceState.healthBudget.current()).toBe("exhausted");
  });

  it.each([
    ["the key-limit 403", KEY_LIMIT_403_BODY, "provider_exhausted", "exhausted"],
    ["a moderation 403", MODERATION_403_BODY, "provider", "ok"],
  ] as const)(
    "sets the flag of health on %s only as exhaustion (task 27c)",
    async (_, body, kind, budget) => {
      const { dir } = await fixtureSnapshot({ readOnly: true });
      const { model } = scriptedModel([{ throws: providerRefusal(403, body) }]);
      const { service } = await startedService(devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir }), {
        agentModel: model,
        stateDeps: { clock: fakeClock() },
      });
      const snapshot = service.snapshot;
      if (snapshot === null) throw new Error("the fixture snapshot did not load");
      const view = createScopeView(snapshot, "profile");
      if (view === null) throw new Error("no profile view");
      const { result } = await drain(
        service.agent.runTurn({ view, history: [], message: "Hi", conversationId: null }),
      );
      expect(result.error?.kind).toBe(kind);
      expect(service.serviceState.healthBudget.current()).toBe(budget);
    },
  );
});
