// `read_file` (docs/05-agent-runtime.md §3.4): a window of lines of a file of the view, each line
// as `<n>| <text>` with `n` right-aligned to the width of `totalLines`. `offset` is the first line
// (1-based, default 1); `limit` defaults to `READ_FILE_DEFAULT_LIMIT` (2000) and is capped at
// `ASKFOLIO_TOOL_READ_MAX_LINES`. Lines are cut at `READ_FILE_LINE_MAX_CHARS` (2000) characters
// (suffix `…`, counted in `truncatedLines`), and the window stops before `content` passes
// `READ_FILE_MAX_CONTENT_BYTES` (256 KiB, D29). Directories are `not_a_file`. Files are UTF-8 text by
// construction; invalid sequences become U+FFFD. The file is opened read only without following a
// symbolic link (`READ_FLAGS`), and at most `limits.maxFileBytes` of the manifest are read.
import { open } from "node:fs/promises";
import {
  READ_FILE_DEFAULT_LIMIT,
  READ_FILE_LINE_MAX_CHARS,
  READ_FILE_MAX_CONTENT_BYTES,
  type ReadFileInput,
  type ReadFileOutput,
  TOOL_ERROR_MESSAGES,
} from "@askfolio/shared";
import { READ_FLAGS } from "@askfolio/shared/node";
import { isToolError, locatedError, locatedFields, resolvePath, toolError } from "./resolve.js";
import { isInsideFiles, type ScopeView } from "./scope-view.js";
import type { ToolOutcome } from "./trace.js";

const decoder = new TextDecoder("utf-8");

/** The first `max` code points of `text`, and whether anything was cut. */
export function cutCodePoints(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  let count = 0;
  let end = 0;
  for (const char of text) {
    if (count === max) return { text: text.slice(0, end), cut: true };
    count += 1;
    end += char.length;
  }
  return { text, cut: false };
}

/** Lines of a text: split on `\n`, a trailing `\r` dropped; the text after the last `\n` is a line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

export async function readFile(
  view: ScopeView,
  input: ReadFileInput,
  maxLines: number,
): Promise<ToolOutcome<ReadFileOutput>> {
  const resolved = await resolvePath(view, input.path);
  if (isToolError(resolved)) return { output: resolved };
  const notAFile = () =>
    locatedError("not_a_file", TOOL_ERROR_MESSAGES.not_a_file, resolved.virtual, resolved.project);
  if (resolved.type !== "file") return { output: notAFile() };

  const handle = await open(resolved.real, READ_FLAGS);
  let bytes: Buffer;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return { output: notAFile() };
    // Bounded by the snapshot's own file limit, so a file changed after validation cannot cost
    // more memory than a valid one (S79 (f)).
    const cap = Math.min(stats.size, view.version.manifest.limits.maxFileBytes);
    bytes = Buffer.alloc(cap);
    let filled = 0;
    while (filled < cap) {
      const { bytesRead } = await handle.read(bytes, filled, cap - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    bytes = bytes.subarray(0, filled);
  } finally {
    await handle.close();
  }
  const lines = splitLines(decoder.decode(bytes));
  const totalLines = lines.length;
  const offset = input.offset ?? 1;
  if (offset > Math.max(totalLines, 1)) {
    return {
      output: {
        ...toolError(
          "invalid_input",
          `offset ${offset} is past the end of the file, which has ${totalLines} line${totalLines === 1 ? "" : "s"}.`,
        ),
        path: resolved.virtual,
        ...locatedFields(resolved.project),
      },
    };
  }
  const limit = Math.min(input.limit ?? READ_FILE_DEFAULT_LIMIT, maxLines);
  const width = String(totalLines).length;
  const rows: string[] = [];
  let contentBytes = 0;
  let truncatedLines = 0;
  for (let n = offset; n <= totalLines && rows.length < limit; n += 1) {
    const line = cutCodePoints(lines[n - 1] as string, READ_FILE_LINE_MAX_CHARS);
    const row = `${String(n).padStart(width)}| ${line.text}${line.cut ? "…" : ""}`;
    const rowBytes = Buffer.byteLength(row, "utf8") + (rows.length > 0 ? 1 : 0);
    if (rows.length > 0 && contentBytes + rowBytes > READ_FILE_MAX_CONTENT_BYTES) break;
    rows.push(row);
    contentBytes += rowBytes;
    if (line.cut) truncatedLines += 1;
  }
  const endLine = offset + rows.length - 1;
  const output: ReadFileOutput = {
    path: resolved.virtual,
    ...locatedFields(resolved.project),
    startLine: offset,
    endLine,
    totalLines,
    content: rows.join("\n"),
    truncatedLines,
    nextOffset: endLine < totalLines ? endLine + 1 : null,
  };
  return {
    output,
    touches:
      resolved.project !== undefined && isInsideFiles(resolved.segments) ? [resolved.project] : [],
    read: {
      path: resolved.virtual,
      startLine: offset,
      endLine,
      ...locatedFields(resolved.project),
    },
  };
}
