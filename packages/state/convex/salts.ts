// `salts.daily` (docs/05 §8.2): the IP-hash salt of a UTC day. The service generates the
// candidate (32 random bytes, `crypto.randomBytes`); Convex never generates a salt.
import { DailySaltSchema, UtcDaySchema } from "@askfolio/shared";
import { v } from "convex/values";
import { serviceMutation } from "./lib/guard.js";
import { parse } from "./lib/parse.js";
import { dailySaltArgs } from "./lib/validators.js";

/** Returns the salt of `day`; when the day has none, stores `candidate` and returns it. */
export const daily = serviceMutation({
  args: dailySaltArgs,
  returns: v.bytes(),
  handler: async (ctx, args) => {
    const day = parse(UtcDaySchema, args.day);
    parse(DailySaltSchema, new Uint8Array(args.candidate));
    const existing = await ctx.db
      .query("daily_salts")
      .withIndex("by_day", (q) => q.eq("day", day))
      .unique();
    if (existing !== null) return existing.salt;
    await ctx.db.insert("daily_salts", { day, salt: args.candidate });
    return args.candidate;
  },
});
