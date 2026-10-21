// Server-Sent Events protocol (docs/03-api-contract.md §8): event names, payload schemas, the
// encoder used by the service and the incremental parser used by the widget and `askfolio eval`.
import { z } from "zod";
import { ConversationIdSchema, TurnIdSchema } from "./api.js";
import { ErrorDetailSchema } from "./errors.js";
import { JobOfferReportSchema } from "./job-offer.js";
import { SOURCES_MAX_FILES } from "./limits.js";
import { PROJECT_ID_PATTERN } from "./scope.js";
import { TierSchema } from "./tier.js";

export const SSE_EVENT_NAMES = [
  "progress",
  "delta",
  "message",
  "sources",
  "result",
  "error",
  "done",
] as const;

export const SseEventNameSchema = z.enum(SSE_EVENT_NAMES);
export type SseEventName = z.infer<typeof SseEventNameSchema>;

/** The agent's three tools (docs/02-architecture.md §7, rule 2). */
export const AGENT_TOOL_NAMES = ["list_files", "search_files", "read_file"] as const;
export const AgentToolNameSchema = z.enum(AGENT_TOOL_NAMES);
export type AgentToolName = z.infer<typeof AgentToolNameSchema>;

// §8.2 Payloads

export const ProgressEventSchema = z
  .object({
    stage: z.enum(["exploring", "writing", "verifying"]),
    tool: AgentToolNameSchema.optional(),
    path: z.string().optional(),
  })
  .refine((e) => e.stage === "exploring" || (e.tool === undefined && e.path === undefined), {
    message: "tool and path are sent with the exploring stage only",
  })
  .refine((e) => e.path === undefined || e.tool !== undefined, {
    message: "path is sent with a tool",
  });
export type ProgressEvent = z.infer<typeof ProgressEventSchema>;

export const DeltaEventSchema = z.object({ text: z.string() });
export type DeltaEvent = z.infer<typeof DeltaEventSchema>;

export const MessageEventSchema = z.object({
  text: z.string(),
  mode: z.enum(["streamed", "buffered"]),
  validation: z.enum(["not_required", "passed", "rewritten", "refused"]),
});
export type MessageEvent = z.infer<typeof MessageEventSchema>;

export const SourceFileSchema = z
  .object({
    path: z.string().min(1),
    kind: z.enum(["profile", "index", "card", "file"]),
    projectId: z.string().regex(PROJECT_ID_PATTERN).optional(),
    tier: TierSchema.optional(),
  })
  .refine(
    (f) =>
      f.kind === "profile" || f.kind === "index"
        ? f.projectId === undefined && f.tier === undefined
        : f.projectId !== undefined && f.tier !== undefined,
    { message: "projectId and tier are present for card and file, absent for profile and index" },
  );
export type SourceFile = z.infer<typeof SourceFileSchema>;

export const SourcesEventSchema = z.object({
  files: z.array(SourceFileSchema).max(SOURCES_MAX_FILES),
});
export type SourcesEvent = z.infer<typeof SourcesEventSchema>;

export const ResultEventSchema = z.object({ report: JobOfferReportSchema });
export type ResultEvent = z.infer<typeof ResultEventSchema>;

export const ErrorEventSchema = ErrorDetailSchema;
export type ErrorEvent = z.infer<typeof ErrorEventSchema>;

export const DoneEventSchema = z.object({
  turnId: TurnIdSchema,
  conversationId: ConversationIdSchema.optional(), // chat only, present iff the turn was saved
  status: z.enum(["ok", "refused", "error"]),
});
export type DoneEvent = z.infer<typeof DoneEventSchema>;

export const SSE_EVENT_SCHEMAS = Object.freeze({
  progress: ProgressEventSchema,
  delta: DeltaEventSchema,
  message: MessageEventSchema,
  sources: SourcesEventSchema,
  result: ResultEventSchema,
  error: ErrorEventSchema,
  done: DoneEventSchema,
} satisfies { [N in SseEventName]: z.ZodType });

export type SsePayloads = { [N in SseEventName]: z.infer<(typeof SSE_EVENT_SCHEMAS)[N]> };

/** A decoded, validated event. */
export type SseEvent = { [N in SseEventName]: { event: N; data: SsePayloads[N] } }[SseEventName];

// §8.1 Framing

/** First bytes of every stream. */
export const SSE_OPEN_COMMENT = ": open\n\n";
/** Written every `SSE_KEEPALIVE_INTERVAL_MS`. */
export const SSE_KEEPALIVE_COMMENT = ": keepalive\n\n";

/** Frames one event: `event: <name>\ndata: <one-line JSON>\n\n`. No `id:` and no `retry:`. */
export function encodeSseEvent<N extends SseEventName>(name: N, payload: SsePayloads[N]): string {
  // JSON.stringify escapes CR and LF inside strings, so the data always fits on one line.
  return `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/** An event as framed on the wire, before its data is decoded. */
export type RawSseEvent = { event: string; data: string };

type StreamingTextDecoder = { decode(input?: Uint8Array, options?: { stream?: boolean }): string };
type TextDecoderConstructor = new (label?: string) => StreamingTextDecoder;

/**
 * Incremental parser of the `text/event-stream` format (WHATWG HTML, "Parsing an event
 * stream"): accepts chunks split anywhere, including inside a UTF-8 sequence when given bytes,
 * LF, CRLF and CR line endings, and ignores comment lines (`: open`, `: keepalive`) and the
 * `id` and `retry` fields. An event without a `data` field is not dispatched.
 */
export class SseParser {
  #buffer = "";
  #pendingCr = false;
  #started = false;
  #eventName = "";
  #data: string[] = [];
  #decoder: StreamingTextDecoder | undefined;

  /** Feeds one chunk and returns the events it completed, in order. */
  push(chunk: string | Uint8Array): RawSseEvent[] {
    const text = typeof chunk === "string" ? chunk : this.#decode(chunk, true);
    return this.#consume(text);
  }

  /**
   * Ends the stream: flushes the decoder; an event without its blank line is discarded. The
   * parser is then ready for a new stream.
   */
  end(): RawSseEvent[] {
    const events = this.#decoder === undefined ? [] : this.#consume(this.#decode(undefined, false));
    this.#buffer = "";
    this.#pendingCr = false;
    this.#eventName = "";
    this.#data = [];
    // The parser can read a new stream after end(), with its own BOM and decoder state.
    this.#started = false;
    this.#decoder = undefined;
    return events;
  }

  #decode(bytes: Uint8Array | undefined, stream: boolean): string {
    if (this.#decoder === undefined) {
      const Decoder = (globalThis as unknown as { TextDecoder: TextDecoderConstructor })
        .TextDecoder;
      this.#decoder = new Decoder("utf-8");
    }
    return this.#decoder.decode(bytes, { stream });
  }

  #consume(input: string): RawSseEvent[] {
    let text = input;
    if (!this.#started && text.length > 0) {
      this.#started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    if (text.length === 0) return [];
    if (this.#pendingCr && text.startsWith("\n")) text = text.slice(1);
    this.#pendingCr = false;

    const events: RawSseEvent[] = [];
    let buffer = this.#buffer + text;
    for (;;) {
      const index = buffer.search(/[\r\n]/);
      if (index === -1) break;
      const line = buffer.slice(0, index);
      if (buffer[index] === "\r") {
        if (index + 1 === buffer.length) {
          // A CR at the end of the chunk may be the first half of a CRLF.
          this.#pendingCr = true;
          buffer = "";
        } else {
          buffer = buffer.slice(index + (buffer[index + 1] === "\n" ? 2 : 1));
        }
      } else {
        buffer = buffer.slice(index + 1);
      }
      const event = this.#line(line);
      if (event !== undefined) events.push(event);
    }
    this.#buffer = buffer;
    return events;
  }

  #line(line: string): RawSseEvent | undefined {
    if (line === "") {
      const data = this.#data;
      const name = this.#eventName;
      this.#data = [];
      this.#eventName = "";
      if (data.length === 0) return undefined;
      return { event: name === "" ? "message" : name, data: data.join("\n") };
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.#eventName = value;
    else if (field === "data") this.#data.push(value);
    return undefined;
  }
}

export type DecodedSseEvent =
  | { ok: true; event: SseEvent }
  | { ok: false; reason: "unknown_event" | "invalid_json" | "invalid_payload" };

/** Validates a raw event against the contract: known name, JSON data, payload schema. */
export function decodeSseEvent(raw: RawSseEvent): DecodedSseEvent {
  const name = SseEventNameSchema.safeParse(raw.event);
  if (!name.success) return { ok: false, reason: "unknown_event" };
  let json: unknown;
  try {
    json = JSON.parse(raw.data);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const payload = SSE_EVENT_SCHEMAS[name.data].safeParse(json);
  if (!payload.success) return { ok: false, reason: "invalid_payload" };
  return { ok: true, event: { event: name.data, data: payload.data } as SseEvent };
}
