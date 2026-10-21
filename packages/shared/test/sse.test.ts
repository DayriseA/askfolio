import { describe, expect, test } from "vitest";
import {
  decodeSseEvent,
  encodeSseEvent,
  ProgressEventSchema,
  type RawSseEvent,
  SourcesEventSchema,
  SSE_EVENT_NAMES,
  SSE_KEEPALIVE_COMMENT,
  SSE_OPEN_COMMENT,
  SseParser,
} from "../src/index.js";
import { fencedBlocks, readDoc, section } from "./docs.js";

/** The SSE part of each transcript of docs/03 §8.4, from `: open` on, with keepalives added. */
const streams = fencedBlocks(section(readDoc("03-api-contract.md"), "### 8.4"), "text")
  .filter((block) => block.includes(": open"))
  .map((block) => {
    const body = block.slice(block.indexOf(": open")).trimEnd();
    return `${body.replaceAll("\n\nevent:", `\n\n${SSE_KEEPALIVE_COMMENT}event:`)}\n\n`;
  });

function expectedEvents(stream: string): RawSseEvent[] {
  return [...stream.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map((m) => ({
    event: m[1] ?? "",
    data: m[2] ?? "",
  }));
}

function parseAll(chunks: (string | Uint8Array)[]): RawSseEvent[] {
  const parser = new SseParser();
  const events = chunks.flatMap((chunk) => parser.push(chunk));
  return [...events, ...parser.end()];
}

describe("SseParser", () => {
  test("the transcripts of docs/03 §8.4 contain the expected events", () => {
    expect(streams.length).toBe(4);
    for (const stream of streams) {
      const expected = expectedEvents(stream);
      expect(expected.length).toBeGreaterThan(5);
      expect(parseAll([stream])).toEqual(expected);
      for (const raw of expected) expect(decodeSseEvent(raw).ok, raw.data).toBe(true);
    }
  });

  test("reassembles events split at every byte offset, LF and CRLF", () => {
    const encoder = new TextEncoder();
    for (const lf of streams) {
      const expected = expectedEvents(lf);
      for (const stream of [lf, lf.replaceAll("\n", "\r\n"), lf.replaceAll("\n", "\r")]) {
        const bytes = encoder.encode(stream);
        for (let offset = 0; offset <= bytes.length; offset += 1) {
          const chunks = [bytes.slice(0, offset), bytes.slice(offset)];
          expect(parseAll(chunks), `offset ${offset}`).toEqual(expected);
        }
        const units = [...stream];
        for (let offset = 0; offset <= units.length; offset += 7) {
          const chunks = [units.slice(0, offset).join(""), units.slice(offset).join("")];
          expect(parseAll(chunks)).toEqual(expected);
        }
      }
    }
  });

  test("a parser is reusable after end(), BOM stripping included", () => {
    const parser = new SseParser();
    const bom = Uint8Array.of(0xef, 0xbb, 0xbf);
    const frame = new TextEncoder().encode('event: delta\ndata: {"text":"a"}\n\n');
    const stream = new Uint8Array([...bom, ...frame]);
    const expected = [{ event: "delta", data: '{"text":"a"}' }];
    for (let run = 0; run < 2; run += 1) {
      // A trailing partial event and a split BOM must not leak into the next stream.
      expect(parser.push(stream.slice(0, 2))).toEqual([]);
      expect(parser.push(stream.slice(2))).toEqual(expected);
      expect(parser.push("event: delta\ndata: {")).toEqual([]);
      expect(parser.end()).toEqual([]);
    }
    expect(parser.push(stream)).toEqual(expected);
  });

  test("byte by byte", () => {
    const stream = streams[0] ?? "";
    const bytes = new TextEncoder().encode(stream);
    const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
    expect(parseAll(chunks)).toEqual(expectedEvents(stream));
  });

  test("comments, id, retry, multi-line data, BOM, unterminated event", () => {
    const stream =
      '\uFEFF: open\n\nid: 1\nretry: 10\nevent: delta\ndata:{"text":\ndata: "a"}\n\n' +
      ": keepalive\n\nevent: done\n\ndata\n\nevent: delta\ndata: {}";
    expect(parseAll([stream])).toEqual([
      { event: "delta", data: '{"text":\n"a"}' },
      { event: "message", data: "" },
    ]);
  });
});

describe("encodeSseEvent", () => {
  test("frames one event on one data line, round-trips through the parser", () => {
    const frame = encodeSseEvent("delta", { text: "line 1\nline 2\r\n" });
    expect(frame).toBe('event: delta\ndata: {"text":"line 1\\nline 2\\r\\n"}\n\n');
    const [raw] = parseAll([SSE_OPEN_COMMENT, frame]);
    expect(raw === undefined ? undefined : decodeSseEvent(raw)).toEqual({
      ok: true,
      event: { event: "delta", data: { text: "line 1\nline 2\r\n" } },
    });
  });

  test("comments", () => {
    expect(SSE_OPEN_COMMENT).toBe(": open\n\n");
    expect(SSE_KEEPALIVE_COMMENT).toBe(": keepalive\n\n");
  });
});

describe("payloads", () => {
  test("event names are the seven of docs/02 §12", () => {
    expect(SSE_EVENT_NAMES).toEqual([
      "progress",
      "delta",
      "message",
      "sources",
      "result",
      "error",
      "done",
    ]);
  });

  test("decodeSseEvent rejects unknown names, bad JSON and bad payloads", () => {
    expect(decodeSseEvent({ event: "ping", data: "{}" })).toEqual({
      ok: false,
      reason: "unknown_event",
    });
    expect(decodeSseEvent({ event: "delta", data: "{" })).toEqual({
      ok: false,
      reason: "invalid_json",
    });
    expect(decodeSseEvent({ event: "done", data: '{"status":"ok"}' })).toEqual({
      ok: false,
      reason: "invalid_payload",
    });
  });

  test("progress: tool and path only while exploring", () => {
    expect(ProgressEventSchema.safeParse({ stage: "exploring" }).success).toBe(true);
    expect(ProgressEventSchema.safeParse({ stage: "writing", tool: "read_file" }).success).toBe(
      false,
    );
    expect(ProgressEventSchema.safeParse({ stage: "exploring", path: "x" }).success).toBe(false);
    expect(ProgressEventSchema.safeParse({ stage: "exploring", tool: "exec" }).success).toBe(false);
  });

  test("sources: at most 50 entries, project fields only on card and file", () => {
    const file = { path: "index.md", kind: "index" };
    const fifty = Array.from({ length: 50 }, () => file);
    expect(SourcesEventSchema.safeParse({ files: fifty }).success).toBe(true);
    expect(SourcesEventSchema.safeParse({ files: [...fifty, file] }).success).toBe(false);
    const card = { path: "projects/a/CARD.md", kind: "card", projectId: "a", tier: "public" };
    expect(SourcesEventSchema.safeParse({ files: [card] }).success).toBe(true);
    const { tier: _tier, ...noTier } = card;
    expect(SourcesEventSchema.safeParse({ files: [noTier] }).success).toBe(false);
    const profile = { path: "profile/PROFILE.md", kind: "profile", projectId: "a" };
    expect(SourcesEventSchema.safeParse({ files: [profile] }).success).toBe(false);
  });
});
