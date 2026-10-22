// The PDF upload form (docs/03 §7, docs/09 §2 step 1) and the FIFO extraction queue (docs/09 §2):
// exactly one `file` part, `application/pdf`, `%PDF-` in the first 1024 bytes, at most
// `ASKFOLIO_PDF_MAX_BYTES`; at most `ASKFOLIO_PDF_CONCURRENCY` extractions at once, a wait bounded
// by `ASKFOLIO_PDF_TIMEOUT_MS`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasPdfSignature, parsePdfUpload } from "../../src/job-offer/multipart.js";
import { PdfQueue } from "../../src/job-offer/pdf-queue.js";
import { MULTIPART_TYPE, multipartBody, type Part } from "./helpers.js";

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const MAX = 1024;

function pdfPart(overrides: Partial<Part> = {}): Part {
  return { name: "file", filename: "offer.pdf", type: "application/pdf", data: PDF, ...overrides };
}

async function parse(parts: readonly Part[], max = MAX) {
  return parsePdfUpload(multipartBody(parts), MULTIPART_TYPE, max);
}

describe("multipart upload", () => {
  it("keeps the bytes of one PDF part, in memory", async () => {
    const result = await parse([pdfPart()]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(Buffer.from(result.bytes).equals(Buffer.from(PDF))).toBe(true);
  });

  it("accepts the declared type with parameters, case-insensitive", async () => {
    expect((await parse([pdfPart({ type: "Application/PDF; name=x" })])).ok).toBe(true);
  });

  it("refuses a file that is not a PDF: 415, by declared type or by signature", async () => {
    const notPdf = await parse([pdfPart({ data: "just some text, named offer.pdf" })]);
    expect(notPdf).toEqual({
      ok: false,
      rejection: expect.objectContaining({ code: "unsupported_media_type" }),
    });
    const wrongType = await parse([pdfPart({ type: "text/plain" })]);
    expect(wrongType).toEqual({
      ok: false,
      rejection: expect.objectContaining({ code: "unsupported_media_type" }),
    });
    const empty = await parse([pdfPart({ data: "" })]);
    expect(empty).toEqual({
      ok: false,
      rejection: expect.objectContaining({ code: "unsupported_media_type" }),
    });
  });

  it("finds the signature within the first 1024 bytes only", () => {
    const late = new Uint8Array(2048);
    late.set(new TextEncoder().encode("%PDF-"), 1019);
    expect(hasPdfSignature(late)).toBe(true);
    const tooLate = new Uint8Array(2048);
    tooLate.set(new TextEncoder().encode("%PDF-"), 1020);
    expect(hasPdfSignature(tooLate)).toBe(false);
  });

  it("refuses a file over the limit: 413 with Connection: close", async () => {
    const big = new Uint8Array(MAX + 1);
    big.set(PDF);
    const result = await parse([pdfPart({ data: big })]);
    expect(result).toEqual({
      ok: false,
      rejection: expect.objectContaining({
        code: "payload_too_large",
        headers: { Connection: "close" },
      }),
    });
    const exact = new Uint8Array(MAX);
    exact.set(PDF);
    expect((await parse([pdfPart({ data: exact })])).ok).toBe(true);
  });

  it("refuses any other part, a second file, another name, no part or a malformed body: 400", async () => {
    const invalid = { ok: false, rejection: expect.objectContaining({ code: "invalid_request" }) };
    expect(await parse([pdfPart(), pdfPart()])).toEqual(invalid);
    expect(await parse([{ name: "note", data: "hello" }, pdfPart()])).toEqual(invalid);
    expect(await parse([pdfPart(), { name: "note", data: "hello" }])).toEqual(invalid);
    expect(await parse([pdfPart({ name: "document" })])).toEqual(invalid);
    // A part named file without a file name is a field.
    expect(await parse([{ name: "file", type: "application/pdf", data: PDF }])).toEqual(invalid);
    expect(await parse([])).toEqual(invalid);
    const truncated = multipartBody([pdfPart()]).subarray(0, 60);
    expect(await parsePdfUpload(truncated, MULTIPART_TYPE, MAX)).toEqual(invalid);
    expect(await parsePdfUpload(multipartBody([pdfPart()]), "multipart/form-data", MAX)).toEqual(
      invalid,
    );
  });

  it("never echoes the body or the file name in its messages", async () => {
    const result = await parse([pdfPart({ name: "SECRETNAME", filename: "SECRETFILE.pdf" })]);
    expect(JSON.stringify(result)).not.toMatch(/SECRET/);
  });
});

describe("extraction queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs at most `concurrency` tasks, the others in arrival order", async () => {
    const queue = new PdfQueue({ concurrency: 1, maxWaitMs: 10_000 });
    const order: string[] = [];
    let release: () => void = () => undefined;
    const first = queue.run(
      () =>
        new Promise<string>((resolve) => {
          order.push("first started");
          release = () => resolve("first");
        }),
    );
    const second = queue.run(async () => {
      order.push("second started");
      return "second";
    });
    const third = queue.run(async () => {
      order.push("third started");
      return "third";
    });
    await Promise.resolve();
    expect(queue.running).toBe(1);
    expect(queue.waiting).toBe(2);
    release();
    expect(await first).toEqual({ ok: true, value: "first" });
    expect(await second).toEqual({ ok: true, value: "second" });
    expect(await third).toEqual({ ok: true, value: "third" });
    expect(order).toEqual(["first started", "second started", "third started"]);
    expect(queue.running).toBe(0);
  });

  it("gives up a wait longer than the bound (the route answers 503), and frees nothing it held", async () => {
    vi.useFakeTimers();
    const queue = new PdfQueue({ concurrency: 1, maxWaitMs: 10_000 });
    let release: () => void = () => undefined;
    const running = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    let ran = false;
    const waiting = queue.run(async () => {
      ran = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(queue.waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await waiting).toEqual({ ok: false, reason: "queue_timeout" });
    expect(queue.waiting).toBe(0);
    release();
    await running;
    expect(ran).toBe(false);
    expect(queue.running).toBe(0);
  });

  it("releases its slot when a task throws, and leaves the queue on abort", async () => {
    const queue = new PdfQueue({ concurrency: 1, maxWaitMs: 10_000 });
    await expect(queue.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(queue.running).toBe(0);
    let release: () => void = () => undefined;
    const running = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    const controller = new AbortController();
    const waiting = queue.run(async () => "never", controller.signal);
    controller.abort();
    expect(await waiting).toEqual({ ok: false, reason: "aborted" });
    release();
    await running;
  });
});
