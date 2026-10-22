// The tables of the state store (docs/05 §8.1): snake_case fields, every enumeration a union of
// literals (lib/validators.ts). Convex adds `_id` and `_creationTime` to every document and has
// no foreign keys: the functions keep `session_id` and `conversation_id` consistent and the
// retention deletes children explicitly. Schema changes are additive once released (docs/05 §8.3).
import { defineSchema, defineTable } from "convex/server";
import {
  conversationFields,
  conversationMessageFields,
  dailySaltFields,
  dailySpendFields,
  questionLogFields,
  rateCounterFields,
  sessionFields,
  spendRowFields,
} from "./lib/validators.js";

export default defineSchema({
  daily_salts: defineTable(dailySaltFields).index("by_day", ["day"]),
  sessions: defineTable(sessionFields)
    .index("by_session_id", ["session_id"])
    .index("by_expires_at", ["expires_at"]),
  conversations: defineTable(conversationFields)
    .index("by_conversation_id", ["conversation_id"])
    .index("by_session_id", ["session_id"])
    .index("by_updated_at", ["updated_at"]),
  conversation_messages: defineTable(conversationMessageFields).index("by_conversation_seq", [
    "conversation_id",
    "seq",
  ]),
  rate_counters: defineTable(rateCounterFields)
    .index("by_key_window", ["key", "window", "window_start"])
    .index("by_window_start", ["window_start"]),
  spend_ledger: defineTable(spendRowFields).index("by_day", ["day"]).index("by_at", ["at"]),
  daily_spend: defineTable(dailySpendFields).index("by_day", ["day"]),
  question_log: defineTable(questionLogFields).index("by_at", ["at"]).index("by_day", ["day"]),
});
