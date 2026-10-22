// `health.ping` (docs/05 §8.2): the reachability probe of startup and of the recovery loop
// (docs/05 §8.5). It reads nothing; passing the guard proves the secret matches.
import { v } from "convex/values";
import { serviceQuery } from "./lib/guard.js";

export const ping = serviceQuery({
  args: {},
  returns: v.null(),
  handler: async () => null,
});
