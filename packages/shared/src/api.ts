// API request and response schemas (docs/03-api-contract.md §1.1, §4, §6, §7, §9).
//
// Request bodies are strict objects: an unknown field is a schema failure, hence
// `400 invalid_request` (S56). Responses and SSE payloads accept unknown fields, so a newer
// service does not break an older client.
import { z } from "zod";
import { SESSION_TOKEN_MAX_CHARS, TURNSTILE_TOKEN_MAX_CHARS } from "./limits.js";
import { ScopeSchema } from "./scope.js";
import { SnapshotVersionNameSchema } from "./snapshot.js";
import { BUDGET_LEVELS } from "./sse-parser.js";

/** 128 random bits, base64url without padding, prefixed with `c_`. */
export const ConversationIdSchema = z.string().regex(/^c_[A-Za-z0-9_-]{22}$/, {
  message: "must match ^c_[A-Za-z0-9_-]{22}$",
});
export type ConversationId = z.infer<typeof ConversationIdSchema>;

/** 128 random bits, base64url without padding, prefixed with `t_`. */
export const TurnIdSchema = z.string().regex(/^t_[A-Za-z0-9_-]{22}$/, {
  message: "must match ^t_[A-Za-z0-9_-]{22}$",
});
export type TurnId = z.infer<typeof TurnIdSchema>;

// §4.1 POST /v1/sessions

export const CreateSessionRequestSchema = z.strictObject({
  turnstileToken: z.string().min(1).max(TURNSTILE_TOKEN_MAX_CHARS),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

const count = z.number().int().nonnegative();

/** The limits a session works with, sent with the session token. */
export const SessionLimitsSchema = z.object({
  messagesPerSession: count, // ASKFOLIO_SESSION_MAX_MESSAGES
  jobOffersPerSession: count, // ASKFOLIO_RATE_JOB_OFFER_PER_SESSION
  maxMessageChars: count, // ASKFOLIO_MAX_MESSAGE_CHARS
  maxTurnsPerConversation: count, // ASKFOLIO_MAX_TURNS_PER_CONVERSATION
  jobOfferMaxPdfBytes: count, // ASKFOLIO_PDF_MAX_BYTES
  jobOfferMaxPdfPages: count, // ASKFOLIO_PDF_MAX_PAGES
  jobOfferMaxTextChars: count, // ASKFOLIO_JOB_OFFER_MAX_CHARS
  jobOfferMinTextChars: count, // ASKFOLIO_JOB_OFFER_MIN_CHARS
});
export type SessionLimits = z.infer<typeof SessionLimitsSchema>;

// §2.2 The visitor's share and the service's budget level (D31)

/** The service's daily budget in three states (docs/03 §2.2); never an amount. */
export const BudgetLevelSchema = z.enum(BUDGET_LEVELS);
export type BudgetLevel = z.infer<typeof BudgetLevelSchema>;

/** The visitor's recorded spend of the day over their spend ceiling, a whole percentage. */
export const VisitorShareSchema = z.number().int().min(0).max(100);
export type VisitorShare = z.infer<typeof VisitorShareSchema>;

/**
 * The two fields of docs/03 §2.2, as the session response, the `done` event and the error body of
 * a refusal by admission carry them. Optional, so that a client also reads a service older than
 * them (0.1.0); a service from 0.2.0 always sends them in those places.
 */
export const UsageFieldsSchema = z.object({
  visitorShare: VisitorShareSchema.optional(),
  budgetLevel: BudgetLevelSchema.optional(),
});
export type UsageFields = z.infer<typeof UsageFieldsSchema>;

export const CreateSessionResponseSchema = z.object({
  token: z.string().min(1).max(SESSION_TOKEN_MAX_CHARS),
  expiresAt: z.iso.datetime(),
  limits: SessionLimitsSchema,
  ...UsageFieldsSchema.shape,
});
export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>;

// §4.2 Session token: "af1." base64url(JSON payload) "." base64url(HMAC-SHA256)

/** `sid` of the token: 16 random bytes, base64url without padding; key of the session record. */
export const SessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/, {
  message: "must be 16 bytes in base64url",
});
export type SessionId = z.infer<typeof SessionIdSchema>;

export const SESSION_TOKEN_PREFIX = "af1.";
export const SESSION_TOKEN_VERSION = 1;

export const SessionTokenPayloadSchema = z
  .strictObject({
    v: z.literal(SESSION_TOKEN_VERSION),
    sid: SessionIdSchema,
    iat: z.number().int().nonnegative(),
    exp: z.number().int().nonnegative(),
  })
  .refine((payload) => payload.exp > payload.iat, { message: "exp must be after iat" });
export type SessionTokenPayload = z.infer<typeof SessionTokenPayloadSchema>;

// §6 POST /v1/chat

/**
 * `message` is checked against `ASKFOLIO_MAX_MESSAGE_CHARS` and for emptiness after
 * `normaliseVisitorText`, by the caller. A missing or non-string `scope` is an `invalid_type`
 * issue, hence `400 invalid_request` like any other schema failure; a string that fails the scope
 * grammar is a `custom` issue at path `scope`, hence `400 invalid_scope` when it is the only
 * issue (docs/03 §2).
 */
export const ChatRequestSchema = z.strictObject({
  conversationId: ConversationIdSchema.optional(),
  scope: z.string().pipe(ScopeSchema),
  message: z.string(),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

// §7 POST /v1/job-offer, pasted text form

/** `text` is checked against the job-offer limits after `normaliseOfferText`, by the caller. */
export const JobOfferTextRequestSchema = z.strictObject({
  text: z.string(),
});
export type JobOfferTextRequest = z.infer<typeof JobOfferTextRequestSchema>;

// §9 GET /v1/health

/** Health `budget`: state only, never amounts (the state store's `BudgetState` has the amounts). */
export const HealthBudgetSchema = z.enum(["ok", "exhausted"]);
export type HealthBudget = z.infer<typeof HealthBudgetSchema>;

export const StateStoreStateSchema = z.enum(["ok", "degraded"]);
export type StateStoreState = z.infer<typeof StateStoreStateSchema>;

export const HealthResponseSchema = z.object({
  version: z.string().min(1),
  snapshot: z
    .object({
      version: SnapshotVersionNameSchema,
      formatVersion: z.number().int().positive(),
    })
    .nullable(),
  budget: HealthBudgetSchema,
  /** Three states (docs/03 §2.2); `budget` keeps its two, which clients before 0.2.0 read. */
  budgetLevel: BudgetLevelSchema.optional(),
  state: StateStoreStateSchema,
  turnstileSiteKey: z.string().min(1),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
