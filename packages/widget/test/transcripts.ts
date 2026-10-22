// The SSE transcripts of docs/03-api-contract.md §8.4, read from the document itself, so the
// widget is tested against the contract as written. Parsing uses `indexOf` and line splits only.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Transcript = {
  title: string;
  request: { path: string; body: Record<string, unknown> };
  status: number;
  headers: Record<string, string>;
  /** The response body: SSE text from `: open`, or the JSON error body. */
  body: string;
};

/** A document of docs/ (paths, not `URL`s: the DOM environment replaces the global `URL`). */
export function readDoc(name: string): string {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../docs", name), "utf8");
}

const DOC = readDoc("03-api-contract.md");

function section(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from === -1 || to === -1) throw new Error(`section ${start} not found`);
  return text.slice(from, to);
}

function parse(title: string, block: string): Transcript {
  const lines = block.split("\n");
  const requestLine = lines[0] ?? "";
  const path = requestLine.split(" ")[1] ?? "";
  const body = requestLine.includes("(multipart")
    ? {}
    : (JSON.parse(lines[1] ?? "{}") as Record<string, unknown>);
  const open = block.indexOf(": open\n");
  const statusLine = lines.find((line) => line.startsWith("HTTP/1.1 "));
  const status = statusLine === undefined ? 200 : Number(statusLine.split(" ")[1]);
  const headers: Record<string, string> = {};
  if (statusLine !== undefined) {
    for (const line of lines.slice(lines.indexOf(statusLine) + 1)) {
      const colon = line.indexOf(": ");
      if (line === "" || colon === -1) break;
      headers[line.slice(0, colon)] = line.slice(colon + 2);
    }
  }
  const responseBody =
    open !== -1 ? block.slice(open) : (lines.filter((line) => line.startsWith("{")).at(-1) ?? "");
  return { title, request: { path, body }, status, headers, body: responseBody };
}

/** Every transcript of §8.4, keyed by its bold title without the trailing period. */
export function transcripts(): Map<string, Transcript> {
  const text = section(DOC, "### 8.4 Example transcripts", "## 9.");
  const result = new Map<string, Transcript>();
  let cursor = 0;
  for (;;) {
    const titleStart = text.indexOf("**", cursor);
    if (titleStart === -1) break;
    const titleEnd = text.indexOf("**", titleStart + 2);
    const fence = text.indexOf("```text\n", titleEnd);
    const fenceEnd = text.indexOf("```", fence + 8);
    if (titleEnd === -1 || fence === -1 || fenceEnd === -1) break;
    const title = text.slice(titleStart + 2, titleEnd).replace(/\.$/, "");
    result.set(title, parse(title, text.slice(fence + 8, fenceEnd)));
    cursor = fenceEnd + 3;
  }
  return result;
}

/** The decoded events of an SSE body, in order. */
export function events(body: string): { event: string; data: Record<string, unknown> }[] {
  return body
    .split("\n\n")
    .map((frame) => frame.split("\n"))
    .filter((lines) => lines[0]?.startsWith("event: "))
    .map((lines) => ({
      event: (lines[0] ?? "").slice("event: ".length),
      data: JSON.parse((lines[1] ?? "").slice("data: ".length)) as Record<string, unknown>,
    }));
}
