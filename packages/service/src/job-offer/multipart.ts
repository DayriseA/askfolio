// The PDF upload form of `POST /v1/job-offer` (docs/03-api-contract.md §7, docs/09 §2 step 1,
// docs/06 §4.6; parsed with `busboy`). The body was read by the pipeline's body-size check, in memory and
// aborted at `ASKFOLIO_PDF_MAX_BYTES + 65536` bytes (`413`, `Connection: close`), so this parser
// works on a buffer: no temporary file, no stream to disk, ever (AGENTS.md rule 9).
//
// Exactly one part, named `file`, a file part declared `application/pdf`, at most
// `ASKFOLIO_PDF_MAX_BYTES` bytes, whose first `PDF_SIGNATURE_WINDOW_BYTES` hold `%PDF-`:
//
//   any other part (a field, a second file, a part of another name), no part, a malformed body
//                                            → 400 invalid_request
//   the file over ASKFOLIO_PDF_MAX_BYTES     → 413 payload_too_large
//   another declared type, no `%PDF-`        → 415 unsupported_media_type
//
// The first problem met, in body order, decides. Messages are generic: nothing of the body, the
// file name or the parser's own message is echoed or logged.
import { PDF_SIGNATURE_WINDOW_BYTES } from "@askfolio/shared";
import busboy from "busboy";
import type { Rejection } from "../http-errors.js";
import { parseMediaType } from "../pipeline.js";

export type PdfUpload =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly rejection: Rejection };

/** The only part name accepted. */
export const PDF_PART_NAME = "file";

const PDF_MEDIA_TYPE = "application/pdf";
const SIGNATURE = Buffer.from("%PDF-", "latin1");

const INVALID: Rejection = Object.freeze({
  code: "invalid_request",
  message: "The upload must hold exactly one part, named file.",
});
const TOO_LARGE: Rejection = Object.freeze({
  code: "payload_too_large",
  message: "The PDF is too large.",
  headers: { Connection: "close" },
});
const NOT_A_PDF: Rejection = Object.freeze({
  code: "unsupported_media_type",
  message: "The uploaded file is not a PDF.",
});

/** `true` when `%PDF-` starts within the first `PDF_SIGNATURE_WINDOW_BYTES` bytes. */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  const window = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, PDF_SIGNATURE_WINDOW_BYTES),
  );
  return window.indexOf(SIGNATURE) !== -1;
}

function isPdfType(mimeType: string): boolean {
  const parsed = parseMediaType(mimeType);
  return parsed !== null && parsed.type === PDF_MEDIA_TYPE;
}

/** Parses the in-memory multipart `body` of `contentType`; never throws. */
export function parsePdfUpload(
  body: Uint8Array,
  contentType: string,
  maxBytes: number,
): Promise<PdfUpload> {
  return new Promise<PdfUpload>((resolve) => {
    let problem: Rejection | null = null;
    const chunks: Buffer[] = [];
    let size = 0;
    let files = 0;
    let settled = false;
    const refuse = (rejection: Rejection): void => {
      problem ??= rejection;
    };
    const done = (): void => {
      if (settled) return;
      settled = true;
      if (problem !== null) {
        resolve({ ok: false, rejection: problem });
        return;
      }
      if (files !== 1) {
        resolve({ ok: false, rejection: INVALID });
        return;
      }
      const bytes = new Uint8Array(Buffer.concat(chunks, size));
      chunks.length = 0;
      resolve(hasPdfSignature(bytes) ? { ok: true, bytes } : { ok: false, rejection: NOT_A_PDF });
    };

    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: { "content-type": contentType },
        // `parts: 2`: busboy reports `partsLimit` at the closing boundary of a body of `parts` parts;
        // a second part is refused by `filesLimit` or `fieldsLimit`.
        // `fileSize` one past the limit: busboy reports a file that reaches its `fileSize` exactly.
        limits: { files: 1, fields: 0, parts: 2, fileSize: maxBytes + 1, headerPairs: 16 },
      });
    } catch {
      // No boundary, or not a multipart type busboy knows.
      resolve({ ok: false, rejection: INVALID });
      return;
    }
    parser.on("file", (name, stream, info) => {
      files += 1;
      if (name !== PDF_PART_NAME) refuse(INVALID);
      else if (!isPdfType(info.mimeType)) refuse(NOT_A_PDF);
      stream.on("data", (chunk: Buffer) => {
        if (problem !== null) return;
        chunks.push(chunk);
        size += chunk.length;
        if (size > maxBytes) refuse(TOO_LARGE);
      });
      stream.on("limit", () => refuse(TOO_LARGE));
      stream.on("error", () => refuse(INVALID));
    });
    parser.on("field", () => refuse(INVALID));
    parser.on("fieldsLimit", () => refuse(INVALID));
    parser.on("filesLimit", () => refuse(INVALID));
    parser.on("partsLimit", () => refuse(INVALID));
    parser.on("error", () => {
      refuse(INVALID);
      done();
    });
    parser.on("close", done);
    parser.end(Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  });
}
