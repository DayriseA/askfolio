// Cloudflare Turnstile Siteverify (docs/03 §4.3, docs/06 §4.3). One verification per session
// creation: `secret`, `response`, `remoteip` and an `idempotency_key` (a UUID, reused only for the
// single retry on a network error), each attempt bounded by the 5 s timeout. The token passes
// only with `success: true` and, unless a documented test secret is configured (S11), a `hostname`
// equal to the host of an allowed origin (`localhost` also accepted in development) and an
// `action`, when present, equal to `askfolio_session`. Siteverify unreachable fails closed
// (`503 service_unavailable`), never open (AGENTS.md rule 12). `fetch` is injectable: automated
// tests stub Siteverify and never reach Cloudflare (S14).
import { randomUUID } from "node:crypto";
import {
  type RedactedString,
  TURNSTILE_ACTION,
  TURNSTILE_SITEVERIFY_TIMEOUT_MS,
} from "@askfolio/shared";
import { z } from "zod";

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The fields of a Siteverify answer the service reads; any other field is ignored. */
const SiteverifyResponseSchema = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
  "error-codes": z.array(z.string()).optional(),
});

export type TurnstileOutcome =
  | { readonly ok: true }
  /** The token was refused: `403 turnstile_failed`. `reason` names Cloudflare's error codes. */
  | { readonly ok: false; readonly kind: "failed"; readonly reason: readonly string[] }
  /** Siteverify could not be reached or answered unreadably: `503 service_unavailable`. */
  | { readonly ok: false; readonly kind: "unavailable"; readonly reason: string };

export type TurnstileVerifier = {
  verify(token: string, remoteIp: string | null): Promise<TurnstileOutcome>;
};

export type TurnstileClientOptions = {
  secret: RedactedString;
  /** `true` for a Cloudflare test secret: hostname and action are not checked (S11). */
  testSecret: boolean;
  /** `ASKFOLIO_ALLOWED_ORIGINS`: their hosts are the accepted hostnames. */
  allowedOrigins: readonly string[];
  /** `ASKFOLIO_ENV=development`: `localhost` is accepted too. */
  development: boolean;
  /** The `fetch` to call; the global `fetch` at call time when absent. */
  fetch?: typeof globalThis.fetch;
  /** Per-attempt timeout; `TURNSTILE_SITEVERIFY_TIMEOUT_MS` by default (tests shorten it). */
  timeoutMs?: number;
  /** The idempotency key source; `crypto.randomUUID` by default. */
  uuid?: () => string;
};

/** The accepted `hostname` values: the host name of every allowed origin. */
export function acceptedHostnames(
  allowedOrigins: readonly string[],
  development: boolean,
): ReadonlySet<string> {
  const hosts = new Set(allowedOrigins.map((origin) => new URL(origin).hostname));
  if (development) hosts.add("localhost");
  return hosts;
}

type Attempt =
  | { readonly kind: "answer"; readonly status: number; readonly body: unknown }
  | { readonly kind: "network"; readonly reason: string };

export function createTurnstileClient(options: TurnstileClientOptions): TurnstileVerifier {
  const timeoutMs = options.timeoutMs ?? TURNSTILE_SITEVERIFY_TIMEOUT_MS;
  const uuid = options.uuid ?? randomUUID;
  const hostnames = acceptedHostnames(options.allowedOrigins, options.development);

  async function attempt(form: URLSearchParams): Promise<Attempt> {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(SITEVERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
        signal: timeout,
      });
      if (response.status >= 500) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: "network", reason: "http_5xx" };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { kind: "answer", status: response.status, body: null };
      }
      return { kind: "answer", status: response.status, body };
    } catch {
      return { kind: "network", reason: timeout.aborted ? "timeout" : "network" };
    }
  }

  return {
    async verify(token, remoteIp) {
      const form = new URLSearchParams({
        secret: options.secret.reveal(),
        response: token,
        idempotency_key: uuid(),
      });
      if (remoteIp !== null) form.set("remoteip", remoteIp);
      let result = await attempt(form);
      // One retry, with the same idempotency key, on a network error or a timeout.
      if (result.kind === "network") result = await attempt(form);
      if (result.kind === "network")
        return { ok: false, kind: "unavailable", reason: result.reason };
      const parsed = SiteverifyResponseSchema.safeParse(result.body);
      if (!parsed.success) return { ok: false, kind: "unavailable", reason: "unreadable" };
      const answer = parsed.data;
      if (!answer.success) {
        return { ok: false, kind: "failed", reason: answer["error-codes"] ?? [] };
      }
      if (!options.testSecret) {
        if (answer.hostname === undefined || !hostnames.has(answer.hostname)) {
          return { ok: false, kind: "failed", reason: ["hostname-mismatch"] };
        }
        if (
          answer.action !== undefined &&
          answer.action !== "" &&
          answer.action !== TURNSTILE_ACTION
        ) {
          return { ok: false, kind: "failed", reason: ["action-mismatch"] };
        }
      }
      return { ok: true };
    },
  };
}
