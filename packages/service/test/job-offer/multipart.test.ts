// The PDF upload form (docs/03 §7, docs/09 §2 step 1): exactly one `file` part, `application/pdf`,
// `%PDF-` in the first 1024 bytes, at most `ASKFOLIO_PDF_MAX_BYTES`.
import { describe, expect, it } from "vitest";
import { hasPdfSignature, parsePdfUpload } from "../../src/job-offer/multipart.js";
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
