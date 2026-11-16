// The job-offer checks as a client module (task 44): they return a code and the limit it broke
// instead of copy; the widget maps the code to the inline error it showed before. The request
// stays one `file` part named `offer.pdf`, whatever the visitor's file is called.
import { describe, expect, test } from "vitest";
import { megabytes, offerLabel } from "../src/job-offer-view.js";
import { DEFAULT_LIMITS } from "../src/session.js";
import { checkOfferText, checkPdf, offerBody } from "../src/upload.js";

const LIMITS = { ...DEFAULT_LIMITS, jobOfferMaxPdfBytes: 64, jobOfferMinTextChars: 10 };
const PDF_BYTES = "%PDF-1.7\n% test\n";

describe("checkPdf", () => {
  test("a PDF by type or by name, within the size, with the signature, passes", async () => {
    expect(
      await checkPdf(new File([PDF_BYTES], "cv.pdf", { type: "application/pdf" }), LIMITS),
    ).toBeNull();
    expect(await checkPdf(new File([PDF_BYTES], "OFFER.PDF"), LIMITS)).toBeNull();
    expect(await checkPdf(new Blob([PDF_BYTES], { type: "application/pdf" }), LIMITS)).toBeNull();
  });

  test("not declared as a PDF, or without the signature: offer_pdf_type, no limit", async () => {
    const type = { code: "offer_pdf_type", limit: null };
    expect(
      await checkPdf(new File([PDF_BYTES], "offer.txt", { type: "text/plain" }), LIMITS),
    ).toEqual(type);
    expect(await checkPdf(new File([PDF_BYTES], "offer"), LIMITS)).toEqual(type);
    // A Blob has no name: with no type, nothing declares it a PDF.
    expect(await checkPdf(new Blob([PDF_BYTES]), LIMITS)).toEqual(type);
    expect(await checkPdf(new File(["plain text"], "offer.pdf"), LIMITS)).toEqual(type);
  });

  test("over the size limit: offer_pdf_too_large with the limit in bytes", async () => {
    const big = new File([PDF_BYTES, "x".repeat(64)], "offer.pdf", { type: "application/pdf" });
    expect(await checkPdf(big, LIMITS)).toEqual({ code: "offer_pdf_too_large", limit: 64 });
  });
});

describe("checkOfferText", () => {
  test("too short, too long, or within the limits", () => {
    expect(checkOfferText(0, LIMITS)).toEqual({ code: "offer_text_too_short", limit: 10 });
    expect(checkOfferText(9, LIMITS)).toEqual({ code: "offer_text_too_short", limit: 10 });
    expect(checkOfferText(10, LIMITS)).toBeNull();
    const max = LIMITS.jobOfferMaxTextChars;
    expect(checkOfferText(max, LIMITS)).toBeNull();
    expect(checkOfferText(max + 1, LIMITS)).toEqual({ code: "offer_text_too_long", limit: max });
  });
});

describe("offerBody", () => {
  test("a PDF is one form part, `file`, named offer.pdf, with the same bytes", async () => {
    const file = new File([PDF_BYTES], "Jane Doe - offer.pdf", { type: "application/pdf" });
    const body = offerBody({ kind: "pdf", file });
    expect(body).toBeInstanceOf(FormData);
    const entries = [...(body as FormData).entries()];
    expect(entries.map(([name]) => name)).toEqual(["file"]);
    const part = entries[0]?.[1] as File;
    expect(part.name).toBe("offer.pdf");
    expect(part.type).toBe("application/pdf");
    expect(await part.text()).toBe(PDF_BYTES);
  });

  test("a Blob is sent the same way", () => {
    const body = offerBody({ kind: "pdf", file: new Blob([PDF_BYTES]) }) as FormData;
    const part = body.get("file") as File;
    expect(part.name).toBe("offer.pdf");
    expect(part.type).toBe("application/pdf");
  });

  test("a text is JSON { text }", () => {
    expect(offerBody({ kind: "text", text: "An offer" })).toBe('{"text":"An offer"}');
  });
});

describe("offerLabel (the widget)", () => {
  test("each code gives the inline error the widget shows", () => {
    expect(offerLabel({ code: "offer_pdf_type", limit: null })).toEqual({
      key: "jobOffer.errorType",
    });
    expect(offerLabel({ code: "offer_pdf_too_large", limit: 5_242_880 })).toEqual({
      key: "jobOffer.errorSize",
      params: { size: 5 },
    });
    expect(offerLabel({ code: "offer_text_too_short", limit: 200 })).toEqual({
      key: "jobOffer.errorTooShort",
    });
    expect(offerLabel({ code: "offer_text_too_long", limit: 30_000 })).toEqual({
      key: "jobOffer.errorTooLong",
      params: { max: 30_000 },
    });
    expect(megabytes(1_572_864)).toBe(1.5);
  });
});
