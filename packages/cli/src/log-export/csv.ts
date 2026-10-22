// CSV of `askfolio log export --format csv` (docs/07-maintainer-cli.md §2.8): RFC 4180 quoting
// (a field holding a comma, a double quote, a CR or a LF is quoted, its quotes doubled), one
// header row equal to `QUESTION_LOG_COLUMNS`, LF line endings, `null` as an empty field,
// booleans as `true`/`false`, UTF-8 without a BOM. The rows are untrusted visitor input
// (docs/06 §9), and a spreadsheet evaluates a cell that starts like a formula without asking: a
// text field starting with `=`, `+`, `-`, `@`, a tab or a CR is written as `'` followed by the
// text, quoted (the OWASP form). That apostrophe is the only alteration; JSON stays lossless.
import type { QuestionLogRow } from "@askfolio/shared";
import { QUESTION_LOG_COLUMNS } from "@askfolio/state";

/** A field that must be quoted: it holds a comma, a double quote, a CR or a LF. */
const NEEDS_QUOTES = /[",\r\n]/;

/** Text a spreadsheet reads as a formula: it starts with `=`, `+`, `-`, `@`, a tab or a CR. */
const FORMULA_START = /^[=+\-@\t\r]/;

function quoted(text: string): string {
  return `"${text.replaceAll('"', '""')}"`;
}

/**
 * One CSV field: `null` empty, numbers and booleans as JavaScript writes them, text quoted if
 * needed, and text that starts like a formula prefixed with `'` and quoted.
 */
export function csvField(value: string | number | boolean | null): string {
  if (value === null) return "";
  if (typeof value === "string" && FORMULA_START.test(value)) return quoted(`'${value}`);
  const text = String(value);
  return NEEDS_QUOTES.test(text) ? quoted(text) : text;
}

/** The header row, with its LF. */
export const CSV_HEADER = `${QUESTION_LOG_COLUMNS.join(",")}\n`;

/** One record: the fields of `row` in `QUESTION_LOG_COLUMNS` order, with its LF. */
export function csvRecord(row: QuestionLogRow): string {
  // An optional column a row does not have (`job_offer_prompt_version` of a chat row) is empty.
  return `${QUESTION_LOG_COLUMNS.map((column) => csvField(row[column] ?? null)).join(",")}\n`;
}
