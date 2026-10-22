// The schema and the `v` validators against the contract (task 06 criterion 3, docs/05 §8.1,
// §8.2): `QUESTION_LOG_COLUMNS` is the field order of the `question_log` table; the tables and
// indexes are those of the document; every function's arguments and results have the fields,
// optionality and types of the Zod schemas of `@askfolio/shared` (the refinements are checked
// again inside the handlers, test/convex/functions.test.ts).
import {
  AdmitTurnInputSchema,
  BudgetStateSchema,
  CreateSessionInputSchema,
  FinishTurnInputSchema,
  FinishTurnResultSchema,
  ObservationInputSchema,
  QuestionLogRowSchema,
  RecordSpendInputSchema,
  ReplayInputSchema,
  SessionAdmissionSchema,
  SpendRowSchema,
  TurnAdmissionSchema,
  UtcDaySchema,
} from "@askfolio/shared";
import { type GenericValidator, type PropertyValidators, v } from "convex/values";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import * as functions from "../../convex/lib/validators.js";
import schema from "../../convex/schema.js";
import { QUESTION_LOG_COLUMNS } from "../../src/question-log-columns.js";

describe("schema", () => {
  test("QUESTION_LOG_COLUMNS is the field order of the question_log table", () => {
    expect([...QUESTION_LOG_COLUMNS]).toEqual(
      Object.keys(schema.tables.question_log.validator.fields),
    );
    expect([...QUESTION_LOG_COLUMNS]).toEqual(Object.keys(QuestionLogRowSchema.shape));
  });

  test("the tables and indexes of docs/05 §8.1", () => {
    const exported = JSON.parse((schema as unknown as { export(): string }).export()) as {
      tables: { tableName: string; indexes: { indexDescriptor: string; fields: string[] }[] }[];
    };
    const indexes = Object.fromEntries(
      exported.tables.map((table) => [
        table.tableName,
        table.indexes.map((index) => `${index.indexDescriptor}(${index.fields.join(",")})`),
      ]),
    );
    expect(indexes).toEqual({
      daily_salts: ["by_day(day)"],
      sessions: ["by_session_id(session_id)", "by_expires_at(expires_at)"],
      conversations: [
        "by_conversation_id(conversation_id)",
        "by_session_id(session_id)",
        "by_updated_at(updated_at)",
      ],
      conversation_messages: ["by_conversation_seq(conversation_id,seq)"],
      rate_counters: ["by_key_window(key,window,window_start)", "by_window_start(window_start)"],
      spend_ledger: ["by_day(day)", "by_at(at)"],
      daily_spend: ["by_day(day)"],
      question_log: ["by_at(at)", "by_day(day)"],
    });
  });
});

/** A type tree both validator forms reduce to: fields, optionality and value types. */
type Shape =
  | { kind: "object"; fields: Record<string, { optional: boolean; shape: Shape }> }
  | { kind: "array"; item: Shape }
  | { kind: "union"; members: Shape[] }
  | { kind: "literal"; value: unknown }
  | { kind: "string" | "number" | "boolean" | "null" | "opaque" };

function union(members: Shape[]): Shape {
  const flat = members.flatMap((member) => (member.kind === "union" ? member.members : [member]));
  const unique = [...new Map(flat.map((member) => [JSON.stringify(member), member])).values()];
  unique.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return unique.length === 1 ? (unique[0] as Shape) : { kind: "union", members: unique };
}

type ConvexJson = {
  type: string;
  value?: unknown;
};

/** A `v` validator, from its exported JSON. `bytes` is opaque, as `z.instanceof` is. */
function fromConvex(json: ConvexJson): Shape {
  switch (json.type) {
    case "object":
      return {
        kind: "object",
        fields: Object.fromEntries(
          Object.entries(json.value as Record<string, { fieldType: ConvexJson; optional: boolean }>)
            .filter(([name]) => name !== "secret")
            .map(([name, field]) => [
              name,
              { optional: field.optional, shape: fromConvex(field.fieldType) },
            ]),
        ),
      };
    case "array":
      return { kind: "array", item: fromConvex(json.value as ConvexJson) };
    case "union":
      return union((json.value as ConvexJson[]).map(fromConvex));
    case "literal":
      return { kind: "literal", value: json.value };
    case "bytes":
      return { kind: "opaque" };
    case "string":
    case "number":
    case "boolean":
    case "null":
      return { kind: json.type };
    default:
      throw new Error(`unexpected validator type ${json.type}`);
  }
}

type JsonSchema = {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
};

/** A Zod schema, from its JSON Schema (refinements and brands dropped, `instanceof` opaque). */
function fromJsonSchema(json: JsonSchema): Shape {
  if (json.const !== undefined) return { kind: "literal", value: json.const };
  if (json.enum !== undefined) {
    return union(json.enum.map((value) => ({ kind: "literal", value })));
  }
  if (Array.isArray(json.type)) {
    return union(json.type.map((type) => fromJsonSchema({ ...json, type })));
  }
  const alternatives = json.anyOf ?? json.oneOf;
  if (alternatives !== undefined) return union(alternatives.map(fromJsonSchema));
  switch (json.type) {
    case "object":
      return {
        kind: "object",
        fields: Object.fromEntries(
          Object.entries(json.properties ?? {}).map(([name, field]) => [
            name,
            { optional: !(json.required ?? []).includes(name), shape: fromJsonSchema(field) },
          ]),
        ),
      };
    case "array":
      return { kind: "array", item: fromJsonSchema(json.items ?? {}) };
    case "integer":
    case "number":
      return { kind: "number" };
    case "string":
    case "boolean":
    case "null":
      return { kind: json.type };
    case undefined:
      return { kind: "opaque" };
    default:
      throw new Error(`unexpected JSON Schema type ${json.type}`);
  }
}

/**
 * Whether a `v` validator matches a Zod schema. An opaque Zod position (`z.custom`, such as the
 * scope grammar, or `z.instanceof`) matches any validator: its check runs in the handlers.
 */
function matches(convex: Shape, zod: Shape): boolean {
  if (zod.kind === "opaque") return true;
  if (convex.kind !== zod.kind) return false;
  switch (convex.kind) {
    case "object": {
      const other = (zod as typeof convex).fields;
      const names = Object.keys(convex.fields);
      return (
        names.length === Object.keys(other).length &&
        names.every((name) => {
          const mine = convex.fields[name];
          const theirs = other[name];
          return (
            mine !== undefined &&
            theirs !== undefined &&
            mine.optional === theirs.optional &&
            matches(mine.shape, theirs.shape)
          );
        })
      );
    }
    case "array":
      return matches(convex.item, (zod as typeof convex).item);
    case "union": {
      const other = (zod as typeof convex).members;
      return (
        convex.members.length === other.length &&
        convex.members.every((member, index) => matches(member, other[index] as Shape))
      );
    }
    case "literal":
      return convex.value === (zod as typeof convex).value;
    default:
      return true;
  }
}

function expectMatch(convex: Shape, zod: Shape): void {
  if (!matches(convex, zod)) expect(convex).toEqual(zod);
}

function fromZod(schema: z.ZodType, io: "input" | "output"): Shape {
  return fromJsonSchema(z.toJSONSchema(schema, { io, unrepresentable: "any" }) as JsonSchema);
}

/** The exported JSON of a validator (`json` is internal to `convex/values`). */
function jsonOf(validator: GenericValidator): ConvexJson {
  return (validator as unknown as { json: ConvexJson }).json;
}

function convexObject(fields: PropertyValidators): Shape {
  return fromConvex(jsonOf(v.object(fields)));
}

function convexValidator(validator: GenericValidator): Shape {
  return fromConvex(jsonOf(validator));
}

describe("v validators mirror the Zod schemas of @askfolio/shared", () => {
  const args: [string, PropertyValidators, z.ZodType][] = [
    [
      "salts.daily",
      functions.dailySaltArgs,
      z.strictObject({ day: UtcDaySchema, candidate: z.instanceof(Uint8Array) }),
    ],
    ["sessions.create", functions.createSessionArgs, CreateSessionInputSchema],
    ["turns.admit", functions.admitTurnArgs, AdmitTurnInputSchema],
    ["turns.finish", functions.finishTurnArgs, FinishTurnInputSchema],
    ["spend.record", functions.recordSpendArgs, RecordSpendInputSchema],
    ["spend.replayDegraded", functions.replayDegradedArgs, ReplayInputSchema],
    ["question_log.observe", functions.observationArgs, ObservationInputSchema],
    ["spend.budget", functions.budgetStateArgs, z.strictObject({ day: UtcDaySchema })],
    [
      "question_log.exportPage",
      functions.exportPageArgs,
      z.strictObject({ cursor: z.string().nullable() }),
    ],
    ["spend_ledger table", functions.spendRowFields, SpendRowSchema],
    ["question_log table", functions.questionLogFields, QuestionLogRowSchema],
  ];
  test.each(args)("%s arguments", (_name, fields, zodSchema) => {
    expectMatch(convexObject(fields), fromZod(zodSchema, "input"));
  });

  test("admission, finish and export results", () => {
    expectMatch(convexValidator(functions.budgetState), fromZod(BudgetStateSchema, "output"));
    expectMatch(
      convexValidator(functions.admission(v.null())),
      fromZod(SessionAdmissionSchema, "output"),
    );
    expectMatch(
      convexValidator(functions.admission(functions.admittedTurn)),
      fromZod(TurnAdmissionSchema, "output"),
    );
    expectMatch(
      convexValidator(functions.finishTurnResult),
      fromZod(FinishTurnResultSchema, "output"),
    );
    expectMatch(
      convexValidator(functions.exportPageResult),
      fromZod(
        z.object({
          rows: z.array(QuestionLogRowSchema),
          cursor: z.string(),
          isDone: z.boolean(),
        }),
        "output",
      ),
    );
  });
});
