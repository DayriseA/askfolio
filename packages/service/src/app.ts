// The Hono application (docs/03-api-contract.md): routes, conventions, CORS, error bodies and the
// request log. It holds no I/O of its own beyond the request: the snapshot, the providers and the
// lifecycle are passed in, so tests drive it with `app.request()` or a real server alike.
import { randomUUID } from "node:crypto";
import {
  CreateSessionRequestSchema,
  type ErrorCode,
  JOB_OFFER_MULTIPART_OVERHEAD_BYTES,
  type ServiceConfig,
} from "@askfolio/shared";
import type { HttpBindings } from "@hono/node-server";
import { type Context, Hono } from "hono";
import type { ChatEngine } from "./chat/turn.js";
import { clientIpKey, resolveClientIp } from "./client-ip.js";
import {
  allowedOrigin,
  HEALTH_CORS_HEADERS,
  ORIGIN_NOT_ALLOWED,
  postCorsHeaders,
  preflightHeaders,
  withHeaders,
} from "./cors.js";
import { type BudgetStateProvider, healthResponse, type StateStatusProvider } from "./health.js";
import { errorResponse, jsonResponse, methodNotAllowed, type Rejection } from "./http-errors.js";
import type { JobOfferEngine } from "./job-offer/run.js";
import type { Logger } from "./logger.js";
import {
  acceptingCheck,
  type BodyLimits,
  bearerTokenCheck,
  bodySizeCheck,
  type Checks,
  concurrencyCheck,
  contentTypeCheck,
  newRequestState,
  originCheck,
  type RequestState,
  runChecks,
  schemaCheck,
  scopeCheck,
} from "./pipeline.js";
import { type ChatRouteOptions, chatHandler, chatSchemaCheck, chatScopeOf } from "./routes/chat.js";
import {
  type JobOfferRouteOptions,
  jobOfferHandler,
  jobOfferSchemaCheck,
  jobOfferScopeOf,
} from "./routes/job-offer.js";
import { sessionsHandler } from "./routes/sessions.js";
import type { SnapshotVersion } from "./snapshot/version.js";
import type { ServiceState } from "./state/wiring.js";

export const ROUTES = Object.freeze({
  health: "/v1/health",
  sessions: "/v1/sessions",
  chat: "/v1/chat",
  jobOffer: "/v1/job-offer",
} as const);

/** Methods of each known path, for `405` answers. */
export const HEALTH_METHODS: readonly string[] = Object.freeze(["GET", "HEAD"]);
export const POST_METHODS: readonly string[] = Object.freeze(["POST", "OPTIONS"]);

export type AppEnv = {
  // Absent when the app is driven by `app.request()` without a Node server.
  Bindings: Partial<HttpBindings>;
  Variables: {
    requestId: string;
    /** Matched route pattern, `null` for an unknown path. Logged instead of the raw path. */
    route: string | null;
    /** Error code of the response, when it is an error. */
    errorCode: ErrorCode | null;
    /** Requested scope, once known (task 20). */
    scope: string | null;
    /** Client address, sent only to Turnstile Siteverify as `remoteip`; never logged or stored. */
    clientIp: string | null;
    /** Per-IP key (IPv4, or IPv6 /64): hashed with the daily salt before use, never logged. */
    clientKey: string | null;
    /** Hash of `clientKey` with the day's salt, once a route computed it (logged). */
    ipHash: string | null;
  };
};

export type AppDeps = {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly snapshot: SnapshotVersion | null;
  /** `@askfolio/service` version, reported by health. */
  readonly version: string;
  readonly isDraining: () => boolean;
  /** The state wiring: store holder, clock, budget mirror, IP hashing, slots, Turnstile. */
  readonly serviceState: ServiceState;
  /** What `POST /v1/chat` runs: the agent runtime, the validation layer, the judge. */
  readonly chat: ChatEngine;
  /** Deadlines and keepalive of the chat stream (tests). */
  readonly chatOptions?: ChatRouteOptions;
  /** What `POST /v1/job-offer` runs besides the chat engine: segment 3, PDF extraction. */
  readonly jobOffer: JobOfferEngine;
  /** Deadlines and keepalive of the job-offer stream (tests). */
  readonly jobOfferOptions?: JobOfferRouteOptions;
  /** Health `budget`; the one of `serviceState` by default. */
  readonly budget?: BudgetStateProvider;
  /** Health `state`; the one of `serviceState` by default. */
  readonly state?: StateStatusProvider;
};

/** A POST route's work after the pipeline: a response, or a refusal answered as an error body. */
export type PostHandler = (
  c: Context<AppEnv>,
  state: RequestState,
) => Response | Rejection | Promise<Response | Rejection>;

function fail(c: Context<AppEnv>, rejection: Rejection): Response {
  c.set("errorCode", rejection.code);
  return errorResponse(rejection);
}

/**
 * Logs an unexpected error. On the job-offer route only its class is logged: an error object can
 * carry the request it failed on (an AI SDK `APICallError` holds `requestBodyValues`, the offer),
 * and rule 9 must hold by structure, whatever its message says.
 */
function internalError(c: Context<AppEnv>, logger: Logger, error: unknown): Response {
  const route = c.get("route");
  const detail =
    route === ROUTES.jobOffer
      ? { errorClass: error instanceof Error ? error.name || error.constructor.name : typeof error }
      : { err: error };
  logger.error(
    { event: "internal_error", requestId: c.get("requestId"), route, ...detail },
    "unexpected error",
  );
  return fail(c, { code: "internal_error" });
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { config, logger } = deps;
  const budget = deps.budget ?? deps.serviceState.healthBudget;
  const state = deps.state ?? deps.serviceState.stateStatus;
  const app = new Hono<AppEnv>();
  // A configured client-IP header that a POST lacks is reported once per process (name only).
  let warnedMissingIpHeader = false;

  // Request log (docs/06 §9): request id, route, status, latency, scope, error code and the IP
  // hash. Never a body, a header value, a query string or a raw IP.
  app.use("*", async (c, next) => {
    const start = performance.now();
    c.set("requestId", randomUUID());
    c.set("route", null);
    c.set("errorCode", null);
    c.set("scope", null);
    const ip = resolveClientIp(
      c.req.raw.headers,
      c.env?.incoming?.socket?.remoteAddress,
      config.clientIpHeader,
    );
    c.set("clientIp", ip);
    const ipHeader = config.clientIpHeader;
    if (
      ipHeader !== null &&
      !warnedMissingIpHeader &&
      c.req.method === "POST" &&
      c.req.raw.headers.get(ipHeader) === null
    ) {
      warnedMissingIpHeader = true;
      logger.warn(
        { event: "client_ip_header_missing", header: ipHeader },
        "a request lacks the configured client IP header: the socket address is used",
      );
    }
    c.set("clientKey", ip === null ? null : clientIpKey(ip));
    c.set("ipHash", null);
    await next();
    if (deps.isDraining()) c.res.headers.set("Connection", "close");
    const route = c.get("route");
    const fields = {
      event: "request",
      requestId: c.get("requestId"),
      method: c.req.method,
      route,
      status: c.res.status,
      latencyMs: Math.round((performance.now() - start) * 10) / 10,
      scope: c.get("scope"),
      errorCode: c.get("errorCode"),
      // The hash a route computed, else today's hash when the salt is cached (no store call).
      ipHash: c.get("ipHash") ?? deps.serviceState.ipHasher.peek(c.get("clientKey")),
    };
    // Health is polled by the widget and the platform: logged at debug only.
    if (route === ROUTES.health) logger.debug(fields, "request");
    else logger.info(fields, "request");
  });

  // GET /v1/health (docs/03 §9): public, from memory.
  app.get(ROUTES.health, (c) => {
    c.set("route", ROUTES.health);
    const body = healthResponse({
      version: deps.version,
      snapshot: deps.snapshot,
      turnstileSiteKey: config.turnstileSiteKey,
      budget,
      state,
    });
    return jsonResponse(200, body, HEALTH_CORS_HEADERS);
  });
  app.all(ROUTES.health, (c) => {
    c.set("route", ROUTES.health);
    return fail(c, methodNotAllowed(HEALTH_METHODS));
  });

  // The POST routes: preflight, then the pipeline of docs/03 §2.1.
  const postRoute = (path: string, checks: Checks, handle: PostHandler): void => {
    app.options(path, (c) => {
      c.set("route", path);
      const origin = allowedOrigin(c.req.header("origin"), config.allowedOrigins);
      if (origin === null) return fail(c, ORIGIN_NOT_ALLOWED);
      return new Response(null, { status: 204, headers: preflightHeaders(origin) });
    });
    app.post(path, async (c) => {
      c.set("route", path);
      const requestState = newRequestState(c.req.raw);
      let response: Response;
      try {
        const rejection = await runChecks(requestState, {
          ...checks,
          origin: originCheck(config.allowedOrigins),
          accepting: acceptingCheck(deps.isDraining),
        });
        const outcome = rejection ?? (await handle(c, requestState));
        response = outcome instanceof Response ? outcome : fail(c, outcome);
      } catch (error) {
        response = internalError(c, logger, error);
      } finally {
        for (const release of requestState.releases.splice(0)) release();
      }
      const origin = requestState.origin;
      return origin === undefined ? response : withHeaders(response, postCorsHeaders(origin));
    });
    app.all(path, (c) => {
      c.set("route", path);
      return fail(c, methodNotAllowed(POST_METHODS));
    });
  };

  const jsonOnly = (limit: number): Checks => ({
    contentType: contentTypeCheck({ json: limit }),
    bodySize: bodySizeCheck,
  });
  const jobOfferLimits: BodyLimits = {
    json: config.jobOfferMaxBodyBytes,
    multipart: config.pdfMaxBytes + JOB_OFFER_MULTIPART_OVERHEAD_BYTES,
  };

  postRoute(
    ROUTES.sessions,
    { ...jsonOnly(config.maxJsonBodyBytes), schema: schemaCheck(CreateSessionRequestSchema) },
    sessionsHandler({ config, state: deps.serviceState, logger }),
  );
  // Chat and job offer: the session token, then a concurrency slot; `runChecks` keeps the order of
  // docs/03 §2.1 (schema and scope sit between them).
  const sessionChecks: Checks = {
    bearerToken: bearerTokenCheck(config.sessionSecret, deps.serviceState.clock),
    concurrency: concurrencyCheck(deps.serviceState.slots),
  };
  postRoute(
    ROUTES.chat,
    {
      ...jsonOnly(config.maxJsonBodyBytes),
      ...sessionChecks,
      schema: chatSchemaCheck(config),
      scope: scopeCheck(deps.snapshot, chatScopeOf),
    },
    chatHandler({
      config,
      snapshot: deps.snapshot,
      state: deps.serviceState,
      engine: deps.chat,
      logger,
      ...(deps.chatOptions === undefined ? {} : { options: deps.chatOptions }),
    }),
  );
  postRoute(
    ROUTES.jobOffer,
    {
      contentType: contentTypeCheck(jobOfferLimits),
      bodySize: bodySizeCheck,
      ...sessionChecks,
      schema: jobOfferSchemaCheck(config),
      scope: scopeCheck(deps.snapshot, jobOfferScopeOf),
    },
    jobOfferHandler({
      config,
      snapshot: deps.snapshot,
      state: deps.serviceState,
      engine: deps.chat,
      jobOffer: deps.jobOffer,
      logger,
      ...(deps.jobOfferOptions === undefined ? {} : { options: deps.jobOfferOptions }),
    }),
  );

  app.notFound((c) => fail(c, { code: "not_found" }));
  app.onError((error, c) => internalError(c, logger, error));
  return app;
}
