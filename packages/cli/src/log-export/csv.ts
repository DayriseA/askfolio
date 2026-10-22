// CSV of `askfolio log export --format csv` (docs/07-maintainer-cli.md §2.8): RFC 4180 quoting
// (a field holding a comma, a double quote, a CR or a LF is quoted, its quotes doubled), one
// header row equal to `QUESTION_LOG_COLUMNS`, LF line endings, `null` as an empty field and
// booleans as `true`/`false`. The rows are untrusted visitor input: they are written as data and
// no field is altered beyond the quoting the format requires.
import type { QuestionLogRow } from "@askfolio/shared";
import { QUESTION_LOG_COLUMNS } from "@askfolio/state";

/** A field that must be quoted: it holds a comma, a double quote, a CR or a LF. */
const NEEDS_QUOTES = /[",\r\n]/;

/** One CSV field: `null` empty, numbers and booleans as JavaScript writes them, text quoted if needed. */
export function csvField(value: string | number | boolean | null): string {
  if (value === null) return "";
  const text = String(value);
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The header row, with its LF. */
export const CSV_HEADER = `${QUESTION_LOG_COLUMNS.join(",")}\n`;

/** One record: the fields of `row` in `QUESTION_LOG_COLUMNS` order, with its LF. */
export function csvRecord(row: QuestionLogRow): string {
  return `${QUESTION_LOG_COLUMNS.map((column) => csvField(row[column])).join(",")}\n`;
}
