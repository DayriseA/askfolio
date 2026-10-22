// Client checks and request body of a job offer (docs/09-job-offer-analysis.md §1, §3,
// docs/03-api-contract.md §7, docs/08-widget.md §7). The checks mirror the service's with the
// session limits (the shared defaults before a session exists, S42): a refused input shows an
// inline error and sends nothing. The PDF goes to the service only, as one `file` part; the widget
// never stores it, never reads more than its first bytes, and never puts it or the text in an
// event or a log (rule 9).
import { codePointLength, normaliseOfferText, type SessionLimits } from "@askfolio/shared";
import type { Label } from "./chat-view.js";

export const PDF_TYPE = "application/pdf";
/** The service looks for the signature in the first 1024 bytes (docs/09 §2). */
const SIGNATURE_WINDOW = 1024;
/** File name of the part: the visitor's own file name never leaves the browser. */
const PART_FILE_NAME = "offer.pdf";

/** `bytes` in MB, at most one decimal (`5242880` → `5`), for the copy table's `{size}`. */
export function megabytes(bytes: number): number {
  return Math.round(bytes / 104_857.6) / 10;
}

async function hasPdfSignature(file: Blob): Promise<boolean> {
  try {
    const head = new Uint8Array(await file.slice(0, SIGNATURE_WINDOW).arrayBuffer());
    return String.fromCharCode(...head).includes("%PDF-");
  } catch {
    return false;
  }
}

/**
 * Checks a chosen file: declared type (a `.pdf` name when the browser gives no type), size, and
 * the `%PDF-` signature. Resolves to the inline error, or `null` when the file can be sent.
 */
export async function checkPdf(file: File, limits: SessionLimits): Promise<Label | null> {
  const declared = file.type === PDF_TYPE || (file.type === "" && /\.pdf$/i.test(file.name));
  if (!declared) return { key: "jobOffer.errorType" };
  if (file.size > limits.jobOfferMaxPdfBytes) {
    return { key: "jobOffer.errorSize", params: { size: megabytes(limits.jobOfferMaxPdfBytes) } };
  }
  return (await hasPdfSignature(file)) ? null : { key: "jobOffer.errorType" };
}

/** Length of the pasted text as the service counts it: code points after normalisation. */
export function offerLength(text: string): number {
  return codePointLength(normaliseOfferText(text));
}

/** The inline error of a pasted text of `length` code points, or `null`. */
export function checkOfferText(length: number, limits: SessionLimits): Label | null {
  if (length > limits.jobOfferMaxTextChars) {
    return { key: "jobOffer.errorTooLong", params: { max: limits.jobOfferMaxTextChars } };
  }
  return length < limits.jobOfferMinTextChars ? { key: "jobOffer.errorTooShort" } : null;
}

/** What a submission sends: the PDF, or the normalised text. */
export type OfferInput = { kind: "pdf"; file: File } | { kind: "text"; text: string };

/** The body of `POST /v1/job-offer`: JSON `{ text }`, or a form with exactly one `file` part. */
export function offerBody(input: OfferInput): string | FormData {
  if (input.kind === "text") return JSON.stringify({ text: input.text });
  const form = new FormData();
  form.append("file", new File([input.file], PART_FILE_NAME, { type: PDF_TYPE }));
  return form;
}
