// Stages 10 and 11 of the file filter pipeline (docs/04-snapshot-and-manifest.md §4.2): binary
// content detection on the first bytes, then strict decoding and line-ending normalisation.
//
// Decision (docs/04 §4.2, S06): a UTF-16 byte order mark is detected before the stage-10 test,
// which UTF-16 text would always fail (it is full of NUL bytes); such a file skips stage 10.
//
// Accepted: UTF-8, its BOM stripped, and UTF-16 LE/BE with a BOM, transcoded to UTF-8. Anything
// else that fails strict decoding is dropped (`encoding`). Line endings become LF: `\r\n` and a
// lone `\r` (S66). The decoded text is analysed as it streams, so a file larger than memory is
// still classified; the transformed text is kept only up to a byte cap.
import { open } from "node:fs/promises";
import { READ_FLAGS } from "@askfolio/shared/node";
import {
  CONTROL_MAX_RATIO,
  CONTROL_SNIFF_BYTES,
  GENERATED_HEADER_LINES,
  GENERATED_MARKERS,
  NUL_SNIFF_BYTES,
} from "./filter-rules.js";

export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be";

/** The first `length` bytes of a file (fewer if it is shorter). */
export async function readHead(path: string, length: number): Promise<Buffer> {
  const handle = await open(path, READ_FLAGS);
  try {
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(buffer, filled, length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

/** The UTF-16 encoding announced by a byte order mark, or `null`. */
export function utf16Bom(head: Uint8Array): TextEncoding | null {
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  return null;
}

/** `true` when the head starts with a UTF-8 byte order mark. */
export function hasUtf8Bom(head: Uint8Array): boolean {
  return head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
}

/**
 * Stage 10: a NUL byte in the first 8,000 bytes, or more than 30% of the first 8 KiB in control
 * characters other than tab, LF, CR and FF (C0 controls and DEL).
 */
export function isBinaryContent(head: Uint8Array): boolean {
  const nulEnd = Math.min(head.length, NUL_SNIFF_BYTES);
  for (let i = 0; i < nulEnd; i += 1) if (head[i] === 0) return true;
  const sniffEnd = Math.min(head.length, CONTROL_SNIFF_BYTES);
  if (sniffEnd === 0) return false;
  let controls = 0;
  for (let i = 0; i < sniffEnd; i += 1) {
    const byte = head[i] ?? 0;
    const allowed = byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c;
    if ((byte < 0x20 && !allowed) || byte === 0x7f) controls += 1;
  }
  return controls / sniffEnd > CONTROL_MAX_RATIO;
}

/** What stages 12 to 15 need to know about a decoded, normalised text. */
export type TextAnalysis = {
  /** UTF-8 byte length after transformation. */
  readonly bytes: number;
  /** `\n`-terminated lines plus a final unterminated line (S30). */
  readonly lines: number;
  /** Longest line, in code points. */
  readonly maxLineChars: number;
  /** A generated marker appears in the first 5 lines. */
  readonly headerMarker: boolean;
  /** `true` when the transformation changed the bytes (BOM, UTF-16, CR). */
  readonly changed: boolean;
  /** The transformed text; `null` when it exceeded the collection cap. */
  readonly text: string | null;
};

const LONGEST_MARKER = Math.max(...GENERATED_MARKERS.map((marker) => marker.length));

/** Incremental analysis of normalised text chunks. */
class Analyzer {
  #bytes = 0;
  #newlines = 0;
  #lastWasNewline = false;
  #any = false;
  #line = 0;
  #maxLine = 0;
  #headerLines = 0;
  #headerCarry = "";
  #headerMarker = false;
  #chunks: string[] | null = [];
  readonly #cap: number | null;

  constructor(cap: number | null) {
    this.#cap = cap;
  }

  push(text: string): void {
    if (text === "") return;
    this.#any = true;
    this.#bytes += Buffer.byteLength(text, "utf8");
    if (this.#chunks !== null) {
      if (this.#cap !== null && this.#bytes > this.#cap) this.#chunks = null;
      else this.#chunks.push(text);
    }
    if (this.#headerLines < GENERATED_HEADER_LINES && !this.#headerMarker) this.#scanHeader(text);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (code === 0x0a) {
        this.#newlines += 1;
        if (this.#line > this.#maxLine) this.#maxLine = this.#line;
        this.#line = 0;
      } else if (code < 0xdc00 || code > 0xdfff) {
        this.#line += 1; // a low surrogate completes a code point already counted
      }
    }
    this.#lastWasNewline = text.charCodeAt(text.length - 1) === 0x0a;
  }

  #scanHeader(text: string): void {
    let end = 0;
    while (this.#headerLines < GENERATED_HEADER_LINES) {
      const newline = text.indexOf("\n", end);
      if (newline === -1) {
        end = text.length;
        break;
      }
      end = newline + 1;
      this.#headerLines += 1;
    }
    const window = this.#headerCarry + text.slice(0, end);
    if (GENERATED_MARKERS.some((marker) => window.includes(marker))) this.#headerMarker = true;
    this.#headerCarry = window.slice(-(LONGEST_MARKER - 1));
  }

  finish(changed: boolean): TextAnalysis {
    if (this.#line > this.#maxLine) this.#maxLine = this.#line;
    let text: string | null = null;
    if (this.#chunks !== null) {
      try {
        text = this.#chunks.join("");
      } catch {
        text = null; // longer than the engine's string limit
      }
    }
    return {
      bytes: this.#bytes,
      lines: this.#newlines + (this.#any && !this.#lastWasNewline ? 1 : 0),
      maxLineChars: this.#maxLine,
      headerMarker: this.#headerMarker,
      changed,
      text,
    };
  }
}

/** Analysis of a text already in memory (a rewritten notebook). */
export function analyzeText(text: string): TextAnalysis {
  const analyzer = new Analyzer(null);
  analyzer.push(text);
  return analyzer.finish(false);
}

/**
 * Stage 11: decodes the file strictly as `encoding` (a BOM is stripped), normalises line endings
 * and analyses the result. Returns `null` when decoding fails. The text is collected while its
 * UTF-8 size stays within `cap` (`null`: always collected).
 */
export async function analyzeFile(
  path: string,
  encoding: TextEncoding,
  cap: number | null,
): Promise<TextAnalysis | null> {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const analyzer = new Analyzer(cap);
  let changed = encoding !== "utf-8";
  let first = true;
  let pendingCR = false;
  const feed = (decoded: string, final: boolean) => {
    let text = pendingCR ? `\r${decoded}` : decoded;
    pendingCR = false;
    if (!final && text.endsWith("\r")) {
      pendingCR = true;
      text = text.slice(0, -1);
    }
    if (text.includes("\r")) {
      changed = true;
      text = text.replace(/\r\n?/g, "\n");
    }
    analyzer.push(text);
  };
  const handle = await open(path, READ_FLAGS);
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer;
      if (first) {
        if (encoding === "utf-8" && hasUtf8Bom(bytes)) changed = true;
        first = false;
      }
      feed(decoder.decode(bytes, { stream: true }), false);
    }
    feed(decoder.decode(), true);
  } catch (error) {
    if (error instanceof TypeError) return null; // invalid byte sequence for the encoding
    throw error;
  } finally {
    await handle.close();
  }
  return analyzer.finish(changed);
}
