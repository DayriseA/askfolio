import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import {
  CONFIG_DEFAULTS,
  type ConfigResult,
  configKey,
  DEVELOPMENT_DEFAULTS,
  defaultProviderOptions,
  formatConfigError,
  LIMIT_DEFAULTS,
  LLM_REASONING_EFFORT_VALUES,
  parseCliConfig,
  parseServiceConfig,
  RedactedString,
  type ServiceConfig,
} from "../src/index.js";
import { readDoc, section } from "./docs.js";

const SECRETS = {
  ASKFOLIO_LLM_API_KEY: "sk-or-v1-llm-secret-value-0001",
  ASKFOLIO_SESSION_SECRET: "session-secret-value-0123456789abcdef",
  ASKFOLIO_TURNSTILE_SECRET: "0x4AAAAAAAturnstile-secret-value",
  ASKFOLIO_STATE_SECRET: "state-secret-value-0123456789abcdefgh",
  ASKFOLIO_JUDGE_API_KEY: "sk-proj-judge-secret-value-0002",
};

const PRODUCTION = {
  ...SECRETS,
  ASKFOLIO_ENV: "production",
  ASKFOLIO_TURNSTILE_SITE_KEY: "0x4AAAAAAAsite-key",
  ASKFOLIO_ALLOWED_ORIGINS: "https://jane.dev,https://www.jane.dev",
  ASKFOLIO_STATE_URL: "https://example-deployment-123.convex.cloud",
};

const DEVELOPMENT = { ASKFOLIO_ENV: "development", ASKFOLIO_LLM_API_KEY: "x" };

function ok<T>(result: ConfigResult<T>): T {
  if (!result.ok) throw new Error(result.errors.map(formatConfigError).join("\n"));
  return result.config;
}

function errorVariables(env: Record<string, string>): string[] {
  const result = parseServiceConfig(env);
  return result.ok ? [] : result.errors.map((error) => error.variable);
}

describe("parseServiceConfig: the reasoning effort (D9)", () => {
  test.each(LLM_REASONING_EFFORT_VALUES)("ASKFOLIO_LLM_REASONING_EFFORT=%s parses", (value) => {
    expect(
      ok(parseServiceConfig({ ...DEVELOPMENT, ASKFOLIO_LLM_REASONING_EFFORT: value }))
        .llmReasoningEffort,
    ).toBe(value);
  });

  test("an empty value is unset: the provider's default applies", () => {
    expect(
      ok(parseServiceConfig({ ...DEVELOPMENT, ASKFOLIO_LLM_REASONING_EFFORT: "" }))
        .llmReasoningEffort,
    ).toBeNull();
    expect(LLM_REASONING_EFFORT_VALUES).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
  });
});

describe("parseServiceConfig: development", () => {
  test("an empty development env parses with every documented default", () => {
    const result = parseServiceConfig(DEVELOPMENT);
    const config = ok(result);
    for (const [name, value] of Object.entries(LIMIT_DEFAULTS)) {
      if (name === "ASKFOLIO_LOG_RETENTION_DAYS") continue;
      expect(config[configKey(name as never) as keyof ServiceConfig], name).toBe(value);
    }
    expect(config.env).toBe("development");
    expect(config.logLevel).toBe(CONFIG_DEFAULTS.ASKFOLIO_LOG_LEVEL);
    expect(config.llmBaseUrl).toBe(CONFIG_DEFAULTS.ASKFOLIO_LLM_BASE_URL);
    expect(config.llmModel).toBe(CONFIG_DEFAULTS.ASKFOLIO_LLM_MODEL);
    expect(config.llmCacheControl).toBe("auto");
    expect(config.llmReasoningEffort).toBeNull();
    expect(config.clientIpHeader).toBe("fly-client-ip");
    expect(config.judgeBaseUrl).toBe(CONFIG_DEFAULTS.ASKFOLIO_JUDGE_BASE_URL);
    expect(config.judgeModel).toBe(CONFIG_DEFAULTS.ASKFOLIO_JUDGE_MODEL);
    expect(config.judgeObservePublic).toBe(false);
    expect(config.debugLogRejectedCandidates).toBe(false);
    expect(config.judgeApiKey).toBeNull();
    expect(config.snapshotDir).toBe("/snapshot");
    expect(config.allowedOrigins).toEqual([DEVELOPMENT_DEFAULTS.ASKFOLIO_ALLOWED_ORIGINS]);
    expect(config.turnstileSiteKey).toBe(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SITE_KEY);
    expect(config.turnstileSecret.reveal()).toBe(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SECRET);
    expect(config.turnstileTestSecret).toBe(true);
    expect(config.sessionSecret.reveal().length).toBeGreaterThanOrEqual(32);
    expect(config.llmProviderOptions).toEqual(
      defaultProviderOptions(CONFIG_DEFAULTS.ASKFOLIO_LLM_BASE_URL),
    );
    expect(config.stateStore).toEqual({ kind: "memory" });
    expect(result.warnings.map((w) => w.code).sort()).toEqual([
      "generated_session_secret",
      "memory_state_store",
      "turnstile_test_keys",
    ]);
  });

  test("the random session secret differs per parse (per process)", () => {
    const a = ok(parseServiceConfig(DEVELOPMENT)).sessionSecret.reveal();
    const b = ok(parseServiceConfig(DEVELOPMENT)).sessionSecret.reveal();
    expect(a).not.toBe(b);
  });

  test("ASKFOLIO_LLM_API_KEY stays required", () => {
    expect(errorVariables({ ASKFOLIO_ENV: "development" })).toEqual(["ASKFOLIO_LLM_API_KEY"]);
  });

  test("empty values count as unset, except the client IP header", () => {
    const config = ok(
      parseServiceConfig({
        ...DEVELOPMENT,
        ASKFOLIO_STATE_URL: "",
        ASKFOLIO_JUDGE_API_KEY: "",
        ASKFOLIO_PORT: "",
        ASKFOLIO_CLIENT_IP_HEADER: "",
      }),
    );
    expect(config.port).toBe(8787);
    expect(config.judgeApiKey).toBeNull();
    expect(config.stateStore.kind).toBe("memory");
    expect(config.clientIpHeader).toBeNull();
    expect(
      ok(parseServiceConfig({ ...DEVELOPMENT, ASKFOLIO_CLIENT_IP_HEADER: "CF-Connecting-IP" }))
        .clientIpHeader,
    ).toBe("cf-connecting-ip");
  });

  test("unknown ASKFOLIO_* names are warnings, not errors", () => {
    const result = parseServiceConfig({ ...DEVELOPMENT, ASKFOLIO_UNKNOWN_TEST: "1", OTHER: "1" });
    expect(result.ok).toBe(true);
    const unknown = result.warnings.filter((w) => w.code === "unknown_variable");
    expect(unknown.map((w) => w.variables)).toEqual([["ASKFOLIO_UNKNOWN_TEST"]]);
  });

  test("names read by the CLI or the Convex deployment get their own warning", () => {
    const result = parseServiceConfig({
      ...DEVELOPMENT,
      ASKFOLIO_LOG_RETENTION_DAYS: "30",
      ASKFOLIO_PUBLIC_URL: "https://askfolio-jane.fly.dev",
    });
    expect(result.ok).toBe(true);
    const other = result.warnings.filter((w) => w.code === "other_component_variable");
    expect(other.map((w) => w.message)).toEqual([
      "ASKFOLIO_LOG_RETENTION_DAYS is read by the Convex deployment, not the service, and is ignored here",
      "ASKFOLIO_PUBLIC_URL is read by the CLI, not the service, and is ignored here",
    ]);
    expect(result.warnings.map((w) => w.code)).not.toContain("unknown_variable");
  });

  test("names the service reads produce no such warning", () => {
    const result = parseServiceConfig({ ...PRODUCTION, ASKFOLIO_PORT: "8080" });
    expect(result.warnings).toEqual([]);
  });

  test("development accepts http URLs and a Convex state store with its secret", () => {
    const config = ok(
      parseServiceConfig({
        ...DEVELOPMENT,
        ASKFOLIO_LLM_BASE_URL: "http://localhost:11434/v1",
        ASKFOLIO_STATE_URL: "http://127.0.0.1:3210",
        ASKFOLIO_STATE_SECRET: SECRETS.ASKFOLIO_STATE_SECRET,
      }),
    );
    expect(config.stateStore).toEqual({
      kind: "convex",
      url: "http://127.0.0.1:3210",
      secret: expect.any(RedactedString),
    });
    expect(config.llmProviderOptions).toEqual({});
  });

  test("ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true is one warning naming it and what it logs", () => {
    const result = parseServiceConfig({
      ...DEVELOPMENT,
      ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "true",
    });
    expect(ok(result).debugLogRejectedCandidates).toBe(true);
    const warnings = result.warnings.filter((w) => w.code === "debug_log_rejected_candidates");
    expect(warnings).toEqual([
      {
        code: "debug_log_rejected_candidates",
        variables: ["ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES"],
        message: expect.stringMatching(
          /^ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES is true: the rejected candidates .* written to the log, which may then hold private code$/,
        ),
      },
    ]);
    expect(parseServiceConfig(DEVELOPMENT).warnings.map((w) => w.code)).not.toContain(
      "debug_log_rejected_candidates",
    );
  });

  test("default prices with another endpoint are a warning", () => {
    const result = parseServiceConfig({
      ...DEVELOPMENT,
      ASKFOLIO_LLM_BASE_URL: "https://api.example.com/v1",
      ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK: "0.2",
    });
    const warning = result.warnings.find((w) => w.code === "default_llm_prices");
    expect(warning?.variables).toEqual([
      "ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK",
      "ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK",
      "ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK",
    ]);
    expect(parseServiceConfig(DEVELOPMENT).warnings.map((w) => w.code)).not.toContain(
      "default_llm_prices",
    );
  });
});

describe("parseServiceConfig: the providers and their order (D3)", () => {
  const ANTHROPIC_KEY = "sk-ant-api03-test-key-0123456789";

  test("the default is one OpenAI-compatible provider, and nothing Anthropic is required", () => {
    const config = ok(parseServiceConfig(DEVELOPMENT));
    expect(config.llmProviders).toEqual(["openai-compatible"]);
    expect(config.anthropicApiKey).toBeNull();
    expect(config.anthropicModel).toBe("claude-haiku-5-5");
    expect(config.anthropicEffort).toBeNull();
    expect(config.anthropicBaseUrl).toBe("https://api.anthropic.com/v1");
    expect(config.anthropicBudgetWeight).toBe(1);
    expect(config.anthropicPriceInputPerMtok).toBe(0.1);
    expect(config.anthropicPriceCacheReadPerMtok).toBe(0.01);
    expect(config.anthropicPriceCacheWritePerMtok).toBe(0.125);
    expect(config.anthropicPriceOutputPerMtok).toBe(0.5);
    expect(config.anthropicLongPromptPriceFactor).toBe(5);
  });

  test("parses an order of one or two providers, each with its key", () => {
    const both = ok(
      parseServiceConfig({
        ...DEVELOPMENT,
        ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
        ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
        ASKFOLIO_ANTHROPIC_EFFORT: "high",
        ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT: "0.15",
      }),
    );
    expect(both.llmProviders).toEqual(["anthropic", "openai-compatible"]);
    expect(both.anthropicApiKey?.reveal()).toBe(ANTHROPIC_KEY);
    expect(both.anthropicEffort).toBe("high");
    expect(both.anthropicBudgetWeight).toBe(0.15);
    // Anthropic alone needs no OpenAI-compatible key.
    const alone = ok(
      parseServiceConfig({
        ASKFOLIO_ENV: "development",
        ASKFOLIO_LLM_PROVIDERS: "anthropic",
        ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      }),
    );
    expect(alone.llmApiKey).toBeNull();
  });

  test.each([
    ["an unknown provider", "openai-compatible,mistral"],
    ["a provider twice", "anthropic,anthropic"],
    ["more than two", "anthropic,openai-compatible,anthropic"],
    ["spaces", "anthropic, openai-compatible"],
  ])("refuses %s", (_, order) => {
    expect(
      errorVariables({
        ...DEVELOPMENT,
        ASKFOLIO_LLM_PROVIDERS: order,
        ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      }),
    ).toEqual(["ASKFOLIO_LLM_PROVIDERS"]);
  });

  test("refuses a listed provider without its key", () => {
    expect(
      errorVariables({ ...DEVELOPMENT, ASKFOLIO_LLM_PROVIDERS: "openai-compatible,anthropic" }),
    ).toEqual(["ASKFOLIO_ANTHROPIC_API_KEY"]);
    expect(
      errorVariables({
        ASKFOLIO_ENV: "development",
        ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
        ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      }),
    ).toEqual(["ASKFOLIO_LLM_API_KEY"]);
  });

  test.each([
    ["ASKFOLIO_ANTHROPIC_EFFORT", "none"],
    ["ASKFOLIO_ANTHROPIC_EFFORT", "Medium"],
    ["ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT", "1.5"],
    ["ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT", "-0.1"],
    ["ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR", "0.99"],
    ["ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR", "0"],
    ["ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR", "five"],
    ["ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR", "5x"],
    ["ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK", "-1"],
    ["ASKFOLIO_ANTHROPIC_BASE_URL", "not a url"],
  ])("refuses %s=%s", (name, value) => {
    expect(errorVariables({ ...DEVELOPMENT, [name]: value })).toEqual([name]);
  });

  test("another Anthropic model takes the pessimistic defaults for its unset prices, with a warning", () => {
    const result = parseServiceConfig({
      ...DEVELOPMENT,
      ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
      ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      ASKFOLIO_ANTHROPIC_MODEL: "claude-sonnet-5-5",
      ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK: "15",
    });
    const config = ok(result);
    expect(config.anthropicPriceInputPerMtok).toBe(
      LIMIT_DEFAULTS.ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK,
    );
    expect(config.anthropicPriceCacheReadPerMtok).toBe(
      LIMIT_DEFAULTS.ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK,
    );
    expect(config.anthropicPriceCacheWritePerMtok).toBe(
      LIMIT_DEFAULTS.ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK,
    );
    expect(config.anthropicPriceOutputPerMtok).toBe(15);
    const warning = result.warnings.find((w) => w.code === "default_llm_prices");
    expect(warning?.variables).toEqual([
      "ASKFOLIO_ANTHROPIC_PRICE_INPUT_PER_MTOK",
      "ASKFOLIO_ANTHROPIC_PRICE_CACHE_READ_PER_MTOK",
      "ASKFOLIO_ANTHROPIC_PRICE_CACHE_WRITE_PER_MTOK",
    ]);
    expect(warning?.message).toBe(
      "ASKFOLIO_ANTHROPIC_MODEL is not the default model and some ASKFOLIO_ANTHROPIC_PRICE_* variables are unset: the pessimistic defaults of ASKFOLIO_LLM_PRICE_* apply",
    );
  });

  describe("the long-prompt factor follows the model (D3)", () => {
    const SONNET_PRICES = {
      ASKFOLIO_ANTHROPIC_MODEL: "claude-sonnet-5-5",
      ASKFOLIO_ANTHROPIC_PRICE_INPUT_PER_MTOK: "2",
      ASKFOLIO_ANTHROPIC_PRICE_CACHE_READ_PER_MTOK: "0.1",
      ASKFOLIO_ANTHROPIC_PRICE_CACHE_WRITE_PER_MTOK: "2.5",
      ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK: "10",
    };
    const LISTED = {
      ...DEVELOPMENT,
      ASKFOLIO_LLM_PROVIDERS: "anthropic,openai-compatible",
      ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
    };
    const factorOf = (env: Record<string, string | undefined>) =>
      ok(parseServiceConfig(env)).anthropicLongPromptPriceFactor;

    test("unset, it is 5 with the default model, Claude Haiku 5.5", () => {
      expect(factorOf(DEVELOPMENT)).toBe(5);
      expect(factorOf(LISTED)).toBe(5);
      expect(factorOf({ ...LISTED, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "" })).toBe(5);
    });

    test("unset, it is 1 with any other model, listed or not, its prices set or not", () => {
      for (const env of [
        { ...LISTED, ...SONNET_PRICES },
        { ...LISTED, ...SONNET_PRICES, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "" },
        { ...LISTED, ASKFOLIO_ANTHROPIC_MODEL: "claude-opus-5-5" },
        { ...DEVELOPMENT, ...SONNET_PRICES },
      ]) {
        expect(factorOf(env)).toBe(1);
      }
    });

    test("set, it is taken as it is with either model", () => {
      for (const value of ["1", "1.0", "2.5", "5", "10"]) {
        for (const model of [{}, SONNET_PRICES]) {
          expect(
            factorOf({ ...LISTED, ...model, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: value }),
          ).toBe(Number(value));
        }
      }
    });

    test("no warning names it, whatever the model and whether it is set", () => {
      for (const env of [
        DEVELOPMENT,
        LISTED,
        { ...LISTED, ...SONNET_PRICES },
        { ...LISTED, ...SONNET_PRICES, ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: "1" },
        { ...LISTED, ASKFOLIO_ANTHROPIC_MODEL: "claude-sonnet-5-5" },
        { ...DEVELOPMENT, ...SONNET_PRICES },
      ]) {
        for (const warning of parseServiceConfig(env).warnings) {
          expect(warning.variables).not.toContain("ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR");
          expect(warning.message).not.toContain("ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR");
        }
      }
      // Another model with its four prices set and no factor: no price warning at all.
      expect(
        parseServiceConfig({ ...LISTED, ...SONNET_PRICES }).warnings.map((w) => w.code),
      ).not.toContain("default_llm_prices");
    });
  });

  test("an http Anthropic base URL fails in production", () => {
    expect(
      errorVariables({
        ...PRODUCTION,
        ASKFOLIO_ANTHROPIC_BASE_URL: "http://api.anthropic.com/v1",
      }),
    ).toEqual(["ASKFOLIO_ANTHROPIC_BASE_URL"]);
  });

  test("the Anthropic key never appears in JSON, string or inspect output", () => {
    const config = ok(
      parseServiceConfig({
        ...DEVELOPMENT,
        ASKFOLIO_LLM_PROVIDERS: "anthropic",
        ASKFOLIO_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      }),
    );
    for (const output of [
      JSON.stringify(config),
      String(config.anthropicApiKey),
      inspect(config),
    ]) {
      expect(output).not.toContain(ANTHROPIC_KEY);
    }
  });
});

describe("parseServiceConfig: production", () => {
  test("a complete production env parses without warnings", () => {
    const result = parseServiceConfig(PRODUCTION);
    const config = ok(result);
    expect(result.warnings).toEqual([]);
    expect(config.env).toBe("production");
    expect(config.turnstileTestSecret).toBe(false);
    expect(config.stateStore.kind).toBe("convex");
  });

  test("production is the default environment", () => {
    const { ASKFOLIO_ENV: _env, ...withoutEnv } = PRODUCTION;
    expect(ok(parseServiceConfig(withoutEnv)).env).toBe("production");
  });

  test("lists every variable production requires", () => {
    expect(errorVariables({ ASKFOLIO_ENV: "production", ASKFOLIO_LLM_API_KEY: "x" })).toEqual([
      "ASKFOLIO_ALLOWED_ORIGINS",
      "ASKFOLIO_SESSION_SECRET",
      "ASKFOLIO_STATE_URL",
      "ASKFOLIO_TURNSTILE_SECRET",
      "ASKFOLIO_TURNSTILE_SITE_KEY",
    ]);
  });

  test("Turnstile test keys fail in production", () => {
    // The always-passing secret and the always-failing one.
    for (const secret of [
      "1x0000000000000000000000000000000AA",
      "2x0000000000000000000000000000000AA",
    ]) {
      const env = {
        ...PRODUCTION,
        ASKFOLIO_TURNSTILE_SITE_KEY: DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SITE_KEY,
        ASKFOLIO_TURNSTILE_SECRET: secret,
      };
      expect(errorVariables(env), secret).toEqual([
        "ASKFOLIO_TURNSTILE_SECRET",
        "ASKFOLIO_TURNSTILE_SITE_KEY",
      ]);
      const result = parseServiceConfig(env);
      expect(result.ok, secret).toBe(false);
      if (result.ok) return;
      expect(result.errors.map(formatConfigError).sort(), secret).toEqual([
        "ASKFOLIO_TURNSTILE_SECRET: must not be a Turnstile test key in production",
        "ASKFOLIO_TURNSTILE_SITE_KEY: must not be a Turnstile test key in production",
      ]);
    }
  });

  test("ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true fails in production, naming it", () => {
    const result = parseServiceConfig({
      ...PRODUCTION,
      ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "true",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(formatConfigError)).toEqual([
      "ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: must not be true in production: it writes rejected candidates, which may hold private code, to the log",
    ]);
    // Production is the default environment: the rule applies without ASKFOLIO_ENV too.
    const { ASKFOLIO_ENV: _env, ...withoutEnv } = PRODUCTION;
    expect(
      errorVariables({ ...withoutEnv, ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "true" }),
    ).toEqual(["ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES"]);
    const off = parseServiceConfig({
      ...PRODUCTION,
      ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "false",
    });
    expect(ok(off).debugLogRejectedCandidates).toBe(false);
    expect(off.warnings).toEqual([]);
  });

  test("a 31-character session secret fails in every environment", () => {
    const short = "s".repeat(31);
    expect(errorVariables({ ...PRODUCTION, ASKFOLIO_SESSION_SECRET: short })).toEqual([
      "ASKFOLIO_SESSION_SECRET",
    ]);
    expect(errorVariables({ ...DEVELOPMENT, ASKFOLIO_SESSION_SECRET: short })).toEqual([
      "ASKFOLIO_SESSION_SECRET",
    ]);
  });

  test("http base URLs and state URL fail in production", () => {
    expect(
      errorVariables({
        ...PRODUCTION,
        ASKFOLIO_LLM_BASE_URL: "http://openrouter.ai/api/v1",
        ASKFOLIO_JUDGE_BASE_URL: "http://api.openai.com/v1",
        ASKFOLIO_STATE_URL: "http://example-deployment-123.convex.cloud",
      }),
    ).toEqual(["ASKFOLIO_JUDGE_BASE_URL", "ASKFOLIO_LLM_BASE_URL", "ASKFOLIO_STATE_URL"]);
    expect(errorVariables({ ...PRODUCTION, ASKFOLIO_ALLOWED_ORIGINS: "http://jane.dev" })).toEqual([
      "ASKFOLIO_ALLOWED_ORIGINS",
    ]);
  });

  test("a state URL without a valid state secret fails in every environment", () => {
    const { ASKFOLIO_STATE_SECRET: _secret, ...withoutSecret } = PRODUCTION;
    const url = { ASKFOLIO_STATE_URL: PRODUCTION.ASKFOLIO_STATE_URL };
    expect(errorVariables(withoutSecret)).toEqual(["ASKFOLIO_STATE_SECRET"]);
    expect(errorVariables({ ...DEVELOPMENT, ...url })).toEqual(["ASKFOLIO_STATE_SECRET"]);
    for (const env of [PRODUCTION, DEVELOPMENT]) {
      expect(errorVariables({ ...env, ...url, ASKFOLIO_STATE_SECRET: "t".repeat(31) })).toEqual([
        "ASKFOLIO_STATE_SECRET",
      ]);
    }
  });
});

describe("value rules", () => {
  test.each([
    ["ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION", "1.5"],
    ["ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION", "-0.1"],
    ["ASKFOLIO_PORT", "0"],
    ["ASKFOLIO_PORT", "65536"],
    ["ASKFOLIO_PORT", "8787.5"],
    ["ASKFOLIO_PORT", "0x10"],
    ["ASKFOLIO_PORT", " 8787"],
    ["ASKFOLIO_DAILY_BUDGET_USD", "Infinity"],
    ["ASKFOLIO_DAILY_BUDGET_USD", "1e3"],
    ["ASKFOLIO_DAILY_BUDGET_USD", "abc"],
    ["ASKFOLIO_JUDGE_THRESHOLD", "1.01"],
    ["ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS", "16"],
    ["ASKFOLIO_JUDGE_OBSERVE_PUBLIC", "TRUE"],
    ["ASKFOLIO_JUDGE_OBSERVE_PUBLIC", "1"],
    ["ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES", "TRUE"],
    ["ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES", "yes"],
    ["ASKFOLIO_ENV", "Production"],
    ["ASKFOLIO_LLM_TIMEOUT_MS", "abc"],
    ["ASKFOLIO_LLM_TIMEOUT_MS", "999"],
    ["ASKFOLIO_LLM_MAX_RETRIES", "6"],
    ["ASKFOLIO_LOG_LEVEL", "INFO"],
    ["ASKFOLIO_LLM_CACHE_CONTROL", "on"],
    ["ASKFOLIO_LLM_REASONING_EFFORT", "max"],
    ["ASKFOLIO_LLM_REASONING_EFFORT", "HIGH"],
    ["ASKFOLIO_LLM_REASONING_EFFORT", "provider-default"],
    ["ASKFOLIO_MAX_TOOL_STEPS", "201"],
    ["ASKFOLIO_LLM_BASE_URL", "openrouter.ai/api/v1"],
    ["ASKFOLIO_LLM_BASE_URL", "ftp://openrouter.ai"],
    ["ASKFOLIO_CLIENT_IP_HEADER", "bad header"],
  ])("%s=%j fails, naming the variable and not the value", (name, value) => {
    const result = parseServiceConfig({ ...PRODUCTION, [name]: value });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => error.variable)).toEqual([name]);
    expect(formatConfigError(result.errors[0] ?? { variable: "", rule: "" })).not.toContain(
      `=${value}`,
    );
    if (value.length > 3) expect(JSON.stringify(result.errors)).not.toContain(value);
  });

  test("valid values parse", () => {
    const config = ok(
      parseServiceConfig({
        ...DEVELOPMENT,
        ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0",
        ASKFOLIO_DAILY_BUDGET_USD: "0.50",
        ASKFOLIO_JUDGE_THRESHOLD: "1",
        ASKFOLIO_PORT: "65535",
        ASKFOLIO_JUDGE_OBSERVE_PUBLIC: "true",
        ASKFOLIO_LOG_LEVEL: "debug",
      }),
    );
    expect(config.stateDegradedBudgetFraction).toBe(0);
    expect(config.dailyBudgetUsd).toBe(0.5);
    expect(config.judgeThreshold).toBe(1);
    expect(config.port).toBe(65535);
    expect(config.judgeObservePublic).toBe(true);
    expect(config.logLevel).toBe("debug");
  });
});

describe("ASKFOLIO_ALLOWED_ORIGINS", () => {
  test("exact origins pass and are normalised", () => {
    const parse = (value: string) =>
      ok(parseServiceConfig({ ...DEVELOPMENT, ASKFOLIO_ALLOWED_ORIGINS: value })).allowedOrigins;
    expect(parse("https://a.dev,https://b.dev:8443")).toEqual([
      "https://a.dev",
      "https://b.dev:8443",
    ]);
    expect(parse("HTTPS://A.dev:443,http://localhost:5173")).toEqual([
      "https://a.dev",
      "http://localhost:5173",
    ]);
  });

  test.each([
    "https://a.dev/path",
    "https://a.dev/",
    "https://a.dev?q=1",
    "https://a.dev#x",
    "https://*.a.dev",
    "*",
    "https://a.dev,",
    "https://a.dev,,https://b.dev",
    "https://user@a.dev",
    "a.dev",
    "ftp://a.dev",
  ])("%j fails", (value) => {
    expect(errorVariables({ ...DEVELOPMENT, ASKFOLIO_ALLOWED_ORIGINS: value })).toEqual([
      "ASKFOLIO_ALLOWED_ORIGINS",
    ]);
  });
});

describe("ASKFOLIO_LLM_PROVIDER_OPTIONS", () => {
  test.each(["[]", "[1]", "1", '"x"', "true", "null", "{", "{'a':1}"])("%j fails", (value) => {
    expect(errorVariables({ ...DEVELOPMENT, ASKFOLIO_LLM_PROVIDER_OPTIONS: value })).toEqual([
      "ASKFOLIO_LLM_PROVIDER_OPTIONS",
    ]);
  });

  test("at most 4 KiB", () => {
    const of = (size: number) => JSON.stringify({ a: "x".repeat(size - 8) });
    expect(of(4096).length).toBe(4096);
    expect(errorVariables({ ...DEVELOPMENT, ASKFOLIO_LLM_PROVIDER_OPTIONS: of(4096) })).toEqual([]);
    expect(errorVariables({ ...DEVELOPMENT, ASKFOLIO_LLM_PROVIDER_OPTIONS: of(4097) })).toEqual([
      "ASKFOLIO_LLM_PROVIDER_OPTIONS",
    ]);
  });

  test("an object is used as given, frozen", () => {
    const value = '{"provider":{"order":["deepinfra"],"zdr":true}}';
    const config = ok(parseServiceConfig({ ...DEVELOPMENT, ASKFOLIO_LLM_PROVIDER_OPTIONS: value }));
    expect(config.llmProviderOptions).toEqual(JSON.parse(value));
    expect(Object.isFrozen(config.llmProviderOptions.provider)).toBe(true);
  });

  test("defaults per host (docs/05 §2.2, docs/10 §1)", () => {
    const documented = /OpenRouter host: `(\{.*?\})`; other hosts: `\{\}`/.exec(
      section(readDoc("10-configuration-reference.md"), "## 1."),
    );
    expect(defaultProviderOptions("https://openrouter.ai/api/v1")).toEqual(
      JSON.parse(documented?.[1] ?? "null"),
    );
    expect(defaultProviderOptions("https://openrouter.ai/api/v1")).toEqual({
      provider: { data_collection: "deny", zdr: true, require_parameters: true },
    });
    expect(defaultProviderOptions("https://api.deepinfra.com/v1/openai")).toEqual({});
    expect(defaultProviderOptions("https://openrouter.ai.example.com/v1")).toEqual({});
    expect(defaultProviderOptions("not a url")).toEqual({});
  });
});

describe("secrets", () => {
  test("never appear in JSON, string or inspect output", () => {
    const config = ok(parseServiceConfig(PRODUCTION));
    const outputs = [
      JSON.stringify(config),
      String(config.llmApiKey),
      `${config.sessionSecret}`,
      inspect(config, { depth: 10 }),
    ];
    for (const output of outputs) {
      for (const secret of Object.values(SECRETS)) expect(output).not.toContain(secret);
    }
    expect(String(config.llmApiKey)).toBe("[redacted]");
    expect(JSON.parse(JSON.stringify(config)).judgeApiKey).toBe("[redacted]");
    expect(config.llmApiKey?.reveal()).toBe(SECRETS.ASKFOLIO_LLM_API_KEY);
  });

  test("the result is frozen", () => {
    const result = parseServiceConfig(PRODUCTION);
    const config = ok(result);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.allowedOrigins)).toBe(true);
    expect(Object.isFrozen(config.stateStore)).toBe(true);
    expect(Object.isFrozen(result.warnings)).toBe(true);
  });

  test("errors never contain the value", () => {
    const short = "short-secret-value";
    const result = parseServiceConfig({ ...PRODUCTION, ASKFOLIO_STATE_SECRET: short });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(short);
  });
});

describe("parseCliConfig", () => {
  const state = {
    ASKFOLIO_STATE_URL: PRODUCTION.ASKFOLIO_STATE_URL,
    ASKFOLIO_STATE_SECRET: SECRETS.ASKFOLIO_STATE_SECRET,
  };

  function cliErrors(env: Record<string, string>, command: Parameters<typeof parseCliConfig>[1]) {
    const result = parseCliConfig(env, command);
    return result.ok ? [] : result.errors.map((error) => error.variable);
  }

  test("log export needs the state variables, not the LLM key", () => {
    const config = ok(parseCliConfig(state, "log export"));
    expect(config.stateUrl).toBe(state.ASKFOLIO_STATE_URL);
    expect(config.stateSecret.reveal()).toBe(state.ASKFOLIO_STATE_SECRET);
    expect(cliErrors({ ASKFOLIO_STATE_SECRET: state.ASKFOLIO_STATE_SECRET }, "log export")).toEqual(
      ["ASKFOLIO_STATE_URL"],
    );
    expect(cliErrors({ ASKFOLIO_STATE_URL: state.ASKFOLIO_STATE_URL }, "log export")).toEqual([
      "ASKFOLIO_STATE_SECRET",
    ]);
    expect(cliErrors({ ...state, ASKFOLIO_STATE_SECRET: "t".repeat(31) }, "log export")).toEqual([
      "ASKFOLIO_STATE_SECRET",
    ]);
  });

  test("push needs neither; ASKFOLIO_PUBLIC_URL is optional", () => {
    expect(ok(parseCliConfig({}, "push")).publicUrl).toBeNull();
    expect(
      ok(parseCliConfig({ ASKFOLIO_PUBLIC_URL: "https://askfolio-jane.fly.dev" }, "push"))
        .publicUrl,
    ).toBe("https://askfolio-jane.fly.dev");
    expect(cliErrors({ ASKFOLIO_PUBLIC_URL: "not a url" }, "push")).toEqual([
      "ASKFOLIO_PUBLIC_URL",
    ]);
  });

  test("card (prepare, check) reads no ASKFOLIO_LLM_* variable (docs/07 §1.3)", () => {
    const config = ok(parseCliConfig({}, "card"));
    expect(config.command).toBe("card");
    expect(Object.keys(config).sort()).toEqual(["command", "logLevel"]);
    // An invalid LLM variable is not read, so it fails nothing.
    expect(
      cliErrors({ ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_LLM_TIMEOUT_MS: "soon" }, "card"),
    ).toEqual([]);
    expect(cliErrors({ ASKFOLIO_LLM_BASE_URL: "not a url" }, "eval --grader api")).toContain(
      "ASKFOLIO_LLM_BASE_URL",
    );
  });

  test("guide reads no command variable (docs/07 §2.11)", () => {
    const config = ok(parseCliConfig({}, "guide"));
    expect(config.command).toBe("guide");
    expect(Object.keys(config).sort()).toEqual(["command", "logLevel"]);
    expect(
      cliErrors({ ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_STATE_URL: "x" }, "guide"),
    ).toEqual([]);
  });

  test("build reads no LLM variable: it writes no card through a model (D6)", () => {
    expect(cliErrors({}, "build")).toEqual([]);
    const config = ok(parseCliConfig({}, "build"));
    expect(Object.keys(config).sort()).toEqual(["command", "logLevel"]);
    expect(
      cliErrors({ ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_LLM_TIMEOUT_MS: "x" }, "build"),
    ).toEqual([]);
  });

  test("eval --grader api requires the LLM key and reads the allowed origins (D10)", () => {
    expect(cliErrors({}, "eval --grader api")).toEqual(["ASKFOLIO_LLM_API_KEY"]);
    const config = ok(
      parseCliConfig(
        { ASKFOLIO_LLM_API_KEY: "x", ASKFOLIO_ALLOWED_ORIGINS: "http://localhost:5173" },
        "eval --grader api",
      ),
    );
    expect(config.allowedOrigins).toEqual(["http://localhost:5173"]);
    expect(config.llmApiKey.reveal()).toBe("x");
    const result = parseCliConfig({}, "eval --grader api");
    expect(result.ok ? [] : result.errors.map((e) => e.rule)).toEqual([
      "is required by askfolio eval --grader api",
    ]);
  });

  test("eval with the local grader reads no ASKFOLIO_LLM_* variable, only the allowed origins (D10)", () => {
    const config = ok(
      parseCliConfig({ ASKFOLIO_ALLOWED_ORIGINS: "http://localhost:5173" }, "eval"),
    );
    expect(Object.keys(config).sort()).toEqual(["allowedOrigins", "command", "logLevel"]);
    expect(config.allowedOrigins).toEqual(["http://localhost:5173"]);
    expect(
      cliErrors({ ASKFOLIO_LLM_BASE_URL: "not a url", ASKFOLIO_LLM_TIMEOUT_MS: "soon" }, "eval"),
    ).toEqual([]);
  });

  test("eval score reads nothing with the local grader, the LLM variables with --grader api (D10)", () => {
    const local = ok(parseCliConfig({ ASKFOLIO_LLM_BASE_URL: "not a url" }, "eval score"));
    expect(Object.keys(local).sort()).toEqual(["command", "logLevel"]);
    expect(cliErrors({}, "eval score --grader api")).toEqual(["ASKFOLIO_LLM_API_KEY"]);
    const api = ok(parseCliConfig({ ASKFOLIO_LLM_API_KEY: "x" }, "eval score --grader api"));
    expect(Object.keys(api)).not.toContain("allowedOrigins");
    expect(api.llmModel).toBe("deepseek/deepseek-v4.1-flash-1017");
  });

  test("production rules do not apply to the CLI", () => {
    const config = ok(
      parseCliConfig(
        { ...state, ASKFOLIO_STATE_URL: "http://127.0.0.1:3210", ASKFOLIO_ENV: "production" },
        "log export",
      ),
    );
    expect(config.stateUrl).toBe("http://127.0.0.1:3210");
  });

  test("a command validates only what it reads; unknown names are warnings", () => {
    const result = parseCliConfig(
      { ASKFOLIO_LLM_TIMEOUT_MS: "bad", ASKFOLIO_UNKNOWN_TEST: "1", ASKFOLIO_PORT: "1" },
      "init",
    );
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => [w.code, ...w.variables])).toEqual([
      ["other_component_variable", "ASKFOLIO_LLM_TIMEOUT_MS"],
      ["other_component_variable", "ASKFOLIO_PORT"],
      ["unknown_variable", "ASKFOLIO_UNKNOWN_TEST"],
    ]);
  });

  test("ASKFOLIO_ENV and the service's LLM timeout and retries are service variables: no command fails on them", () => {
    const env = {
      ASKFOLIO_LLM_API_KEY: "x",
      ASKFOLIO_ENV: "Production",
      ASKFOLIO_LLM_TIMEOUT_MS: "abc",
      ASKFOLIO_LLM_MAX_RETRIES: "6",
    };
    for (const command of ["eval --grader api", "eval score --grader api", "push"] as const) {
      const result = parseCliConfig(env, command);
      expect(result.ok, command).toBe(true);
      expect(result.warnings.map((w) => [w.code, ...w.variables])).toEqual([
        ["other_component_variable", "ASKFOLIO_ENV"],
        ["other_component_variable", "ASKFOLIO_LLM_MAX_RETRIES"],
        ["other_component_variable", "ASKFOLIO_LLM_TIMEOUT_MS"],
      ]);
    }
  });

  test("service-only and Convex-only names get their own warning in the CLI", () => {
    const result = parseCliConfig(
      { ASKFOLIO_PORT: "8787", ASKFOLIO_LOG_RETENTION_DAYS: "30" },
      "push",
    );
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.message)).toEqual([
      "ASKFOLIO_LOG_RETENTION_DAYS is read by the Convex deployment, not the CLI, and is ignored here",
      "ASKFOLIO_PORT is read by the service, not the CLI, and is ignored here",
    ]);
  });

  test("secrets stay redacted", () => {
    const config = ok(parseCliConfig(state, "log export"));
    expect(JSON.stringify(config)).not.toContain(SECRETS.ASKFOLIO_STATE_SECRET);
  });
});
