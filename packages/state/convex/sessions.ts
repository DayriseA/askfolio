// `sessions.create` (docs/05 §8.2): the per-IP hourly session quota, then the daily budget and the
// visitor's spend ceiling, then the session record and the counter, in one transaction. The decision is the rule of
// `src/rules/admission.ts` that MemoryStateStore applies.
import { CreateSessionInputSchema, utcDayOf } from "@askfolio/shared";
import { v } from "convex/values";
import {
  admissionRefusal,
  budgetStateOf,
  decideSessionCreation,
  sessionCreationQuotas,
  visitorSpendOf,
  visitorSpendRef,
} from "../src/rules/index.js";
import {
  dailySpendDoc,
  readCounts,
  sessionDoc,
  toDailySpend,
  tripKillSwitch,
  writeCounters,
} from "./lib/db.js";
import { functionError, serviceMutation } from "./lib/guard.js";
import { parse } from "./lib/parse.js";
import { admission, createSessionArgs } from "./lib/validators.js";

export const create = serviceMutation({
  args: createSessionArgs,
  returns: admission(v.null()),
  handler: async (ctx, args) => {
    const input = parse(CreateSessionInputSchema, args);
    if ((await sessionDoc(ctx.db, input.sessionId)) !== null) throw functionError("conflict");
    const today = utcDayOf(input.now);
    const spend = toDailySpend(await dailySpendDoc(ctx.db, today));
    const countOf = await readCounts(ctx.db, [
      ...sessionCreationQuotas(input),
      visitorSpendRef(input.ipHash, input.now),
    ]);
    const decision = decideSessionCreation(input, countOf, spend);
    const visitorSpend = visitorSpendOf(input, countOf);
    if (!decision.ok) {
      return admissionRefusal(
        decision,
        await tripKillSwitch(ctx.db, decision, today, input.now),
        visitorSpend,
      );
    }
    await ctx.db.insert("sessions", decision.session);
    await writeCounters(ctx.db, decision.counters);
    return {
      ok: true as const,
      value: null,
      budget: budgetStateOf(today, spend),
      counters: decision.counters,
      ...(visitorSpend === undefined ? {} : { visitorSpend }),
    };
  },
});
