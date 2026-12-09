// Configuration of the service and the CLI (docs/10-configuration-reference.md, owner of every
// `ASKFOLIO_*` variable). The parsers take the environment as an argument and never read
// `process.env`, make no network call and return a frozen result; the service (task 14) and the
// CLI (task 07) print the errors, one line per variable, and exit.
import { z } from "zod";
import { convexEnvSchema } from "./convex-env.js";
import {
  booleanRule,
  type ConfigError,
  deepFreeze,
  type EnvInput,
  enumRule,
  invalid,
  isHttpsUrl,
  numberRule,
  originsRule,
  RedactedString,
  type Rule,
  readVariables,
  rule,
  SECRET_MIN_CHARS,
  secretRule,
  stateSecretRule,
  stringRule,
  tryParseUrl,
  urlRule,
  utf8ByteLength,
} from "./env-rules.js";
import { LIMIT_SPECS, type LimitName, LLM_PROVIDER_OPTIONS_MAX_BYTES } from "./limits.js";

export {
  type ConfigError,
  type EnvInput,
  formatConfigError,
  RedactedString,
  SECRET_MIN_CHARS,
} from "./env-rules.js";

// Defaults that are not limits (docs/10 "Default" column).

export const ENVIRONMENTS = ["production", "development"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LLM_CACHE_CONTROL_VALUES = ["auto", "off"] as const;
export type LlmCacheControl = (typeof LLM_CACHE_CONTROL_VALUES)[number];

/**
 * `ASKFOLIO_LLM_REASONING_EFFORT` (docs/05 §2.2, docs/10 §2.2, D29): the levels OpenAI's
 * `reasoning_effort` and OpenRouter's (its shorthand for `reasoning.effort`) both accept, which are
 * the AI SDK's reasoning levels without `provider-default` (the variable unset) and `max` (an
 * Anthropic level that OpenAI-compatible endpoints do not know). Decision (docs/10 §2.2).
 */
export const LLM_REASONING_EFFORT_VALUES = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;
export type LlmReasoningEffort = (typeof LLM_REASONING_EFFORT_VALUES)[number];

/**
 * `ASKFOLIO_LLM_PROVIDERS` (D34, docs/05 §2.1, docs/10 §2.2): the kinds of provider the agent can
 * call, each an explicit AI SDK provider instance built from configuration.
 */
export const LLM_PROVIDER_KINDS = ["openai-compatible", "anthropic"] as const;
export type LlmProviderKind = (typeof LLM_PROVIDER_KINDS)[number];

/** `ASKFOLIO_ANTHROPIC_EFFORT` (D34): the levels of the Messages API's `output_config.effort`. */
export const ANTHROPIC_EFFORT_VALUES = ["low", "medium", "high", "xhigh", "max"] as const;
export type AnthropicEffort = (typeof ANTHROPIC_EFFORT_VALUES)[number];

export const CONFIG_DEFAULTS = Object.freeze({
  ASKFOLIO_ENV: "production",
  ASKFOLIO_LOG_LEVEL: "info",
  ASKFOLIO_LLM_BASE_URL: "https://openrouter.ai/api/v1",
  ASKFOLIO_LLM_MODEL: "deepseek/deepseek-v4.1-flash-1017",
  ASKFOLIO_CLIENT_IP_HEADER: "fly-client-ip",
  ASKFOLIO_LLM_CACHE_CONTROL: "auto",
  ASKFOLIO_LLM_PROVIDERS: "openai-compatible",
  ASKFOLIO_ANTHROPIC_MODEL: "claude-haiku-5-5",
  ASKFOLIO_ANTHROPIC_BASE_URL: "https://api.anthropic.com/v1",
  ASKFOLIO_JUDGE_BASE_URL: "https://api.openai.com/v1",
  ASKFOLIO_JUDGE_MODEL: "gpt-6-luna",
  ASKFOLIO_JUDGE_OBSERVE_PUBLIC: "false",
  ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: "false",
  ASKFOLIO_SNAPSHOT_DIR: "/snapshot",
} as const satisfies Record<`ASKFOLIO_${string}`, string>);

/** Defaults applied only when `ASKFOLIO_ENV=development` (docs/10 §2.1, §7). */
export const DEVELOPMENT_DEFAULTS = Object.freeze({
  ASKFOLIO_ALLOWED_ORIGINS: "http://localhost:5173",
  ASKFOLIO_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  ASKFOLIO_TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
} as const satisfies Record<`ASKFOLIO_${string}`, string>);

/** Cloudflare's documented Turnstile test site keys; rejected in production. */
export const TURNSTILE_TEST_SITE_KEYS: readonly string[] = Object.freeze([
  "1x00000000000000000000AA",
  "2x00000000000000000000AB",
  "1x00000000000000000000BB",
  "2x00000000000000000000BB",
  "3x00000000000000000000FF",
]);

/** Cloudflare's documented Turnstile test secrets; rejected in production. */
export const TURNSTILE_TEST_SECRETS: readonly string[] = Object.freeze([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);

/** The only token test secrets accept (docs/03 §4.3). */
export const TURNSTILE_DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

// Provider options (docs/05 §2.2).

const OPENROUTER_HOST = "openrouter.ai";

export function isOpenRouterBaseUrl(baseUrl: string): boolean {
  return tryParseUrl(baseUrl)?.hostname === OPENROUTER_HOST;
}

/** `ASKFOLIO_LLM_PROVIDER_OPTIONS` when unset: privacy routing on OpenRouter, nothing elsewhere. */
export function defaultProviderOptions(baseUrl: string): Record<string, unknown> {
  if (!isOpenRouterBaseUrl(baseUrl)) return {};
  return { provider: { data_collection: "deny", zdr: true, require_parameters: true } };
}

const providerOptionsRule = rule<Readonly<Record<string, unknown>> | undefined>((raw) => {
  if (raw === undefined) return undefined;
  if (utf8ByteLength(raw) > LLM_PROVIDER_OPTIONS_MAX_BYTES) {
    return invalid(`must be at most ${LLM_PROVIDER_OPTIONS_MAX_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid("must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return invalid("must be a JSON object");
  }
  return deepFreeze(parsed as Record<string, unknown>);
});

/** One of `LLM_REASONING_EFFORT_VALUES`, or `null` when unset: the provider's default applies. */
const reasoningEffortRule = rule<LlmReasoningEffort | null>((raw) => {
  if (raw === undefined) return null;
  return (LLM_REASONING_EFFORT_VALUES as readonly string[]).includes(raw)
    ? (raw as LlmReasoningEffort)
    : invalid(`must be one of ${LLM_REASONING_EFFORT_VALUES.join(", ")}, or unset`);
});

/** One of `ANTHROPIC_EFFORT_VALUES`, or `null` when unset: the model's default applies. */
const anthropicEffortRule = rule<AnthropicEffort | null>((raw) => {
  if (raw === undefined) return null;
  return (ANTHROPIC_EFFORT_VALUES as readonly string[]).includes(raw)
    ? (raw as AnthropicEffort)
    : invalid(`must be one of ${ANTHROPIC_EFFORT_VALUES.join(", ")}, or unset`);
});

/** The order of the providers: one or two known kinds, each at most once (D34). */
const providersRule = rule<readonly LlmProviderKind[]>((raw) => {
  const names = (raw ?? CONFIG_DEFAULTS.ASKFOLIO_LLM_PROVIDERS).split(",");
  if (names.length > LLM_PROVIDER_KINDS.length) {
    return invalid(`must list at most ${LLM_PROVIDER_KINDS.length} providers`);
  }
  for (const name of names) {
    if (!(LLM_PROVIDER_KINDS as readonly string[]).includes(name)) {
      return invalid(`must list only ${LLM_PROVIDER_KINDS.join(", ")}, comma-separated`);
    }
  }
  if (new Set(names).size !== names.length) return invalid("must not list a provider twice");
  return Object.freeze(names as LlmProviderKind[]);
});

/** Header name (lowercased); empty means the socket address (`null`). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const clientIpHeaderRule = rule<string | null>((raw) => {
  if (raw === undefined) return CONFIG_DEFAULTS.ASKFOLIO_CLIENT_IP_HEADER;
  if (raw === "") return null;
  return HEADER_NAME.test(raw)
    ? raw.toLowerCase()
    : invalid("must be an HTTP header name or empty");
});

// Schemas: one rule per variable, keyed by variable name.

type ServiceLimitName = Exclude<LimitName, "ASKFOLIO_LOG_RETENTION_DAYS">;

const SERVICE_LIMIT_NAMES = (Object.keys(LIMIT_SPECS) as LimitName[]).filter(
  (name): name is ServiceLimitName => name !== "ASKFOLIO_LOG_RETENTION_DAYS",
);

const serviceLimitRules = Object.fromEntries(
  SERVICE_LIMIT_NAMES.map((name) => [name, numberRule(name)]),
) as { [N in ServiceLimitName]: Rule<number> };

const commonRules = {
  ASKFOLIO_ENV: enumRule(ENVIRONMENTS, CONFIG_DEFAULTS.ASKFOLIO_ENV),
  ASKFOLIO_LOG_LEVEL: enumRule(LOG_LEVELS, CONFIG_DEFAULTS.ASKFOLIO_LOG_LEVEL),
  ASKFOLIO_LLM_BASE_URL: urlRule(CONFIG_DEFAULTS.ASKFOLIO_LLM_BASE_URL),
  ASKFOLIO_LLM_API_KEY: secretRule(),
  ASKFOLIO_LLM_MODEL: stringRule(CONFIG_DEFAULTS.ASKFOLIO_LLM_MODEL),
  ASKFOLIO_LLM_PROVIDER_OPTIONS: providerOptionsRule,
  ASKFOLIO_LLM_TIMEOUT_MS: numberRule("ASKFOLIO_LLM_TIMEOUT_MS"),
  ASKFOLIO_LLM_MAX_RETRIES: numberRule("ASKFOLIO_LLM_MAX_RETRIES"),
  ASKFOLIO_STATE_URL: urlRule(),
  ASKFOLIO_STATE_SECRET: stateSecretRule,
  ASKFOLIO_ALLOWED_ORIGINS: originsRule(),
};

/** Every variable the service reads (docs/10 §1, §2). */
export const serviceEnvSchema = z.object({
  ...commonRules,
  ...serviceLimitRules,
  ASKFOLIO_CLIENT_IP_HEADER: clientIpHeaderRule,
  ASKFOLIO_SESSION_SECRET: secretRule(SECRET_MIN_CHARS),
  ASKFOLIO_TURNSTILE_SECRET: secretRule(),
  ASKFOLIO_TURNSTILE_SITE_KEY: stringRule(),
  ASKFOLIO_LLM_CACHE_CONTROL: enumRule(
    LLM_CACHE_CONTROL_VALUES,
    CONFIG_DEFAULTS.ASKFOLIO_LLM_CACHE_CONTROL,
  ),
  ASKFOLIO_LLM_REASONING_EFFORT: reasoningEffortRule,
  ASKFOLIO_LLM_PROVIDERS: providersRule,
  ASKFOLIO_ANTHROPIC_API_KEY: secretRule(),
  ASKFOLIO_ANTHROPIC_MODEL: stringRule(CONFIG_DEFAULTS.ASKFOLIO_ANTHROPIC_MODEL),
  ASKFOLIO_ANTHROPIC_EFFORT: anthropicEffortRule,
  ASKFOLIO_ANTHROPIC_BASE_URL: urlRule(CONFIG_DEFAULTS.ASKFOLIO_ANTHROPIC_BASE_URL),
  ASKFOLIO_JUDGE_API_KEY: secretRule(),
  ASKFOLIO_JUDGE_BASE_URL: urlRule(CONFIG_DEFAULTS.ASKFOLIO_JUDGE_BASE_URL),
  ASKFOLIO_JUDGE_MODEL: stringRule(CONFIG_DEFAULTS.ASKFOLIO_JUDGE_MODEL),
  ASKFOLIO_JUDGE_OBSERVE_PUBLIC: booleanRule(
    (CONFIG_DEFAULTS.ASKFOLIO_JUDGE_OBSERVE_PUBLIC as string) === "true",
  ),
  ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES: booleanRule(
    (CONFIG_DEFAULTS.ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES as string) === "true",
  ),
  ASKFOLIO_SNAPSHOT_DIR: stringRule(CONFIG_DEFAULTS.ASKFOLIO_SNAPSHOT_DIR),
});

/**
 * Every variable the CLI reads (docs/10 §1, §3, and §2.7 for `log export`). `eval` also reads
 * `ASKFOLIO_ALLOWED_ORIGINS` for the `Origin` header it sends (S04), and only its API grader reads
 * `ASKFOLIO_LLM_*` (D33).
 */
export const cliEnvSchema = z.object({
  ...commonRules,
  ASKFOLIO_PUBLIC_URL: urlRule(),
});

/** Every Askfolio variable name, whichever component reads it. */
export const KNOWN_VARIABLES: readonly string[] = Object.freeze(
  [
    ...new Set([
      ...Object.keys(serviceEnvSchema.shape),
      ...Object.keys(cliEnvSchema.shape),
      ...Object.keys(convexEnvSchema.shape),
    ]),
  ].sort(),
);

// Results.

export type ConfigWarningCode =
  | "unknown_variable"
  | "other_component_variable"
  | "turnstile_test_keys"
  | "generated_session_secret"
  | "memory_state_store"
  | "default_llm_prices"
  | "debug_log_rejected_candidates";

/** A startup warning. Names variables, never their values. */
export type ConfigWarning = {
  readonly code: ConfigWarningCode;
  readonly variables: readonly string[];
  readonly message: string;
};

export type ConfigResult<T> =
  | { readonly ok: true; readonly config: T; readonly warnings: readonly ConfigWarning[] }
  | {
      readonly ok: false;
      readonly errors: readonly ConfigError[];
      readonly warnings: readonly ConfigWarning[];
    };

/** Camel-case config key of a variable: `ASKFOLIO_MAX_MESSAGE_CHARS` → `maxMessageChars`. */
export type ConfigKey<N extends string> = N extends `ASKFOLIO_${infer R}`
  ? Uncapitalize<PascalWords<R>>
  : never;
type PascalWords<S extends string> = S extends `${infer H}_${infer T}`
  ? `${Capitalize<Lowercase<H>>}${PascalWords<T>}`
  : Capitalize<Lowercase<S>>;

export function configKey<N extends `ASKFOLIO_${string}`>(name: N): ConfigKey<N> {
  return name
    .slice("ASKFOLIO_".length)
    .toLowerCase()
    .replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase()) as ConfigKey<N>;
}

/** Where the service keeps its state (docs/10 §2.7). */
export type StateStoreConfig =
  | { readonly kind: "convex"; readonly url: string; readonly secret: RedactedString }
  | { readonly kind: "memory" };

export type ServiceConfig = { readonly [N in ServiceLimitName as ConfigKey<N>]: number } & {
  readonly env: Environment;
  readonly logLevel: LogLevel;
  /** `ASKFOLIO_LLM_PROVIDERS`: the failover order, the main provider first (D34). */
  readonly llmProviders: readonly LlmProviderKind[];
  readonly llmBaseUrl: string;
  /** `ASKFOLIO_LLM_API_KEY`; `null` only when `openai-compatible` is not listed. */
  readonly llmApiKey: RedactedString | null;
  readonly llmModel: string;
  /** `ASKFOLIO_LLM_PROVIDER_OPTIONS`, or `defaultProviderOptions(llmBaseUrl)` when unset. */
  readonly llmProviderOptions: Readonly<Record<string, unknown>>;
  readonly llmCacheControl: LlmCacheControl;
  /** `ASKFOLIO_LLM_REASONING_EFFORT`; `null` when unset (nothing is sent, the provider's default). */
  readonly llmReasoningEffort: LlmReasoningEffort | null;
  /** `ASKFOLIO_ANTHROPIC_API_KEY`; `null` only when `anthropic` is not listed. */
  readonly anthropicApiKey: RedactedString | null;
  readonly anthropicModel: string;
  /** `ASKFOLIO_ANTHROPIC_EFFORT`; `null` when unset (nothing is sent, the model's default). */
  readonly anthropicEffort: AnthropicEffort | null;
  readonly anthropicBaseUrl: string;
  readonly allowedOrigins: readonly string[];
  /** Lowercased header name, or `null` for the socket address. */
  readonly clientIpHeader: string | null;
  readonly sessionSecret: RedactedString;
  /** `true` when development replaced an empty session secret with a random one. */
  readonly sessionSecretGenerated: boolean;
  readonly turnstileSecret: RedactedString;
  readonly turnstileSiteKey: string;
  /** `true` when the secret is a Cloudflare test secret (hostname and action not checked, S11). */
  readonly turnstileTestSecret: boolean;
  /** `null` when unset; checked against the snapshot at startup (task 14). */
  readonly judgeApiKey: RedactedString | null;
  readonly judgeBaseUrl: string;
  readonly judgeModel: string;
  readonly judgeObservePublic: boolean;
  /**
   * `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES`: development only, refused in production (task 58,
   * docs/05 §5.5, docs/06 §9). Writes each rejected candidate of a chat turn to the log.
   */
  readonly debugLogRejectedCandidates: boolean;
  readonly snapshotDir: string;
  readonly stateStore: StateStoreConfig;
};

type Component = "service" | "cli" | "convex";

const COMPONENT_VARIABLES: { readonly [C in Component]: readonly string[] } = {
  service: Object.keys(serviceEnvSchema.shape),
  cli: Object.keys(cliEnvSchema.shape),
  convex: Object.keys(convexEnvSchema.shape),
};

const COMPONENT_LABELS: { readonly [C in Component]: string } = {
  service: "the service",
  cli: "the CLI",
  convex: "the Convex deployment",
};

/**
 * One warning per `ASKFOLIO_*` name that `reader` does not read (docs/10 §7): a name another
 * component reads is `other_component_variable`, any other name `unknown_variable` (a typo).
 */
function variableWarnings(env: EnvInput, reader: "service" | "cli"): ConfigWarning[] {
  const others = (["service", "cli", "convex"] as const).filter((c) => c !== reader);
  return Object.keys(env)
    .filter((name) => name.startsWith("ASKFOLIO_") && !COMPONENT_VARIABLES[reader].includes(name))
    .sort()
    .map((name): ConfigWarning => {
      const readers = others.filter((c) => COMPONENT_VARIABLES[c].includes(name));
      if (readers.length === 0) {
        return {
          code: "unknown_variable",
          variables: [name],
          message: `${name} is not an Askfolio variable and is ignored`,
        };
      }
      const by = readers.map((c) => COMPONENT_LABELS[c]).join(" and ");
      return {
        code: "other_component_variable",
        variables: [name],
        message: `${name} is read by ${by}, not ${COMPONENT_LABELS[reader]}, and is ignored here`,
      };
    });
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("configuration invariant: value checked above");
  return value;
}

function randomSecret(): string {
  const crypto = (
    globalThis as unknown as {
      crypto: { getRandomValues(array: Uint8Array): Uint8Array };
    }
  ).crypto;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const PRODUCTION_REQUIRED = [
  "ASKFOLIO_SESSION_SECRET",
  "ASKFOLIO_TURNSTILE_SECRET",
  "ASKFOLIO_TURNSTILE_SITE_KEY",
  "ASKFOLIO_ALLOWED_ORIGINS",
  "ASKFOLIO_STATE_URL",
] as const;

const PRODUCTION_HTTPS = [
  "ASKFOLIO_LLM_BASE_URL",
  "ASKFOLIO_ANTHROPIC_BASE_URL",
  "ASKFOLIO_JUDGE_BASE_URL",
  "ASKFOLIO_STATE_URL",
] as const;

const LLM_PRICE_VARIABLES = [
  "ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK",
  "ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK",
  "ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK",
  "ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK",
] as const;

/** The Anthropic prices, each with the `ASKFOLIO_LLM_PRICE_*` whose default it falls back to. */
const ANTHROPIC_PRICE_VARIABLES = [
  ["ASKFOLIO_ANTHROPIC_PRICE_INPUT_PER_MTOK", "ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK"],
  ["ASKFOLIO_ANTHROPIC_PRICE_CACHE_READ_PER_MTOK", "ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK"],
  ["ASKFOLIO_ANTHROPIC_PRICE_CACHE_WRITE_PER_MTOK", "ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK"],
  ["ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK", "ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK"],
] as const;

function isUnset(env: EnvInput, name: string): boolean {
  return env[name] === undefined || env[name] === "";
}

/**
 * Parses the service configuration (docs/10 §7). Production (the default `ASKFOLIO_ENV`)
 * requires real secrets, Turnstile keys, origins and the state store; development fills them
 * with conveniences and reports each one as a warning.
 */
export function parseServiceConfig(env: EnvInput): ConfigResult<ServiceConfig> {
  const warnings = variableWarnings(env, "service");
  const { values: v, errors } = readVariables(serviceEnvSchema.shape, env, {
    keepEmpty: ["ASKFOLIO_CLIENT_IP_HEADER"],
  });
  const failed = new Set(errors.map((error) => error.variable));
  const fail = (variable: string, ruleText: string): void => {
    if (!failed.has(variable)) {
      failed.add(variable);
      errors.push({ variable, rule: ruleText });
    }
  };

  // An invalid ASKFOLIO_ENV is reported and the strict rules apply.
  const production = v.ASKFOLIO_ENV !== "development";

  // Each listed provider needs its key (D34); an invalid order is reported and the default applies.
  const providers = v.ASKFOLIO_LLM_PROVIDERS ?? ["openai-compatible"];
  if (providers.includes("openai-compatible") && v.ASKFOLIO_LLM_API_KEY === undefined) {
    fail("ASKFOLIO_LLM_API_KEY", "is required when ASKFOLIO_LLM_PROVIDERS lists openai-compatible");
  }
  if (providers.includes("anthropic") && v.ASKFOLIO_ANTHROPIC_API_KEY === undefined) {
    fail("ASKFOLIO_ANTHROPIC_API_KEY", "is required when ASKFOLIO_LLM_PROVIDERS lists anthropic");
  }
  if (production) {
    for (const name of PRODUCTION_REQUIRED) {
      if (v[name] === undefined) fail(name, "is required in production");
    }
    for (const name of PRODUCTION_HTTPS) {
      const url = v[name];
      if (url !== undefined && !isHttpsUrl(url)) fail(name, "must use https in production");
    }
    if (v.ASKFOLIO_ALLOWED_ORIGINS?.some((origin) => !origin.startsWith("https://"))) {
      fail("ASKFOLIO_ALLOWED_ORIGINS", "must list https origins only in production");
    }
    if (
      v.ASKFOLIO_TURNSTILE_SITE_KEY !== undefined &&
      TURNSTILE_TEST_SITE_KEYS.includes(v.ASKFOLIO_TURNSTILE_SITE_KEY)
    ) {
      fail("ASKFOLIO_TURNSTILE_SITE_KEY", "must not be a Turnstile test key in production");
    }
    const secret = v.ASKFOLIO_TURNSTILE_SECRET;
    if (secret !== undefined && TURNSTILE_TEST_SECRETS.includes(secret.reveal())) {
      fail("ASKFOLIO_TURNSTILE_SECRET", "must not be a Turnstile test key in production");
    }
    // Task 58: a rejected candidate may hold private code, and a production log leaves the machine.
    if (v.ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES === true) {
      fail(
        "ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES",
        "must not be true in production: it writes rejected candidates, which may hold private code, to the log",
      );
    }
  }
  if (v.ASKFOLIO_STATE_URL !== undefined && v.ASKFOLIO_STATE_SECRET === undefined) {
    fail("ASKFOLIO_STATE_SECRET", "is required when ASKFOLIO_STATE_URL is set");
  }

  if (errors.length > 0) {
    errors.sort((a, b) => a.variable.localeCompare(b.variable));
    return deepFreeze({ ok: false, errors, warnings });
  }

  // Development conveniences (production has all of these, checked above).
  const turnstileSiteKey =
    v.ASKFOLIO_TURNSTILE_SITE_KEY ?? DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SITE_KEY;
  const turnstileSecret =
    v.ASKFOLIO_TURNSTILE_SECRET ??
    new RedactedString(DEVELOPMENT_DEFAULTS.ASKFOLIO_TURNSTILE_SECRET);
  const turnstileTestSecret = TURNSTILE_TEST_SECRETS.includes(turnstileSecret.reveal());
  if (turnstileTestSecret || TURNSTILE_TEST_SITE_KEYS.includes(turnstileSiteKey)) {
    warnings.push({
      code: "turnstile_test_keys",
      variables: ["ASKFOLIO_TURNSTILE_SITE_KEY", "ASKFOLIO_TURNSTILE_SECRET"],
      message: "Turnstile test keys are configured: every visitor passes or fails the bot check",
    });
  }
  const sessionSecretGenerated = v.ASKFOLIO_SESSION_SECRET === undefined;
  if (sessionSecretGenerated) {
    warnings.push({
      code: "generated_session_secret",
      variables: ["ASKFOLIO_SESSION_SECRET"],
      message: "ASKFOLIO_SESSION_SECRET is empty: a random secret is used, sessions end on restart",
    });
  }
  const stateStore: StateStoreConfig =
    v.ASKFOLIO_STATE_URL === undefined
      ? { kind: "memory" }
      : {
          kind: "convex",
          url: v.ASKFOLIO_STATE_URL,
          secret: required(v.ASKFOLIO_STATE_SECRET),
        };
  if (stateStore.kind === "memory") {
    warnings.push({
      code: "memory_state_store",
      variables: ["ASKFOLIO_STATE_URL"],
      message: "ASKFOLIO_STATE_URL is empty: state is kept in memory for the life of the process",
    });
  }
  const llmProviders = required(v.ASKFOLIO_LLM_PROVIDERS);
  const llmBaseUrl = required(v.ASKFOLIO_LLM_BASE_URL);
  const defaultPrices = LLM_PRICE_VARIABLES.filter((name) => isUnset(env, name));
  if (
    llmProviders.includes("openai-compatible") &&
    !isOpenRouterBaseUrl(llmBaseUrl) &&
    defaultPrices.length > 0
  ) {
    warnings.push({
      code: "default_llm_prices",
      variables: defaultPrices,
      message:
        "ASKFOLIO_LLM_BASE_URL is not OpenRouter and some ASKFOLIO_LLM_PRICE_* variables keep their pessimistic defaults",
    });
  }

  // Haiku 5.5's list prices are the defaults only while the model is the default one (D34). The
  // long-prompt factor keeps its pessimistic default for every model, and another model's
  // operator states it with the prices (D36).
  const anthropicModel = required(v.ASKFOLIO_ANTHROPIC_MODEL);
  const anthropicPrices: Partial<Record<(typeof ANTHROPIC_PRICE_VARIABLES)[number][0], number>> =
    {};
  if (anthropicModel !== CONFIG_DEFAULTS.ASKFOLIO_ANTHROPIC_MODEL) {
    const unset = ANTHROPIC_PRICE_VARIABLES.filter(([name]) => isUnset(env, name));
    for (const [name, fallback] of unset) anthropicPrices[name] = LIMIT_SPECS[fallback].default;
    const unsetFactor = isUnset(env, "ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR");
    if (llmProviders.includes("anthropic") && (unset.length > 0 || unsetFactor)) {
      warnings.push({
        code: "default_llm_prices",
        variables: [
          ...unset.map(([name]) => name),
          ...(unsetFactor ? ["ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR"] : []),
        ],
        message: `ASKFOLIO_ANTHROPIC_MODEL is not the default model and part of its price list is unset: each unset ASKFOLIO_ANTHROPIC_PRICE_* takes the pessimistic default of ASKFOLIO_LLM_PRICE_*, and an unset ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR stays ${LIMIT_SPECS.ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR.default}`,
      });
    }
  }

  const debugLogRejectedCandidates = required(v.ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES);
  if (debugLogRejectedCandidates) {
    warnings.push({
      code: "debug_log_rejected_candidates",
      variables: ["ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES"],
      message:
        "ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES is true: the rejected candidates of chat turns on private projects are written to the log, which may then hold private code",
    });
  }

  const limits = Object.fromEntries(
    SERVICE_LIMIT_NAMES.map((name) => [configKey(name), required(v[name])]),
  ) as { [N in ServiceLimitName as ConfigKey<N>]: number };
  for (const [name, price] of Object.entries(anthropicPrices)) {
    limits[configKey(name as ServiceLimitName)] = price;
  }

  const config: ServiceConfig = {
    ...limits,
    env: production ? "production" : "development",
    logLevel: required(v.ASKFOLIO_LOG_LEVEL),
    llmProviders,
    llmBaseUrl,
    llmApiKey: v.ASKFOLIO_LLM_API_KEY ?? null,
    llmModel: required(v.ASKFOLIO_LLM_MODEL),
    llmProviderOptions: v.ASKFOLIO_LLM_PROVIDER_OPTIONS ?? defaultProviderOptions(llmBaseUrl),
    llmCacheControl: required(v.ASKFOLIO_LLM_CACHE_CONTROL),
    llmReasoningEffort: v.ASKFOLIO_LLM_REASONING_EFFORT ?? null,
    anthropicApiKey: v.ASKFOLIO_ANTHROPIC_API_KEY ?? null,
    anthropicModel,
    anthropicEffort: v.ASKFOLIO_ANTHROPIC_EFFORT ?? null,
    anthropicBaseUrl: required(v.ASKFOLIO_ANTHROPIC_BASE_URL),
    allowedOrigins:
      v.ASKFOLIO_ALLOWED_ORIGINS ?? Object.freeze([DEVELOPMENT_DEFAULTS.ASKFOLIO_ALLOWED_ORIGINS]),
    clientIpHeader: required(v.ASKFOLIO_CLIENT_IP_HEADER),
    sessionSecret: v.ASKFOLIO_SESSION_SECRET ?? new RedactedString(randomSecret()),
    sessionSecretGenerated,
    turnstileSecret,
    turnstileSiteKey,
    turnstileTestSecret,
    judgeApiKey: v.ASKFOLIO_JUDGE_API_KEY ?? null,
    judgeBaseUrl: required(v.ASKFOLIO_JUDGE_BASE_URL),
    judgeModel: required(v.ASKFOLIO_JUDGE_MODEL),
    judgeObservePublic: required(v.ASKFOLIO_JUDGE_OBSERVE_PUBLIC),
    debugLogRejectedCandidates,
    snapshotDir: required(v.ASKFOLIO_SNAPSHOT_DIR),
    stateStore,
  };
  return deepFreeze({ ok: true, config, warnings });
}

// CLI (S13): each command reads only what it needs; production rules apply to the service only.

/**
 * The configurations of the CLI's commands. `eval` and `eval score` are named with their grader
 * (D33): only the API grader, `--grader api`, reads `ASKFOLIO_LLM_*`; the default local grader
 * needs no model key. `eval` (both graders) reads `ASKFOLIO_ALLOWED_ORIGINS` for its requests.
 */
export const CLI_COMMANDS = [
  "init",
  "project",
  "build",
  "card",
  "push",
  "eval",
  "eval --grader api",
  "eval score",
  "eval score --grader api",
  "log export",
  "guide",
] as const;
export type CliCommand = (typeof CLI_COMMANDS)[number];

/** The commands that grade through the API grader, hence read `ASKFOLIO_LLM_*` (D33). */
type CliApiGraderCommand = "eval --grader api" | "eval score --grader api";
/** The commands that replay cases against a service. */
type CliReplayCommand = "eval" | "eval --grader api";

const CLI_API_GRADER_COMMANDS: readonly CliCommand[] = [
  "eval --grader api",
  "eval score --grader api",
];
const CLI_REPLAY_COMMANDS: readonly CliCommand[] = ["eval", "eval --grader api"];

type CliLlmConfig = {
  readonly llmBaseUrl: string;
  readonly llmApiKey: RedactedString;
  readonly llmModel: string;
  readonly llmProviderOptions: Readonly<Record<string, unknown>>;
  readonly llmTimeoutMs: number;
  readonly llmMaxRetries: number;
};

type CliStateConfig = { readonly stateUrl: string; readonly stateSecret: RedactedString };

export type CliConfig<C extends CliCommand = CliCommand> = {
  readonly command: C;
  readonly env: Environment;
  readonly logLevel: LogLevel;
} & (C extends CliApiGraderCommand ? CliLlmConfig : unknown) &
  (C extends CliReplayCommand ? { readonly allowedOrigins: readonly string[] | null } : unknown) &
  (C extends "push" ? { readonly publicUrl: string | null } : unknown) &
  (C extends "log export" ? CliStateConfig : unknown);

const CLI_LLM_VARIABLES = [
  "ASKFOLIO_LLM_BASE_URL",
  "ASKFOLIO_LLM_API_KEY",
  "ASKFOLIO_LLM_MODEL",
  "ASKFOLIO_LLM_PROVIDER_OPTIONS",
  "ASKFOLIO_LLM_TIMEOUT_MS",
  "ASKFOLIO_LLM_MAX_RETRIES",
] as const;

type CliVariable = keyof typeof cliEnvSchema.shape;

function cliVariables(command: CliCommand): readonly CliVariable[] {
  const names: CliVariable[] = ["ASKFOLIO_ENV", "ASKFOLIO_LOG_LEVEL"];
  if (CLI_API_GRADER_COMMANDS.includes(command)) names.push(...CLI_LLM_VARIABLES);
  if (CLI_REPLAY_COMMANDS.includes(command)) names.push("ASKFOLIO_ALLOWED_ORIGINS");
  if (command === "push") names.push("ASKFOLIO_PUBLIC_URL");
  if (command === "log export") names.push("ASKFOLIO_STATE_URL", "ASKFOLIO_STATE_SECRET");
  return names;
}

/** Parses the variables `command` reads (docs/07 §1.3). */
export function parseCliConfig<C extends CliCommand>(
  env: EnvInput,
  command: C,
): ConfigResult<CliConfig<C>> {
  const warnings = variableWarnings(env, "cli");
  const shape = Object.fromEntries(
    cliVariables(command).map((name) => [name, cliEnvSchema.shape[name]]),
  ) as Partial<typeof cliEnvSchema.shape>;
  const { values: v, errors } = readVariables(shape as typeof cliEnvSchema.shape, env);
  const failed = new Set(errors.map((error) => error.variable));
  const requireValue = (name: CliVariable): void => {
    if (!failed.has(name) && v[name] === undefined) {
      errors.push({ variable: name, rule: `is required by askfolio ${command}` });
    }
  };
  if (CLI_API_GRADER_COMMANDS.includes(command)) requireValue("ASKFOLIO_LLM_API_KEY");
  if (command === "log export") {
    requireValue("ASKFOLIO_STATE_URL");
    requireValue("ASKFOLIO_STATE_SECRET");
  }
  if (errors.length > 0) {
    errors.sort((a, b) => a.variable.localeCompare(b.variable));
    return deepFreeze({ ok: false, errors, warnings });
  }

  const config: Record<string, unknown> = {
    command,
    env: v.ASKFOLIO_ENV === "development" ? "development" : "production",
    logLevel: required(v.ASKFOLIO_LOG_LEVEL),
  };
  if (CLI_API_GRADER_COMMANDS.includes(command)) {
    const llmBaseUrl = required(v.ASKFOLIO_LLM_BASE_URL);
    Object.assign(config, {
      llmBaseUrl,
      llmApiKey: required(v.ASKFOLIO_LLM_API_KEY),
      llmModel: required(v.ASKFOLIO_LLM_MODEL),
      llmProviderOptions: v.ASKFOLIO_LLM_PROVIDER_OPTIONS ?? defaultProviderOptions(llmBaseUrl),
      llmTimeoutMs: required(v.ASKFOLIO_LLM_TIMEOUT_MS),
      llmMaxRetries: required(v.ASKFOLIO_LLM_MAX_RETRIES),
    } satisfies CliLlmConfig);
  }
  if (CLI_REPLAY_COMMANDS.includes(command))
    config.allowedOrigins = v.ASKFOLIO_ALLOWED_ORIGINS ?? null;
  if (command === "push") config.publicUrl = v.ASKFOLIO_PUBLIC_URL ?? null;
  if (command === "log export") {
    Object.assign(config, {
      stateUrl: required(v.ASKFOLIO_STATE_URL),
      stateSecret: required(v.ASKFOLIO_STATE_SECRET),
    } satisfies CliStateConfig);
  }
  return deepFreeze({ ok: true, config: config as CliConfig<C>, warnings });
}
