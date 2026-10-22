// The PDF text extractor (docs/09-job-offer-analysis.md §2, docs/06-security-and-abuse.md §4.6,
// T12): the entry point of the child process `pdf-worker.ts` forks for one document, never
// reused. It receives one `ExtractRequest` over IPC (the bytes, `maxPages`, `maxChars` and the
// file URLs of the pdf.js build), opens the document with pdf.js, refuses it when it is encrypted
// or has more than `maxPages` pages, then reads `getTextContent()` page by page, joining the item
// strings and inserting a newline where an item ends a line, and stops as soon as the text passes
// `maxChars` (marked truncated). It replies once and exits.
//
// Isolation is the parent's job: an empty environment (no secret), a heap ceiling, the Node
// permission model (reads limited to this file's directory and the pdf.js build, no write, no
// child process, no worker, no network, no addon), code generation from strings disallowed, a
// memory watchdog and a `SIGKILL` timer. This file stays self-contained: Node runs it as is,
// TypeScript included (type stripping), so it imports nothing but types at module level, and
// pdf.js only from the URLs the parent resolved. It has no network code, never writes a file and
// never prints the text: its standard streams are not even connected.
//
// pdf.js runs with the text API only (`getDocument`, `numPages`, `getPage`, `getTextContent`):
// no rendering, no canvas, no font loading, no XFA, no WebAssembly decoders; `stopAtErrors` makes
// a malformed stream an error rather than a best effort. pdf.js 6.x has no `isEvalSupported`
// option: the code path it guarded is gone (CVE-2024-4367).
import type { ExtractReply, ExtractRequest } from "./pdf-worker.js";

type TextItem = { readonly str?: unknown; readonly hasEOL?: unknown };
type PdfPage = {
  getTextContent(): Promise<{ readonly items: readonly TextItem[] }>;
  cleanup(): unknown;
};
type PdfDocument = {
  readonly numPages: number;
  getMetadata(): Promise<{ readonly info?: { readonly EncryptFilterName?: unknown } }>;
  getPage(pageNumber: number): Promise<PdfPage>;
};
type PdfJs = {
  getDocument(source: Record<string, unknown>): {
    readonly promise: Promise<PdfDocument>;
    destroy(): Promise<void>;
  };
};

function isPasswordError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as Error).name === "PasswordException"
  );
}

/** `text` cut to at most `max` code points. */
function cut(text: string, max: number): string {
  let count = 0;
  let index = 0;
  for (const character of text) {
    if (count === max) return text.slice(0, index);
    count += 1;
    index += character.length;
  }
  return text;
}

async function extract(request: ExtractRequest): Promise<ExtractReply> {
  // The worker module of pdf.js, loaded in this process (no worker thread): pdf.js uses it
  // instead of importing its default `workerSrc`.
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import(request.workerUrl);
  const pdfjs = (await import(request.pdfjsUrl)) as PdfJs;
  // pdf.js refuses a Node `Buffer`, which IPC may deliver: a plain view over the same memory.
  const data = new Uint8Array(
    request.bytes.buffer,
    request.bytes.byteOffset,
    request.bytes.byteLength,
  );
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: true,
    verbosity: 0,
    useWasm: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
  });
  let pdf: PdfDocument;
  try {
    pdf = await task.promise;
  } catch (error) {
    return { ok: false, reason: isPasswordError(error) ? "encrypted" : "parse_error" };
  }
  try {
    // A document encrypted with an empty user password opens without one: still refused.
    const metadata = await pdf.getMetadata();
    const filter = metadata.info?.EncryptFilterName;
    if (filter !== undefined && filter !== null) return { ok: false, reason: "encrypted" };
    const pages = pdf.numPages;
    if (!Number.isInteger(pages) || pages < 1) return { ok: false, reason: "parse_error" };
    if (pages > request.maxPages) return { ok: false, reason: "too_many_pages" };
    let text = "";
    let truncated = false;
    for (let number = 1; number <= pages && !truncated; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (typeof item.str === "string") text += item.str;
        if (item.hasEOL === true) text += "\n";
        if (text.length > request.maxChars) break;
      }
      text += "\n";
      page.cleanup();
      if (text.length > request.maxChars) {
        const kept = cut(text, request.maxChars);
        truncated = kept.length < text.length;
        text = kept;
      }
    }
    return { ok: true, text, pages, truncated };
  } catch {
    return { ok: false, reason: "parse_error" };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

function isRequest(message: unknown): message is ExtractRequest {
  if (typeof message !== "object" || message === null) return false;
  const request = message as Partial<ExtractRequest>;
  return (
    request.bytes instanceof Uint8Array &&
    typeof request.maxPages === "number" &&
    typeof request.maxChars === "number" &&
    typeof request.pdfjsUrl === "string" &&
    typeof request.workerUrl === "string"
  );
}

function reply(message: ExtractReply): void {
  if (process.send === undefined) process.exit(1);
  process.send(message, () => process.exit(0));
}

// The parent went away: nothing to answer.
process.once("disconnect", () => process.exit(0));
process.once("message", (message: unknown) => {
  if (!isRequest(message)) {
    reply({ ok: false, reason: "parse_error" });
    return;
  }
  extract(message).then(reply, () => reply({ ok: false, reason: "parse_error" }));
});
