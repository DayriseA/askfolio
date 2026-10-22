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
  ScopeSchema,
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

/**
 * A type tree both validator forms reduce to: fields, optionality, strictness and value types.
 * `custom` is a Zod string whose grammar only a refinement states (`z.custom`, the scope);
 * `bytes` is `v.bytes()`, or `z.instanceof(Uint8Array)` on the Zod side.
 */
type Shape =
  | {
      kind: "object";
      strict: boolean;
      fields: Record<string, { optional: boolean; shape: Shape }>;
    }
  | { kind: "array"; item: Shape }
  | { kind: "union"; members: Shape[] }
  | { kind: "literal"; value: unknown }
  | { kind: "string" | "number" | "boolean" | "null" | "bytes" | "custom" };

function union(members: Shape[]): Shape {
  const flat = members.flatMap((member) => (member.kind === "union" ? member.members : [member]));
  const unique = [...new Map(flat.map((member) => [JSON.stringify(member), member])).values()];
  return unique.length === 1 ? (unique[0] as Shape) : { kind: "union", members: unique };
}

type ConvexJson = {
  type: string;
  value?: unknown;
};

/** A `v` validator, from its exported JSON. A Convex object is always strict. */
function fromConvex(json: ConvexJson): Shape {
  switch (json.type) {
    case "object":
      return {
        kind: "object",
        strict: true,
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
  additionalProperties?: unknown;
  items?: JsonSchema;
  "x-custom"?: "bytes" | "custom";
};

/** A Zod schema, from its JSON Schema (refinements and brands dropped, see `fromZod`). */
function fromJsonSchema(json: JsonSchema): Shape {
  if (json["x-custom"] !== undefined) return { kind: json["x-custom"] };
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
        strict: json.additionalProperties === false,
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
    default:
      throw new Error(`unexpected JSON Schema type ${String(json.type)}`);
  }
}

/**
 * Whether a `v` validator matches a Zod schema. A Zod `custom` string (the scope grammar) must be
 * a Convex `string`, and Zod bytes `v.bytes()`. Union members are paired by kind and shape,
 * whatever their order. Objects have the same fields and optionality. Arguments (`exact`): the
 * Zod object is strict exactly when the Convex one is (always). Results: a strict Zod object
 * needs a strict Convex one; a loose one (responses accept unknown fields, S56) accepts it too.
 */
function matches(convex: Shape, zod: Shape, exact: boolean): boolean {
  if (zod.kind === "custom") return convex.kind === "string";
  if (convex.kind !== zod.kind) return false;
  switch (convex.kind) {
    case "object": {
      const other = zod as typeof convex;
      if (exact ? convex.strict !== other.strict : other.strict && !convex.strict) return false;
      const names = Object.keys(convex.fields);
      return (
        names.length === Object.keys(other.fields).length &&
        names.every((name) => {
          const mine = convex.fields[name];
          const theirs = other.fields[name];
          return (
            mine !== undefined &&
            theirs !== undefined &&
            mine.optional === theirs.optional &&
            matches(mine.shape, theirs.shape, exact)
          );
        })
      );
    }
    case "array":
      return matches(convex.item, (zod as typeof convex).item, exact);
    case "union":
      return pairs(convex.members, (zod as typeof convex).members, exact);
    case "literal":
      return convex.value === (zod as typeof convex).value;
    default:
      return true;
  }
}

/** Whether every Convex member pairs with a distinct Zod member that it matches. */
function pairs(convex: readonly Shape[], zod: readonly Shape[], exact: boolean): boolean {
  if (convex.length !== zod.length) return false;
  const [first, ...rest] = convex;
  if (first === undefined) return true;
  return zod.some(
    (candidate, index) =>
      matches(first, candidate, exact) &&
      pairs(
        rest,
        zod.filter((_, other) => other !== index),
        exact,
      ),
  );
}

function expectMatch(convex: Shape, zod: Shape, exact: boolean): void {
  if (!matches(convex, zod, exact)) expect(convex).toEqual(zod);
}

type ZodInternals = { _zod: { def: { type: string }; bag: { Class?: unknown } } };

/** The Zod schema's shape; `z.custom` (bytes for `z.instanceof(Uint8Array)`) marked explicitly. */
function fromZod(schema: z.ZodType, io: "input" | "output"): Shape {
  const json = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
    override: (ctx) => {
      const internals = (ctx.zodSchema as unknown as ZodInternals)._zod;
      if (internals.def.type === "custom") {
        ctx.jsonSchema["x-custom"] = internals.bag.Class === Uint8Array ? "bytes" : "custom";
      }
    },
  });
  return fromJsonSchema(json as JsonSchema);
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
    expectMatch(convexObject(fields), fromZod(zodSchema, "input"), true);
  });

  test("admission, finish and export results", () => {
    expectMatch(
      convexValidator(functions.budgetState),
      fromZod(BudgetStateSchema, "output"),
      false,
    );
    expectMatch(
      convexValidator(functions.admission(v.null())),
      fromZod(SessionAdmissionSchema, "output"),
      false,
    );
    expectMatch(
      convexValidator(functions.admission(functions.admittedTurn)),
      fromZod(TurnAdmissionSchema, "output"),
      false,
    );
    expectMatch(
      convexValidator(functions.finishTurnResult),
      fromZod(FinishTurnResultSchema, "output"),
      false,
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
      false,
    );
  });
});

describe("the comparison itself", () => {
  const zod = (schema: z.ZodType) => fromZod(schema, "input");
  test("a custom Zod string needs a Convex string; Zod bytes need v.bytes()", () => {
    const scope = z.strictObject({ scope: ScopeSchema });
    expect(matches(convexObject({ scope: v.string() }), zod(scope), true)).toBe(true);
    expect(matches(convexObject({ scope: v.number() }), zod(scope), true)).toBe(false);
    const bytes = z.strictObject({ salt: z.instanceof(Uint8Array) });
    expect(matches(convexObject({ salt: v.bytes() }), zod(bytes), true)).toBe(true);
    expect(matches(convexObject({ salt: v.string() }), zod(bytes), true)).toBe(false);
  });

  test("union members pair by kind, in any order", () => {
    const nullable = z.strictObject({ x: z.string().nullable() });
    expect(matches(convexObject({ x: v.union(v.null(), v.string()) }), zod(nullable), true)).toBe(
      true,
    );
    expect(matches(convexObject({ x: v.union(v.null(), v.number()) }), zod(nullable), true)).toBe(
      false,
    );
  });

  test("argument objects must be strict on both sides; fields and optionality must agree", () => {
    expect(matches(convexObject({ a: v.string() }), zod(z.object({ a: z.string() })), true)).toBe(
      false,
    );
    expect(
      matches(
        convexObject({ a: v.optional(v.string()) }),
        zod(z.strictObject({ a: z.string() })),
        true,
      ),
    ).toBe(false);
    expect(
      matches(
        convexObject({ a: v.string() }),
        zod(z.strictObject({ a: z.string(), b: z.string() })),
        true,
      ),
    ).toBe(false);
  });
});
