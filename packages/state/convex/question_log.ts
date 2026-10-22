// `question_log.observe` (docs/05 §5.7, §8.2) and `question_log.exportPage`, the paginated read of
// `askfolio log export` (docs/07 §2.8), which is not part of the `StateStore` interface.
import { ObservationInputSchema, QUESTION_LOG_EXPORT_PAGE_SIZE } from "@askfolio/shared";
import { v } from "convex/values";
import { functionError, serviceMutation, serviceQuery } from "./lib/guard.js";
import { parse } from "./lib/parse.js";
import { exportPageArgs, exportPageResult, observationArgs } from "./lib/validators.js";

/** Sets `judge_verdict` and `judge_probability` of one row; an unknown id is a function error. */
export const observe = serviceMutation({
  args: observationArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const input = parse(ObservationInputSchema, args);
    const id = ctx.db.normalizeId("question_log", input.questionLogId);
    const row = id === null ? null : await ctx.db.get(id);
    if (row === null) throw functionError("not_found");
    await ctx.db.patch(row._id, {
      judge_verdict: input.verdict,
      judge_probability: input.probability,
    });
    return null;
  },
});

/**
 * One page of the question log in `at` order, at most `QUESTION_LOG_EXPORT_PAGE_SIZE` (500) rows,
 * without the system fields `_id` and `_creationTime`. `cursor` is `null` for the first page,
 * then the `cursor` of the previous page until `isDone`.
 */
export const exportPage = serviceQuery({
  args: exportPageArgs,
  returns: exportPageResult,
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("question_log")
      .withIndex("by_at")
      .order("asc")
      .paginate({ cursor: args.cursor, numItems: QUESTION_LOG_EXPORT_PAGE_SIZE });
    return {
      rows: page.page.map(({ _id, _creationTime, ...row }) => row),
      cursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});
