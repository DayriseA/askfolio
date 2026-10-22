// The one scheduled job of the state store (docs/05 §8.4): the retention, every hour at minute 7
// (UTC), inside Convex, whether or not the service is awake.
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api.js";

const crons = cronJobs();

crons.hourly("retention", { minuteUTC: 7 }, internal.retention.run, {});

export default crons;
