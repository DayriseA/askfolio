// Paging of `askfolio log export` (docs/07-maintainer-cli.md §2.8, docs/05 §8.2): calls the
// secret-gated query `question_log.exportPage` through `exportQuestionLogPage` of
// `@askfolio/state`, `cursor` `null` first, then the `cursor` of the previous page until
// `isDone`, and yields one page of rows at a time, so the caller never holds the whole log. It is
// the only function the command calls: no write. Each row is reduced to `QUESTION_LOG_COLUMNS`
// (a field the deployment adds is dropped) and checked against `QuestionLogRowSchema` of
// `@askfolio/shared`, so nothing but the documented columns, with an `ip_hash` and never a raw
// address, is ever written out (AGENTS.md rule 9). A page or a row of another shape, or a cursor
// that does not move, is an `UnexpectedPageError`, which names no row content.
import { type QuestionLogRow, QuestionLogRowSchema, type RedactedString } from "@askfolio/shared";
import { exportQuestionLogPage, QUESTION_LOG_COLUMNS, type StateCaller } from "@askfolio/state";

/** The deployment answered a page that fails the client-side shape check. */
export class UnexpectedPageError extends Error {
  override readonly name = "UnexpectedPageError";

  constructor() {
    super("question_log.exportPage returned a page of an unexpected shape");
  }
}

function malformed(): UnexpectedPageError {
  return new UnexpectedPageError();
}

/** One row of a page, reduced to the documented columns and checked; `UnexpectedPageError` otherwise. */
function checkRow(raw: unknown): QuestionLogRow {
  if (typeof raw !== "object" || raw === null) throw malformed();
  const source = raw as Record<string, unknown>;
  const projected = Object.fromEntries(
    QUESTION_LOG_COLUMNS.map((column) => [column, source[column]]),
  );
  const result = QuestionLogRowSchema.safeParse(projected);
  if (!result.success) throw malformed();
  return result.data;
}

/** Every page of the question log in `at` order, each one checked, until `isDone`. */
export async function* questionLogPages(
  caller: StateCaller,
  secret: RedactedString,
): AsyncGenerator<QuestionLogRow[], void, undefined> {
  let cursor: string | null = null;
  for (;;) {
    const page: unknown = await exportQuestionLogPage(caller, secret, cursor);
    if (typeof page !== "object" || page === null) throw malformed();
    const { rows, cursor: next, isDone } = page as Record<string, unknown>;
    if (!Array.isArray(rows) || typeof next !== "string" || typeof isDone !== "boolean") {
      throw malformed();
    }
    // A cursor that does not move would page forever.
    if (!isDone && next === cursor) throw malformed();
    yield rows.map(checkRow);
    if (isDone) return;
    cursor = next;
  }
}
