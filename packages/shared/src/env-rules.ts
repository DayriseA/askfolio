// Rules for single environment values (docs/10-configuration-reference.md §7), shared by the
// service and CLI configuration (config.ts) and the Convex environment (convex-env.ts), so the
// two schemas cannot drift. Free of Node built-ins: this module also runs inside Convex.
//
// Every rule is a Zod schema from the raw value (`undefined` when the variable is unset or
// empty) to the parsed value. Error messages state the rule and never contain the value.
import { z } from "zod";
import { LIMIT_SPECS, type LimitName } from "./limits.js";
import { codePointLength } from "./text.js";

/** An environment, such as `process.env`. Only `ASKFOLIO_*` names are read. */
export type EnvInput = Readonly<Record<string, string | undefined>>;

/** A variable that failed its rule: name and rule only, never the value. */
export type ConfigError = { readonly variable: string; readonly rule: string };

/** One line per invalid variable, as printed at startup. */
export function formatConfigError(error: ConfigError): string {
  return `${error.variable}: ${error.rule}`;
}

const REDACTED = "[redacted]";

/**
 * A secret value (`*_API_KEY`, `*_SECRET`). Its string and JSON forms are `[redacted]`; the value
 * is only available through `reveal()`, at the point of use.
 */
export class RedactedString {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
    Object.freeze(this);
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return REDACTED;
  }
}

/** Minimum length of `ASKFOLIO_SESSION_SECRET` and `ASKFOLIO_STATE_SECRET`. */
export const SECRET_MIN_CHARS = 32;

export type Rule<T> = z.ZodType<T, string | undefined>;

/** The outcome of a rule that rejects its value: the rule, never the value. */
export class Invalid {
  constructor(readonly message: string) {}
}

export function invalid(message: string): Invalid {
  return new Invalid(message);
}

export function rule<T>(parse: (raw: string | undefined) => T | Invalid): Rule<T> {
  return z
    .string()
    .optional()
    .transform((raw, ctx) => {
      const result = parse(raw);
      if (result instanceof Invalid) {
        ctx.addIssue({ code: "custom", message: result.message });
        return z.NEVER;
      }
      return result;
    });
}

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function describeRange(name: LimitName): string {
  const spec = LIMIT_SPECS[name];
  const kind = spec.integer ? "an integer" : "a decimal number";
  return spec.max === Number.MAX_SAFE_INTEGER
    ? `must be ${kind} >= ${spec.min}`
    : `must be ${kind} between ${spec.min} and ${spec.max}`;
}

/** A numeric variable of `LIMIT_SPECS`: finite, in range, integer when the table says `int`. */
export function numberRule(name: LimitName): Rule<number> {
  const spec = LIMIT_SPECS[name];
  const message = describeRange(name);
  return rule((raw) => {
    if (raw === undefined) return spec.default;
    if (!(spec.integer ? INTEGER : DECIMAL).test(raw)) return invalid(message);
    const value = Number(raw);
    if (!Number.isFinite(value) || value < spec.min || value > spec.max) return invalid(message);
    if (spec.integer && !Number.isSafeInteger(value)) return invalid(message);
    return value;
  });
}

/** Exactly `true` or `false`. */
export function booleanRule(defaultValue: boolean): Rule<boolean> {
  return rule((raw) => {
    if (raw === undefined) return defaultValue;
    if (raw === "true") return true;
    if (raw === "false") return false;
    return invalid("must be true or false");
  });
}

/** One of `values`, case-sensitive. */
export function enumRule<const V extends string>(values: readonly V[], defaultValue: V): Rule<V> {
  const message = `must be one of ${values.join(", ")}`;
  return rule((raw) => {
    if (raw === undefined) return defaultValue;
    return (values as readonly string[]).includes(raw) ? (raw as V) : invalid(message);
  });
}

/** A non-empty string, `defaultValue` when unset. */
export function stringRule(defaultValue: string): Rule<string>;
export function stringRule(): Rule<string | undefined>;
export function stringRule(defaultValue?: string): Rule<string | undefined> {
  return rule((raw) => raw ?? defaultValue);
}

/** A secret of at least `minChars` characters, `undefined` when unset. */
export function secretRule(minChars = 1): Rule<RedactedString | undefined> {
  return rule((raw) => {
    if (raw === undefined) return undefined;
    if (codePointLength(raw) < minChars) return invalid(`must be at least ${minChars} characters`);
    return new RedactedString(raw);
  });
}

/**
 * `ASKFOLIO_STATE_SECRET`, in the service and CLI configuration (docs/10 §2.7) and in the Convex
 * deployment (§4): one rule, so the two schemas cannot drift.
 */
export const stateSecretRule = secretRule(SECRET_MIN_CHARS);

/** Wraps a rule whose value may be unset into one that requires it. */
export function requiredRule<T>(base: Rule<T | undefined>): Rule<T> {
  return base.transform((value, ctx) => {
    if (value === undefined) {
      ctx.addIssue({ code: "custom", message: "is required" });
      return z.NEVER;
    }
    return value;
  });
}

// URLs and origins. `URL` exists in Node, browsers and Convex; it is reached through `globalThis`
// because the root entry is compiled without DOM or Node type libraries.

type ParsedUrl = {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly origin: string;
};

export function tryParseUrl(value: string): ParsedUrl | null {
  const UrlConstructor = (globalThis as unknown as { URL: new (input: string) => ParsedUrl }).URL;
  try {
    return new UrlConstructor(value);
  } catch {
    return null;
  }
}

/** An absolute `http` or `https` URL, kept as written. */
export function urlRule(defaultValue: string): Rule<string>;
export function urlRule(): Rule<string | undefined>;
export function urlRule(defaultValue?: string): Rule<string | undefined> {
  return rule((raw) => {
    if (raw === undefined) return defaultValue;
    const url = tryParseUrl(raw);
    if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
      return invalid("must be an absolute http or https URL");
    }
    return raw;
  });
}

export function isHttpsUrl(value: string): boolean {
  return tryParseUrl(value)?.protocol === "https:";
}

/**
 * A comma-separated list of exact origins, normalised to `scheme://host[:port]`. A path, query,
 * fragment, credentials, wildcard, trailing slash or empty entry is an error.
 */
export function originsRule(): Rule<readonly string[] | undefined> {
  const message = "must be a comma-separated list of scheme://host[:port] origins";
  return rule((raw) => {
    if (raw === undefined) return undefined;
    const origins: string[] = [];
    for (const entry of raw.split(",")) {
      if (entry === "" || entry.includes("*") || entry.endsWith("/")) return invalid(message);
      if (entry.includes("?") || entry.includes("#")) return invalid(message);
      const url = tryParseUrl(entry);
      if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
        return invalid(message);
      }
      if (url.username !== "" || url.password !== "" || url.pathname !== "/") {
        return invalid(message);
      }
      if (!origins.includes(url.origin)) origins.push(url.origin);
    }
    return Object.freeze(origins);
  });
}

/** Size of a string in UTF-8 bytes (a lone surrogate counts as U+FFFD, three bytes). */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    bytes += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Deep-freezes plain objects and arrays; returns its argument. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** Reads `names` from `env` with their rules; an empty value counts as unset. */
export function readVariables<S extends Record<string, Rule<unknown>>>(
  shape: S,
  env: EnvInput,
  options: { readonly keepEmpty?: readonly string[] } = {},
): { values: Partial<{ [K in keyof S]: z.output<S[K]> }>; errors: ConfigError[] } {
  const values: Partial<{ [K in keyof S]: z.output<S[K]> }> = {};
  const errors: ConfigError[] = [];
  for (const name of Object.keys(shape) as (keyof S & string)[]) {
    const raw = env[name];
    const value = raw === "" && !(options.keepEmpty ?? []).includes(name) ? undefined : raw;
    const result = (shape[name] as Rule<unknown>).safeParse(value);
    if (result.success) {
      values[name] = result.data as z.output<S[typeof name]>;
    } else {
      errors.push({ variable: name, rule: result.error.issues[0]?.message ?? "is invalid" });
    }
  }
  return { values, errors };
}
