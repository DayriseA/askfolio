// The Hono application (docs/03-api-contract.md): routes, conventions, CORS, error bodies and the
// request log. It holds no I/O of its own beyond the request: the snapshot, the providers and the
// lifecycle are passed in, so tests drive it with `app.request()` or a real server alike.
import { randomUUID } from "node:crypto";
import {
  type ErrorCode,
  JOB_OFFER_MULTIPART_OVERHEAD_BYTES,
  type ServiceConfig,
} from "@askfolio/shared";
import type { HttpBindings } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { clientIpKey, resolveClientIp } from "./client-ip.js";
import {
  allowedOrigin,
  HEALTH_CORS_HEADERS,
  ORIGIN_NOT_ALLOWED,
  postCorsHeaders,
  preflightHeaders,
  withHeaders,
} from "./cors.js";
import {
  type BudgetStateProvider,
  healthResponse,
  OK_BUDGET,
  OK_STATE,
  type StateStatusProvider,
} from "./health.js";
import { errorResponse, jsonResponse, methodNotAllowed, type Rejection } from "./http-errors.js";
import type { Logger } from "./logger.js";
import {
  acceptingCheck,
  type BodyLimits,
  bodySizeCheck,
  type Checks,
  contentTypeCheck,
  newRequestState,
  originCheck,
  type RequestState,
  runChecks,
} from "./pipeline.js";
import type { SnapshotVersion } from "./snapshot/version.js";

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
    /** Per-IP key (IPv4, or IPv6 /64): hashed before use (task 15), never logged. */
    clientKey: string | null;
  };
};

export type AppDeps = {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly snapshot: SnapshotVersion | null;
  /** `@askfolio/service` version, reported by health. */
  readonly version: string;
  readonly isDraining: () => boolean;
  readonly budget?: BudgetStateProvider;
  readonly state?: StateStatusProvider;
};

type PostHandler = (c: Context<AppEnv>, state: RequestState) => Response | Promise<Response>;

function fail(c: Context<AppEnv>, rejection: Rejection): Response {
  c.set("errorCode", rejection.code);
  return errorResponse(rejection);
}

function internalError(c: Context<AppEnv>, logger: Logger, error: unknown): Response {
  logger.error(
    { event: "internal_error", requestId: c.get("requestId"), route: c.get("route"), err: error },
    "unexpected error",
  );
  return fail(c, { code: "internal_error" });
}

/** Stub of the agent routes until their task: generic checks pass, then `503`. */
const notAvailableYet: PostHandler = (c) =>
  fail(c, { code: "service_unavailable", message: "This endpoint is not available yet." });

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { config, logger } = deps;
  const budget = deps.budget ?? OK_BUDGET;
  const state = deps.state ?? OK_STATE;
  const app = new Hono<AppEnv>();

  // Request log (docs/06 §9): request id, route, status, latency, scope, error code and the IP
  // hash (task 15). Never a body, a header value, a query string or a raw IP.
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
    c.set("clientKey", ip === null ? null : clientIpKey(ip));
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
      ipHash: null,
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
        response = rejection === null ? await handle(c, requestState) : fail(c, rejection);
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

  postRoute(ROUTES.sessions, jsonOnly(config.maxJsonBodyBytes), notAvailableYet);
  postRoute(ROUTES.chat, jsonOnly(config.maxJsonBodyBytes), notAvailableYet);
  postRoute(
    ROUTES.jobOffer,
    { contentType: contentTypeCheck(jobOfferLimits), bodySize: bodySizeCheck },
    notAvailableYet,
  );

  app.notFound((c) => fail(c, { code: "not_found" }));
  app.onError((error, c) => internalError(c, logger, error));
  return app;
}
