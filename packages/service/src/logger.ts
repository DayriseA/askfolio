// Structured logging (docs/06-security-and-abuse.md §8, §9): JSON lines on stdout at
// `ASKFOLIO_LOG_LEVEL`, UTC ISO timestamps. No level ever logs a request body, a message text, a
// token, a key or a raw IP. Secret configuration values are `RedactedString`s, serialised as
// `[redacted]`; the redaction paths below cover the fields that could still carry one. The one
// exception to "no message text" is the development option `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES`
// (task 58, refused in production): its `validation_candidate_rejected` lines hold the candidate in
// `candidateText` and `judgeRejected.text`, which no redaction path names, so they are kept as is.
import type { LogLevel } from "@askfolio/shared";
import { type DestinationStream, type Logger, pino, stdSerializers } from "pino";

export type { Logger } from "pino";

/** Value written in place of a redacted field. */
export const REDACTED = "[redacted]";

/** Field names that never reach a log line with their value, at the top level or one level down. */
const SECRET_FIELDS = [
  "authorization",
  "cookie",
  "token",
  "sessionToken",
  "turnstileToken",
  "secret",
  "apiKey",
  "llmApiKey",
  "judgeApiKey",
  "anthropicApiKey",
  "sessionSecret",
  "turnstileSecret",
  "stateSecret",
  "password",
] as const;

/** pino `redact` paths: each secret field at the top level, one and two levels down. */
export const REDACT_PATHS: readonly string[] = Object.freeze(
  SECRET_FIELDS.flatMap((field) => [field, `*.${field}`, `*.*.${field}`]),
);

/** A writable sink for log lines; `process.stdout` in production, a capture in tests. */
export type LogDestination = DestinationStream;

/**
 * Error serialiser: class name, message and stack, without the extra properties an error object
 * may carry (a request, headers or a body attached by a library).
 */
function serializeError(error: unknown): unknown {
  if (!(error instanceof Error)) return { type: typeof error };
  const serialized = stdSerializers.err(error);
  return { type: serialized.type, message: serialized.message, stack: serialized.stack };
}

export function createLogger(level: LogLevel, destination: LogDestination): Logger {
  return pino(
    {
      level,
      base: { service: "askfolio" },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: [...REDACT_PATHS], censor: REDACTED },
      serializers: { err: serializeError },
    },
    destination,
  );
}
